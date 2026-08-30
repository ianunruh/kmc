#!/usr/bin/env python3
"""kmc-router-agent — reconcile DHCP/DNS/NAT/L3 from a policy ConfigMap.

Stdlib only. Watches the router policy ConfigMap, owns Multus L3
(``ip addr`` by MAC) for private VPC gateways, transit NICs, **and** the
external primary, renders dnsmasq static leases per VPC interface, applies
FORWARD/SNAT/floating IPs/port forwards/transit routes, optionally joins
Tailscale as a subnet router, reports status/heartbeat, and self-updates
when the ConfigMap data key ``agent.py`` changes.

Multus addresses are **not** configured by cloud-init netplan on the
controller-owned appliance path; this agent is the L3 owner so FIPs/port
forwards and Multus hotplug work without relying on netplan.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import shutil
import signal
import ssl
import subprocess
import sys
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

AGENT_VERSION = "16"

ENV_FILE = os.environ.get("KMC_ENV_FILE", "/etc/kmc/router-agent.env")
STATE_DIR = Path(os.environ.get("KMC_STATE_DIR", "/var/lib/kmc"))
AGENT_PATH = Path(os.environ.get("KMC_AGENT_PATH", "/usr/local/sbin/kmc-router-agent"))
DNSMASQ_D = Path(os.environ.get("KMC_DNSMASQ_D", "/var/lib/kmc/dnsmasq.d"))
DNSMASQ_MAIN = Path(os.environ.get("KMC_DNSMASQ_MAIN", "/etc/dnsmasq.d/kmc-router.conf"))
DNSMASQ_LEASEFILE = Path(
    os.environ.get("KMC_DNSMASQ_LEASEFILE", "/var/lib/kmc/dnsmasq.leases")
)
# Distro defaults — prune too so a path switch / old process can't re-block IPs.
LEGACY_DNSMASQ_LEASEFILES = (
    Path("/var/lib/misc/dnsmasq.leases"),
    Path("/var/lib/dnsmasq/dnsmasq.leases"),
)
APPLIED_FILE = STATE_DIR / "applied-router-policy.json"
LAST_RV_FILE = STATE_DIR / "last-resource-version"
MANAGED_FLOATS_FILE = STATE_DIR / "managed-floats"
MANAGED_ROUTES_FILE = STATE_DIR / "managed-routes"
MANAGED_QOS_FILE = STATE_DIR / "managed-qos"

# tc netem TIME: integer or decimal with us/ms/s (controller already validates).
_NETEM_TIME_RE = re.compile(r"^\d+(?:\.\d+)?(?:us|ms|s)$")
_QOS_DST_RE = re.compile(
    r"^(?:\d{1,3}\.){3}\d{1,3}(?:/(?:[0-9]|[12][0-9]|3[0-2]))?$"
)

KMC_NAMESPACE = ""
KMC_POLICY_CM = ""
KUBECONFIG = "/etc/kmc/kubeconfig"
KMC_APISERVER = ""
KMC_CA_FILE = "/etc/kmc/ca.crt"
KMC_POLICY_KEY = "policy.json"
KMC_AGENT_KEY = "agent.py"
KMC_HEARTBEAT_SECONDS = 30
KMC_WATCH_TIMEOUT_SECONDS = 300
KMC_RESYNC_SECONDS = 300
KMC_RECONNECT_SECONDS = 5
# How long to wait for Multus hotplug before reporting Error (still retries).
KMC_IFACE_PENDING_TIMEOUT_SECONDS = 120
# Re-apply interval while waiting for hotplugged NICs.
KMC_PENDING_RETRY_SECONDS = 5

_shutdown = False
# Last apply outcome: "Ready" | "Pending" | "Error"
_last_apply_status = "Pending"
_pending_since: float | None = None
# Last successfully parsed policy (for heartbeat peer probes).
_last_policy_doc: dict[str, Any] | None = None
# Private iface names from the last apply (Tailscale FORWARD + heartbeat retry).
_last_private_ifaces: list[str] = []
# Last Tailscale status payload written to the policy ConfigMap annotation.
_last_tailscale: dict[str, Any] | None = None
_tailscale_install_at: float = 0.0

TAILSCALE_INSTALL_URL = "https://tailscale.com/install.sh"
TAILSCALE_IFACE = "tailscale0"


def log(msg: str) -> None:
    print(f"kmc-router-agent: {msg}", file=sys.stderr, flush=True)


def load_env_file(path: str) -> None:
    if not os.path.isfile(path):
        return
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, val = line.partition("=")
            key = key.strip()
            val = val.strip().strip("'").strip('"')
            if key and key not in os.environ:
                os.environ[key] = val


def apply_config_from_env() -> None:
    global KMC_NAMESPACE, KMC_POLICY_CM, KUBECONFIG, KMC_APISERVER, KMC_CA_FILE
    global KMC_POLICY_KEY, KMC_AGENT_KEY, KMC_HEARTBEAT_SECONDS
    global KMC_WATCH_TIMEOUT_SECONDS, KMC_RESYNC_SECONDS, KMC_RECONNECT_SECONDS
    global KMC_IFACE_PENDING_TIMEOUT_SECONDS, KMC_PENDING_RETRY_SECONDS
    global STATE_DIR, AGENT_PATH, DNSMASQ_D, DNSMASQ_MAIN, DNSMASQ_LEASEFILE
    global APPLIED_FILE, LAST_RV_FILE

    KMC_NAMESPACE = os.environ.get("KMC_NAMESPACE", "").strip()
    KMC_POLICY_CM = os.environ.get("KMC_POLICY_CM", "").strip()
    KUBECONFIG = os.environ.get("KUBECONFIG", "/etc/kmc/kubeconfig")
    KMC_APISERVER = os.environ.get("KMC_APISERVER", "").rstrip("/")
    KMC_CA_FILE = os.environ.get("KMC_CA_FILE", "/etc/kmc/ca.crt")
    KMC_POLICY_KEY = os.environ.get("KMC_POLICY_KEY", "policy.json")
    KMC_AGENT_KEY = os.environ.get("KMC_AGENT_KEY", "agent.py")
    KMC_HEARTBEAT_SECONDS = int(os.environ.get("KMC_HEARTBEAT_SECONDS", "30"))
    KMC_WATCH_TIMEOUT_SECONDS = int(os.environ.get("KMC_WATCH_TIMEOUT_SECONDS", "300"))
    KMC_RESYNC_SECONDS = int(os.environ.get("KMC_RESYNC_SECONDS", "300"))
    KMC_RECONNECT_SECONDS = int(os.environ.get("KMC_RECONNECT_SECONDS", "5"))
    KMC_IFACE_PENDING_TIMEOUT_SECONDS = int(
        os.environ.get("KMC_IFACE_PENDING_TIMEOUT_SECONDS", "120")
    )
    KMC_PENDING_RETRY_SECONDS = int(os.environ.get("KMC_PENDING_RETRY_SECONDS", "5"))
    STATE_DIR = Path(os.environ.get("KMC_STATE_DIR", "/var/lib/kmc"))
    AGENT_PATH = Path(os.environ.get("KMC_AGENT_PATH", "/usr/local/sbin/kmc-router-agent"))
    DNSMASQ_D = Path(os.environ.get("KMC_DNSMASQ_D", "/var/lib/kmc/dnsmasq.d"))
    DNSMASQ_MAIN = Path(os.environ.get("KMC_DNSMASQ_MAIN", "/etc/dnsmasq.d/kmc-router.conf"))
    DNSMASQ_LEASEFILE = Path(
        os.environ.get("KMC_DNSMASQ_LEASEFILE", "/var/lib/kmc/dnsmasq.leases")
    )
    APPLIED_FILE = STATE_DIR / "applied-router-policy.json"
    LAST_RV_FILE = STATE_DIR / "last-resource-version"

    missing = [
        n
        for n, v in (
            ("KMC_NAMESPACE", KMC_NAMESPACE),
            ("KMC_POLICY_CM", KMC_POLICY_CM),
            ("KMC_APISERVER", KMC_APISERVER),
        )
        if not v
    ]
    if missing:
        raise SystemExit(f"missing required config: {', '.join(missing)}")


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def running_script_sha() -> str:
    try:
        return sha256_text(Path(__file__).resolve().read_text(encoding="utf-8"))
    except OSError:
        try:
            return sha256_text(AGENT_PATH.read_text(encoding="utf-8"))
        except OSError:
            return "unknown"


def token_from_kubeconfig() -> str:
    env_token = os.environ.get("KUBE_TOKEN", "").strip()
    if env_token:
        return env_token
    try:
        with open(KUBECONFIG, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line.startswith("token:"):
                    return line.split(":", 1)[1].strip()
    except OSError:
        pass
    return ""


def ssl_context() -> ssl.SSLContext:
    return ssl.create_default_context(cafile=KMC_CA_FILE)


def api_request(
    method: str,
    path: str,
    *,
    body: bytes | None = None,
    content_type: str | None = None,
    timeout: float | None = 60,
    stream: bool = False,
) -> Any:
    url = f"{KMC_APISERVER}{path}"
    headers = {
        "Authorization": f"Bearer {token_from_kubeconfig()}",
        "Accept": "application/json",
    }
    if content_type:
        headers["Content-Type"] = content_type
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    resp = urllib.request.urlopen(req, context=ssl_context(), timeout=timeout)
    if stream:
        return resp
    raw = resp.read()
    resp.close()
    if not raw:
        return None
    return json.loads(raw.decode("utf-8"))


def if_by_mac(want: str) -> str | None:
    want = want.lower()
    net = Path("/sys/class/net")
    for path in net.iterdir():
        iface = path.name
        if iface == "lo":
            continue
        addr_file = path / "address"
        if not addr_file.is_file():
            continue
        mac = addr_file.read_text(encoding="utf-8").strip().lower()
        if mac == want:
            return iface
    return None


def run(cmd: list[str], *, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(cmd, check=check, text=True, capture_output=True)


def prefix_from_cidr(cidr: str) -> int:
    """Parse prefix length from CIDR; default /24 on garbage."""
    try:
        _, pref_s = cidr.strip().split("/", 1)
        pref = int(pref_s)
        if 0 <= pref <= 32:
            return pref
    except (ValueError, AttributeError):
        pass
    return 24


def gateway_address(gateway: str) -> str:
    """Strip optional /prefix from gateway field."""
    return gateway.strip().split("/")[0].strip()


def ensure_private_l3(mac: str, gateway: str, cidr: str) -> str | None:
    """Bring up private Multus NIC and assign gateway/prefix. None if MAC missing.

    Agent owns L3 for private VPC interfaces so Multus hotplug can land without
    recreating the appliance.
    """
    iface = if_by_mac(mac)
    if not iface:
        return None
    gw = gateway_address(gateway)
    if not gw:
        raise RuntimeError(f"empty gateway for MAC {mac}")
    prefix = prefix_from_cidr(cidr)
    run(["ip", "link", "set", iface, "up"], check=False)
    result = run(
        ["ip", "addr", "replace", f"{gw}/{prefix}", "dev", iface],
        check=False,
    )
    if result.returncode != 0:
        err = (result.stderr or result.stdout or "").strip()
        raise RuntimeError(f"ip addr replace {gw}/{prefix} dev {iface}: {err}")
    run(["sysctl", "-w", f"net.ipv4.conf.{iface}.rp_filter=2"], check=False)
    return iface


def ensure_external_primary(mac: str, primary_cidr: str, gateway: str) -> str | None:
    """Bring up external Multus NIC, assign primaryCidr, install default route.

    Returns interface name, or None if the MAC is not present yet (hotplug lag).
    Secondary floating IPs / port-forward host addresses are still added as /32
    by ensure_float_addr.
    """
    iface = if_by_mac(mac)
    if not iface:
        return None
    run(["ip", "link", "set", iface, "up"], check=False)
    run(["sysctl", "-w", f"net.ipv4.conf.{iface}.rp_filter=2"], check=False)

    primary_cidr = (primary_cidr or "").strip()
    primary_pub = primary_cidr.split("/")[0].strip() if primary_cidr else ""
    if primary_cidr and primary_pub:
        # Normalize prefix: remove same-IP different-prefix (e.g. leftover /32).
        for existing in iface_ipv4_cidrs(iface):
            if existing.split("/")[0] == primary_pub and existing != primary_cidr:
                run(["ip", "addr", "del", existing, "dev", iface], check=False)
        result = run(
            ["ip", "addr", "replace", primary_cidr, "dev", iface],
            check=False,
        )
        if result.returncode != 0:
            err = (result.stderr or result.stdout or "").strip()
            raise RuntimeError(
                f"ip addr replace {primary_cidr} dev {iface}: {err}"
            )
        run(["sysctl", "-w", f"net.ipv4.conf.{iface}.arp_notify=1"], check=False)
        send_garp(iface, primary_pub)

    gw = gateway_address(gateway) if gateway else ""
    if gw:
        # Pod NIC only carries cluster routes; external is the SNAT default path.
        result = run(
            ["ip", "route", "replace", "default", "via", gw, "dev", iface],
            check=False,
        )
        if result.returncode != 0:
            err = (result.stderr or result.stdout or "").strip()
            log(f"default route via {gw} dev {iface}: {err}")
    return iface


def patch_status(
    *,
    status: str = "Ready",
    generation: str = "",
    error: str = "",
    applied: bool = False,
    heartbeat_only: bool = False,
    peer_latency: list[dict[str, Any]] | None = None,
) -> None:
    """Patch agent annotations on the policy ConfigMap.

    Prefer ``heartbeat_only`` for liveness so we do not rewrite status fields
    unnecessarily. Any annotation patch still changes resourceVersion and can
    re-fire the watch — callers must not re-apply dataplane on those events.
    """
    now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    ann: dict[str, str] = {
        "kmc.ianunruh.com/agent-heartbeat-at": now,
        "kmc.ianunruh.com/agent-version": running_script_sha()[:12],
    }
    if not heartbeat_only:
        ann["kmc.ianunruh.com/agent-status"] = status
        if generation:
            ann["kmc.ianunruh.com/agent-observed-generation"] = generation
        if error:
            ann["kmc.ianunruh.com/agent-last-error"] = error[:1024]
        elif status == "Ready":
            ann["kmc.ianunruh.com/agent-last-error"] = ""
        if applied:
            ann["kmc.ianunruh.com/agent-applied-at"] = now
    if peer_latency is not None:
        ann["kmc.ianunruh.com/agent-peer-latency"] = json.dumps(
            peer_latency, separators=(",", ":")
        )
    if _last_tailscale is None:
        ann["kmc.ianunruh.com/agent-tailscale"] = ""
    else:
        ann["kmc.ianunruh.com/agent-tailscale"] = json.dumps(
            _last_tailscale, separators=(",", ":")
        )

    body = json.dumps({"metadata": {"annotations": ann}}).encode("utf-8")
    path = (
        f"/api/v1/namespaces/{urllib.parse.quote(KMC_NAMESPACE)}"
        f"/configmaps/{urllib.parse.quote(KMC_POLICY_CM)}"
    )
    try:
        api_request(
            "PATCH",
            path,
            body=body,
            content_type="application/strategic-merge-patch+json",
            timeout=30,
        )
    except Exception as e:  # noqa: BLE001
        log(f"status patch failed: {e}")


def get_configmap() -> dict[str, Any]:
    path = (
        f"/api/v1/namespaces/{urllib.parse.quote(KMC_NAMESPACE)}"
        f"/configmaps/{urllib.parse.quote(KMC_POLICY_CM)}"
    )
    return api_request("GET", path, timeout=30) or {}


def maybe_self_update(cm: dict[str, Any]) -> bool:
    data = cm.get("data") or {}
    remote = data.get(KMC_AGENT_KEY)
    if not remote or not str(remote).strip():
        return False
    remote_sha = sha256_text(remote)
    if remote_sha == running_script_sha():
        return False
    log(f"agent.py changed ({running_script_sha()[:8]} → {remote_sha[:8]}); rewriting and re-exec")
    AGENT_PATH.parent.mkdir(parents=True, exist_ok=True)
    AGENT_PATH.write_text(remote, encoding="utf-8")
    AGENT_PATH.chmod(0o755)
    os.execv(sys.executable, [sys.executable, str(AGENT_PATH)])
    return True  # unreachable


def network_from_cidr(cidr: str) -> str:
    """Return network address string for dhcp-range (best-effort)."""
    try:
        ip_s, pref_s = cidr.split("/", 1)
        pref = int(pref_s)
        parts = [int(x) for x in ip_s.split(".")]
        if len(parts) != 4 or pref < 0 or pref > 32:
            return ip_s
        mask = (0xFFFFFFFF << (32 - pref)) & 0xFFFFFFFF if pref else 0
        n = (parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]
        n = n & mask
        return f"{(n >> 24) & 255}.{(n >> 16) & 255}.{(n >> 8) & 255}.{n & 255}"
    except Exception:  # noqa: BLE001
        return cidr.split("/")[0]


def ensure_dnsmasq_main() -> None:
    DNSMASQ_D.mkdir(parents=True, exist_ok=True)
    DNSMASQ_MAIN.parent.mkdir(parents=True, exist_ok=True)
    DNSMASQ_LEASEFILE.parent.mkdir(parents=True, exist_ok=True)
    # IMPORTANT: conf-dir suffixes are SKIP lists (Debian uses them to ignore
    # .dpkg-*). Do NOT pass *.conf or every real config is ignored and DHCP
    # never binds port 67.
    content = "\n".join(
        [
            "# Managed by kmc-router-agent — do not edit",
            # conf-dir suffix args are SKIP globs (not include filters).
            "conf-dir=/var/lib/kmc/dnsmasq.d",
            # Own the lease DB so we can prune MAC→IP bindings when IPAM reuses
            # an address for a new VM (new MAC, same IP).
            f"dhcp-leasefile={DNSMASQ_LEASEFILE}",
            "bind-interfaces",
            "except-interface=lo",
            "dhcp-authoritative",
            "log-dhcp",
            # Upstream resolvers so guests can resolve the public internet
            # (router does SNAT; dnsmasq forwards recursive queries).
            "server=1.1.1.1",
            "server=1.0.0.1",
            "server=8.8.8.8",
            "no-resolv",
            "cache-size=1000",
            "",
        ]
    )
    if not DNSMASQ_MAIN.is_file() or DNSMASQ_MAIN.read_text(encoding="utf-8") != content:
        DNSMASQ_MAIN.write_text(content, encoding="utf-8")


def parent_dns_zone(domain: str) -> str:
    """Parent zone for cross-VPC DNS routing (green-net.vpc.local → vpc.local)."""
    d = domain.strip().strip(".")
    if not d or "." not in d:
        return ""
    return d.split(".", 1)[1]


def render_vpc_dnsmasq(
    *,
    vpc: str,
    iface: str,
    cidr: str,
    gateway: str,
    domain: str,
    lease_time: str,
    leases: list[dict[str, Any]],
) -> str:
    network = network_from_cidr(cidr)
    # Sanitize tag: dnsmasq tags should be simple tokens
    tag = "".join(c if c.isalnum() else "_" for c in vpc) or "vpc"
    lines = [
        f"# VPC {vpc} — managed by kmc-router-agent",
        f"interface={iface}",
        # Static-only pool (no dynamic free-pool). Lease time after netmask.
        f"dhcp-range=set:{tag},{network},static,255.255.255.0,{lease_time}",
        f"dhcp-option=tag:{tag},option:router,{gateway}",
        f"dhcp-option=tag:{tag},option:dns-server,{gateway}",
    ]
    # Derive netmask from cidr when possible
    try:
        pref = int(cidr.split("/", 1)[1])
        mask_int = (0xFFFFFFFF << (32 - pref)) & 0xFFFFFFFF if pref else 0
        netmask = (
            f"{(mask_int >> 24) & 255}."
            f"{(mask_int >> 16) & 255}."
            f"{(mask_int >> 8) & 255}."
            f"{mask_int & 255}"
        )
        lines[2] = f"dhcp-range=set:{tag},{network},static,{netmask},{lease_time}"
    except Exception:  # noqa: BLE001
        pass
    if domain:
        # Advertise the VPC zone + its parent (e.g. green-net.vpc.local,vpc.local).
        # Multi-homed guests (pod NIC + VPC NIC) use systemd-resolved, which only
        # sends queries to a link's DNS server when the name matches that link's
        # DNS Domain. Without the parent zone, dig cyan-1.cyan-net.vpc.local falls
        # through to cluster DNS (NXDOMAIN) even though dig @gateway works.
        search = domain
        parent = parent_dns_zone(domain)
        if parent and parent != domain:
            search = f"{domain},{parent}"
        lines.append(f"dhcp-option=tag:{tag},option:domain-search,{search}")
        lines.append(f"domain={domain},{iface}")
    lines.append("")
    for lease in leases:
        mac = str(lease.get("mac", "")).strip().lower()
        ip = str(lease.get("ip", "")).strip()
        hostname = str(lease.get("hostname", "")).strip() or "host"
        if not mac or not ip:
            continue
        lines.append(f"dhcp-host={mac},{ip},{hostname},{lease_time},set:{tag}")
        if domain:
            lines.append(f"address=/{hostname}.{domain}/{ip}")
            lines.append(f"address=/{hostname}/{ip}")
    lines.append("")
    return "\n".join(lines)


def desired_static_mac_ip(leases: list[dict[str, Any]]) -> set[tuple[str, str]]:
    """Return {(mac_lower, ip)} from policy static leases."""
    out: set[tuple[str, str]] = set()
    for lease in leases:
        mac = str(lease.get("mac", "")).strip().lower()
        ip = str(lease.get("ip", "")).strip()
        if mac and ip:
            out.add((mac, ip))
    return out


def prune_dnsmasq_lease_file(path: Path, desired: set[tuple[str, str]]) -> int:
    """Keep only lease lines whose (mac, ip) still match policy. Returns dropped count.

    dnsmasq lease format: ``expiry mac ip hostname client-id``
    (see dnsmasq(8)). Static-only DHCP means anything else is stale — especially
    an IP still bound to a deleted VM's MAC after IPAM reuses the address.
    """
    if not path.is_file():
        return 0
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as e:
        log(f"could not read lease file {path}: {e}")
        return 0
    kept: list[str] = []
    dropped = 0
    for line in text.splitlines():
        raw = line.strip()
        if not raw or raw.startswith("#"):
            kept.append(line)
            continue
        parts = raw.split()
        if len(parts) < 3:
            kept.append(line)
            continue
        mac = parts[1].strip().lower()
        ip = parts[2].strip()
        if (mac, ip) in desired:
            kept.append(line)
        else:
            dropped += 1
    if dropped == 0:
        return 0
    new_text = "\n".join(kept)
    if new_text and not new_text.endswith("\n"):
        new_text += "\n"
    try:
        path.write_text(new_text, encoding="utf-8")
    except OSError as e:
        log(f"could not write lease file {path}: {e}")
        return 0
    return dropped


def sync_dnsmasq_leases(leases: list[dict[str, Any]]) -> None:
    """Drop runtime lease bindings that no longer match policy static hosts.

    Without this, deleting a VM and recreating it reuses the IPAM address, but
    dnsmasq still holds the old MAC→IP lease and logs::

        not using configured address X because it is leased to <old-mac>
        DHCPDISCOVER ... no address available
    """
    desired = desired_static_mac_ip(leases)
    DNSMASQ_LEASEFILE.parent.mkdir(parents=True, exist_ok=True)
    if not DNSMASQ_LEASEFILE.is_file():
        try:
            DNSMASQ_LEASEFILE.write_text("", encoding="utf-8")
        except OSError as e:
            log(f"could not create lease file {DNSMASQ_LEASEFILE}: {e}")

    paths: list[Path] = [DNSMASQ_LEASEFILE]
    for legacy in LEGACY_DNSMASQ_LEASEFILES:
        try:
            if legacy.resolve() == DNSMASQ_LEASEFILE.resolve():
                continue
        except OSError:
            pass
        paths.append(legacy)

    for path in paths:
        dropped = prune_dnsmasq_lease_file(path, desired)
        if dropped:
            log(f"pruned {dropped} stale dhcp lease(s) from {path}")


def reload_dnsmasq(leases: list[dict[str, Any]] | None = None) -> None:
    # MUST restart (not reload/SIGHUP). dnsmasq SIGHUP only re-reads
    # dhcp-hostsfile / dhcp-hostsdir / hosts — it does NOT re-read conf-dir
    # (our per-VPC *.conf with dhcp-host + dhcp-range). A bare reload left new
    # static leases on disk while the running process still said
    # "no address available" for those MACs.
    #
    # Stop before pruning the lease file: on SIGTERM dnsmasq rewrites its lease
    # DB from memory, which would restore the stale MAC→IP bindings we just
    # removed (and re-break IP reuse after VM delete/recreate).
    run(["systemctl", "stop", "dnsmasq"], check=False)
    # Also kill a non-systemd instance if present
    run(["pkill", "-x", "dnsmasq"], check=False)
    if leases is not None:
        sync_dnsmasq_leases(leases)
    r = run(["systemctl", "start", "dnsmasq"], check=False)
    if r.returncode == 0:
        return
    r = run(["systemctl", "restart", "dnsmasq"], check=False)
    if r.returncode != 0:
        run(["pkill", "-HUP", "dnsmasq"], check=False)
        log("dnsmasq start/restart failed; sent SIGHUP as last resort")


def iptables(*args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    return run(["iptables", *args], check=check)


def ensure_float_chains() -> None:
    for args in (
        ["-t", "nat", "-N", "KMC_FLOAT_PRE"],
        ["-t", "nat", "-N", "KMC_FLOAT_POST"],
        ["-N", "KMC_FLOAT_FWD"],
    ):
        iptables(*args, check=False)

    def ensure_jump(table_args: list[str], chain: str, jump: str) -> None:
        if iptables(*table_args, "-C", chain, "-j", jump, check=False).returncode == 0:
            return
        iptables(*table_args, "-I", chain, "1", "-j", jump)

    ensure_jump(["-t", "nat"], "PREROUTING", "KMC_FLOAT_PRE")
    ensure_jump(["-t", "nat"], "POSTROUTING", "KMC_FLOAT_POST")
    ensure_jump([], "FORWARD", "KMC_FLOAT_FWD")


def list_managed_floats() -> list[str]:
    if not MANAGED_FLOATS_FILE.is_file():
        return []
    return [
        ln.strip()
        for ln in MANAGED_FLOATS_FILE.read_text(encoding="utf-8").splitlines()
        if ln.strip()
    ]


def set_managed_floats(floats: list[str]) -> None:
    MANAGED_FLOATS_FILE.write_text(
        ("\n".join(floats) + ("\n" if floats else "")),
        encoding="utf-8",
    )


def list_managed_routes() -> list[str]:
    if not MANAGED_ROUTES_FILE.is_file():
        return []
    return [
        ln.strip()
        for ln in MANAGED_ROUTES_FILE.read_text(encoding="utf-8").splitlines()
        if ln.strip()
    ]


def set_managed_routes(dests: list[str]) -> None:
    MANAGED_ROUTES_FILE.write_text(
        ("\n".join(dests) + ("\n" if dests else "")),
        encoding="utf-8",
    )


def list_managed_qos() -> list[str]:
    if not MANAGED_QOS_FILE.is_file():
        return []
    return [
        ln.strip()
        for ln in MANAGED_QOS_FILE.read_text(encoding="utf-8").splitlines()
        if ln.strip()
    ]


def set_managed_qos(ifaces: list[str]) -> None:
    MANAGED_QOS_FILE.write_text(
        ("\n".join(ifaces) + ("\n" if ifaces else "")),
        encoding="utf-8",
    )


def parse_netem_time(value: Any) -> str | None:
    """Return a sanitized tc netem TIME token, or None if empty."""
    v = str(value or "").strip().lower()
    if not v or v in ("0", "0s", "0ms", "0us"):
        return None
    if not _NETEM_TIME_RE.fullmatch(v):
        raise RuntimeError(f"invalid netem time {value!r} (use us, ms, or s)")
    return v


def apply_netem(iface: str, delay: str | None, jitter: str | None) -> None:
    """Replace or remove the root netem qdisc on iface (egress delay)."""
    if not delay:
        run(["tc", "qdisc", "del", "dev", iface, "root"], check=False)
        return
    cmd = ["tc", "qdisc", "replace", "dev", iface, "root", "netem", "delay", delay]
    if jitter:
        cmd.append(jitter)
    tc_check(cmd, f"tc netem delay on {iface}")


def tc_check(cmd: list[str], what: str) -> None:
    result = run(cmd, check=False)
    if result.returncode != 0:
        err = (result.stderr or result.stdout or "").strip()
        raise RuntimeError(f"{what}: {err}")


def netem_argv(delay: str, jitter: str | None) -> list[str]:
    args = ["netem", "delay", delay]
    if jitter:
        args.append(jitter)
    return args


def qos_dst_prefix_len(dst: str) -> int:
    if "/" in dst:
        try:
            return int(dst.split("/", 1)[1])
        except ValueError:
            return 32
    return 32


def parse_qos_rules(qos: dict[str, Any]) -> list[tuple[str, str | None, str | None]]:
    """Return (dst, delay|None, jitter|None). delay None means passthrough class."""
    out: list[tuple[str, str | None, str | None]] = []
    for raw in qos.get("rules") or []:
        if not isinstance(raw, dict):
            continue
        dst = str(raw.get("dst", "")).strip()
        if not dst or not _QOS_DST_RE.fullmatch(dst):
            raise RuntimeError(f"invalid qos dst {dst!r}")
        if "/" not in dst:
            dst = f"{dst}/32"
        delay = parse_netem_time(raw.get("delay"))
        jitter = parse_netem_time(raw.get("jitter")) if delay else None
        out.append((dst, delay, jitter))
    out.sort(key=lambda r: (-qos_dst_prefix_len(r[0]), r[0]))
    return out


def apply_netem_filtered(
    iface: str,
    default_delay: str | None,
    default_jitter: str | None,
    rules: list[tuple[str, str | None, str | None]],
) -> None:
    """HTB root + per-destination netem (u32 match on IP dst)."""
    run(["tc", "qdisc", "del", "dev", iface, "root"], check=False)
    tc_check(
        ["tc", "qdisc", "add", "dev", iface, "root", "handle", "1:", "htb", "default", "1"],
        f"tc htb root on {iface}",
    )
    tc_check(
        [
            "tc",
            "class",
            "add",
            "dev",
            iface,
            "parent",
            "1:",
            "classid",
            "1:1",
            "htb",
            "rate",
            "10gbit",
            "ceil",
            "10gbit",
        ],
        f"tc htb default class on {iface}",
    )
    if default_delay:
        tc_check(
            [
                "tc",
                "qdisc",
                "add",
                "dev",
                iface,
                "parent",
                "1:1",
                "handle",
                "10:",
                *netem_argv(default_delay, default_jitter),
            ],
            f"tc netem default on {iface}",
        )
    for i, (dst, delay, jitter) in enumerate(rules):
        minor = 10 + i
        classid = f"1:{minor}"
        nhandle = f"{100 + minor}:"
        tc_check(
            [
                "tc",
                "class",
                "add",
                "dev",
                iface,
                "parent",
                "1:",
                "classid",
                classid,
                "htb",
                "rate",
                "10gbit",
                "ceil",
                "10gbit",
            ],
            f"tc htb class {classid} on {iface}",
        )
        if delay:
            tc_check(
                [
                    "tc",
                    "qdisc",
                    "add",
                    "dev",
                    iface,
                    "parent",
                    classid,
                    "handle",
                    nhandle,
                    *netem_argv(delay, jitter),
                ],
                f"tc netem {classid} on {iface}",
            )
        tc_check(
            [
                "tc",
                "filter",
                "add",
                "dev",
                iface,
                "protocol",
                "ip",
                "parent",
                "1:",
                "prio",
                str(1 + i),
                "u32",
                "match",
                "ip",
                "dst",
                dst,
                "flowid",
                classid,
            ],
            f"tc filter {dst} on {iface}",
        )


def apply_qos(iface: str, qos: Any) -> bool:
    """Install or remove transit netem. True when a qdisc was left in place."""
    if not isinstance(qos, dict):
        run(["tc", "qdisc", "del", "dev", iface, "root"], check=False)
        return False
    default_delay = parse_netem_time(qos.get("delay"))
    default_jitter = parse_netem_time(qos.get("jitter")) if default_delay else None
    rules = parse_qos_rules(qos)
    if not rules:
        if not default_delay:
            run(["tc", "qdisc", "del", "dev", iface, "root"], check=False)
            return False
        apply_netem(iface, default_delay, default_jitter)
        return True
    apply_netem_filtered(iface, default_delay, default_jitter, rules)
    return True


def drop_forward(i_if: str, o_if: str) -> None:
    iptables(
        "-D", "FORWARD", "-i", i_if, "-o", o_if, "-j", "ACCEPT", check=False
    )


def get_secret_key(name: str, key: str) -> str:
    path = (
        f"/api/v1/namespaces/{urllib.parse.quote(KMC_NAMESPACE)}"
        f"/secrets/{urllib.parse.quote(name)}"
    )
    try:
        sec = api_request("GET", path, timeout=30) or {}
    except urllib.error.HTTPError as e:
        if e.code == 404:
            raise RuntimeError(f"auth key secret {name} not found") from e
        if e.code in (401, 403):
            raise RuntimeError(
                f"cannot read auth key secret {name} (HTTP {e.code})"
            ) from e
        raise RuntimeError(f"read secret {name}: HTTP {e.code}") from e
    data = sec.get("data") or {}
    raw = data.get(key)
    if not raw or not isinstance(raw, str):
        raise RuntimeError(f"secret {name} missing key {key}")
    try:
        return base64.b64decode(raw).decode("utf-8").strip()
    except Exception as e:  # noqa: BLE001
        raise RuntimeError(f"secret {name} key {key} is not valid base64") from e


def wait_iface(name: str, timeout: float = 15.0) -> bool:
    deadline = time.time() + timeout
    path = Path("/sys/class/net") / name
    while time.time() < deadline:
        if path.is_dir():
            return True
        time.sleep(0.4)
    return path.is_dir()


def tailscale_status_json() -> dict[str, Any] | None:
    if not shutil.which("tailscale"):
        return None
    result = run(["tailscale", "status", "--json"], check=False)
    if result.returncode != 0:
        return None
    try:
        doc = json.loads(result.stdout or "{}")
    except json.JSONDecodeError:
        return None
    return doc if isinstance(doc, dict) else None


def ipv4_from_tailscale_ips(values: Any) -> str:
    if not isinstance(values, list):
        return ""
    for item in values:
        s = str(item).strip()
        if s and ":" not in s:
            return s
    return ""


def fill_tailscale_status(info: dict[str, Any]) -> None:
    st = tailscale_status_json()
    if not st:
        return
    info["backendState"] = str(st.get("BackendState") or "")
    self = st.get("Self") if isinstance(st.get("Self"), dict) else {}
    info["online"] = bool(self.get("Online"))
    info["dnsName"] = str(self.get("DNSName") or "").rstrip(".")
    info["tailnetIPv4"] = ipv4_from_tailscale_ips(
        st.get("TailscaleIPs")
    ) or ipv4_from_tailscale_ips(self.get("TailscaleIPs"))
    approved: list[str] = []
    for p in self.get("PrimaryRoutes") or []:
        s = str(p).strip()
        if s:
            approved.append(s)
    info["approvedRoutes"] = approved
    advertised = [str(x).strip() for x in (info.get("advertisedRoutes") or []) if str(x).strip()]
    info["needsApproval"] = any(r not in approved for r in advertised)


def ensure_tailscale_installed() -> str | None:
    """Return None when the CLI is present, else a short error."""
    global _tailscale_install_at
    if shutil.which("tailscale") and shutil.which("tailscaled"):
        return None
    now = time.time()
    if _tailscale_install_at and now - _tailscale_install_at < 60:
        return "tailscale CLI not installed"
    _tailscale_install_at = now
    log("installing Tailscale from tailscale.com/install.sh")
    script_path = STATE_DIR / "tailscale-install.sh"
    try:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        req = urllib.request.Request(
            TAILSCALE_INSTALL_URL,
            headers={"User-Agent": "kmc-router-agent"},
        )
        ctx = ssl.create_default_context()
        with urllib.request.urlopen(req, context=ctx, timeout=60) as resp:
            body = resp.read()
        script_path.write_bytes(body)
        script_path.chmod(0o755)
        result = run(["bash", str(script_path)], check=False)
        if result.returncode != 0:
            err = (result.stderr or result.stdout or "").strip()
            return f"tailscale install failed: {err[:500]}"
    except Exception as e:  # noqa: BLE001
        return f"tailscale install failed: {e}"
    if shutil.which("tailscale") and shutil.which("tailscaled"):
        return None
    return "tailscale CLI not installed after install.sh"


def start_tailscaled() -> None:
    run(["systemctl", "enable", "--now", "tailscaled"], check=False)


def advertise_routes_flag(routes: list[str]) -> str:
    return ",".join(r for r in routes if r)


def join_or_set_tailscale(ts: dict[str, Any]) -> str | None:
    hostname = str(ts.get("hostname") or "").strip()
    routes = [
        str(x).strip()
        for x in (ts.get("advertiseRoutes") or [])
        if isinstance(x, str) and str(x).strip()
    ]
    route_flag = advertise_routes_flag(routes)
    st = tailscale_status_json()
    backend = str((st or {}).get("BackendState") or "")
    if backend == "Running":
        args = [
            "tailscale",
            "set",
            f"--advertise-routes={route_flag}",
            "--accept-dns=false",
        ]
        if hostname:
            args.append(f"--hostname={hostname}")
        result = run(args, check=False)
        if result.returncode != 0:
            err = (result.stderr or result.stdout or "").strip()
            return f"tailscale set: {err[:500]}"
        return None

    secret_name = str(ts.get("authKeySecretName") or "").strip()
    secret_key = str(ts.get("authKeySecretKey") or "").strip()
    if not secret_name or not secret_key:
        return "tailscale authKeySecretName/key missing from policy"
    auth_key = get_secret_key(secret_name, secret_key)
    if not auth_key:
        return f"secret {secret_name} key {secret_key} is empty"

    args = [
        "tailscale",
        "up",
        f"--advertise-routes={route_flag}",
        "--accept-dns=false",
        "--accept-routes=false",
        "--timeout=60s",
    ]
    if hostname:
        args.append(f"--hostname={hostname}")
    env = os.environ.copy()
    env["TS_AUTHKEY"] = auth_key
    result = subprocess.run(
        args, check=False, text=True, capture_output=True, env=env
    )
    if result.returncode != 0:
        err = (result.stderr or result.stdout or "").strip()
        return f"tailscale up: {err[:500]}"
    wait_iface(TAILSCALE_IFACE, timeout=15)
    return None


def ensure_tailscale_forward(private_ifaces: list[str]) -> None:
    if not Path(f"/sys/class/net/{TAILSCALE_IFACE}").is_dir():
        return
    run(["sysctl", "-w", f"net.ipv4.conf.{TAILSCALE_IFACE}.rp_filter=2"], check=False)
    for priv in private_ifaces:
        if not priv:
            continue
        ensure_forward(TAILSCALE_IFACE, priv)
        ensure_forward(priv, TAILSCALE_IFACE)


def disable_tailscale(private_ifaces: list[str]) -> None:
    if shutil.which("tailscale"):
        run(["tailscale", "set", "--advertise-routes="], check=False)
        run(["tailscale", "down"], check=False)
    for priv in private_ifaces:
        if not priv:
            continue
        drop_forward(TAILSCALE_IFACE, priv)
        drop_forward(priv, TAILSCALE_IFACE)


def apply_tailscale(doc: dict[str, Any], private_ifaces: list[str]) -> None:
    """Join/advertise or tear down. Never raises — errors go to status JSON."""
    global _last_tailscale
    ts = doc.get("tailscale") if isinstance(doc, dict) else None
    if not isinstance(ts, dict) or not ts:
        disable_tailscale(private_ifaces)
        _last_tailscale = None
        return
    advertised = [
        str(x).strip()
        for x in (ts.get("advertiseRoutes") or [])
        if str(x).strip()
    ]
    info: dict[str, Any] = {
        "backendState": "",
        "tailnetIPv4": "",
        "dnsName": "",
        "advertisedRoutes": advertised,
        "approvedRoutes": [],
        "online": False,
        "needsApproval": False,
        "lastError": "",
    }
    try:
        err = ensure_tailscale_installed()
        if err:
            info["lastError"] = err
            info["backendState"] = "NeedsInstall"
            _last_tailscale = info
            return
        start_tailscaled()
        join_err = join_or_set_tailscale(ts)
        if join_err:
            info["lastError"] = join_err
        fill_tailscale_status(info)
        ensure_tailscale_forward(private_ifaces)
        if info.get("backendState") == "Running" and not info.get("lastError"):
            if not Path(f"/sys/class/net/{TAILSCALE_IFACE}").is_dir():
                info["lastError"] = f"waiting for {TAILSCALE_IFACE}"
    except Exception as e:  # noqa: BLE001
        info["lastError"] = str(e)[:500]
        log(f"tailscale apply failed: {e}")
        traceback.print_exc()
    _last_tailscale = info


def refresh_tailscale_on_heartbeat() -> None:
    """Retry join / refresh status without re-applying the full dataplane."""
    if _last_policy_doc is None:
        return
    ts = _last_policy_doc.get("tailscale")
    if not isinstance(ts, dict) or not ts:
        return
    state = str((_last_tailscale or {}).get("backendState") or "")
    last_err = str((_last_tailscale or {}).get("lastError") or "")
    if state == "Running" and not last_err and _last_tailscale is not None:
        fill_tailscale_status(_last_tailscale)
        return
    apply_tailscale(_last_policy_doc, _last_private_ifaces)


def ensure_forward(i_if: str, o_if: str) -> None:
    if (
        iptables("-C", "FORWARD", "-i", i_if, "-o", o_if, "-j", "ACCEPT", check=False).returncode
        != 0
    ):
        iptables("-A", "FORWARD", "-i", i_if, "-o", o_if, "-j", "ACCEPT")


def iface_conf_stem(iface_doc: dict[str, Any]) -> str:
    vpc = str(iface_doc.get("vpc", "")).strip()
    ns = str(iface_doc.get("namespace", "")).strip()
    if ns:
        return f"{ns}_{vpc}"
    return vpc


def lease_matches(lease: dict[str, Any], vpc: str, ns: str) -> bool:
    if str(lease.get("vpc", "")).strip() != vpc:
        return False
    lns = str(lease.get("namespace", "")).strip()
    if ns and lns:
        return lns == ns
    return True


def apply_transit(
    doc: dict[str, Any], private_ifaces: list[str]
) -> str | None:
    """Program TransitGateway NICs, static routes, QoS, and FORWARD. None when done."""
    transits = doc.get("transit") or []
    desired: list[str] = []
    transit_ifaces: list[str] = []
    pending: list[str] = []
    qos_ifaces: list[str] = []

    for t in transits:
        if not isinstance(t, dict):
            continue
        mac = str(t.get("mac", "")).strip().lower()
        address = str(t.get("address", "")).strip()
        gateway = str(t.get("gateway", "")).strip() or "tgw"
        if not mac or not address:
            continue
        host = address.split("/")[0].strip()
        cidr = address if "/" in address else f"{host}/24"
        iface = ensure_private_l3(mac, host, cidr)
        if not iface:
            pending.append(f"{gateway}({mac})")
            continue
        transit_ifaces.append(iface)
        if apply_qos(iface, t.get("qos")):
            qos_ifaces.append(iface)
        for rte in t.get("routes") or []:
            if not isinstance(rte, dict):
                continue
            dst = str(rte.get("dst", "")).strip()
            via = str(rte.get("via", "")).strip()
            if not dst or not via:
                continue
            result = run(
                ["ip", "route", "replace", dst, "via", via, "dev", iface],
                check=False,
            )
            if result.returncode != 0:
                err = (result.stderr or result.stdout or "").strip()
                raise RuntimeError(f"ip route replace {dst} via {via} dev {iface}: {err}")
            desired.append(dst)
        for priv in private_ifaces:
            ensure_forward(priv, iface)
            ensure_forward(iface, priv)

    for a in transit_ifaces:
        for b in transit_ifaces:
            if a == b:
                continue
            ensure_forward(a, b)

    desired_set = set(desired)
    for old in list_managed_routes():
        if old in desired_set:
            continue
        run(["ip", "route", "del", old], check=False)
    set_managed_routes(sorted(desired_set))

    qos_set = set(qos_ifaces)
    for old in list_managed_qos():
        if old in qos_set:
            continue
        apply_netem(old, None, None)
    set_managed_qos(sorted(qos_set))

    if pending:
        return f"waiting for transit Multus NIC(s): {', '.join(pending)}"
    if transit_ifaces:
        log(
            f"transit ifaces={len(transit_ifaces)} routes={len(desired_set)} "
            f"qos={len(qos_set)}"
        )
    return None


_PING_RTT_RE = re.compile(
    r"(?:rtt|round-trip) min/avg/max(?:/mdev)? = [\d.]+/([\d.]+)/",
    re.I,
)
_PING_LOSS_RE = re.compile(r"(\d+(?:\.\d+)?)% packet loss", re.I)


def parse_ping_output(stdout: str) -> tuple[float | None, int]:
    """Return (avg_rtt_ms, loss_percent). avg is None when no replies."""
    loss = 100
    m_loss = _PING_LOSS_RE.search(stdout or "")
    if m_loss:
        try:
            loss = int(round(float(m_loss.group(1))))
        except ValueError:
            loss = 100
        if loss < 0:
            loss = 0
        if loss > 100:
            loss = 100
    m_rtt = _PING_RTT_RE.search(stdout or "")
    if not m_rtt:
        return None, loss
    try:
        avg = float(m_rtt.group(1))
    except ValueError:
        return None, loss
    if avg < 0:
        return None, loss
    return avg, loss


def _peer_entries(transit: dict[str, Any]) -> list[dict[str, str]]:
    """Unique peers to probe: policy peers, else unique route vias."""
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    raw_peers = transit.get("peers") or []
    if isinstance(raw_peers, list):
        for p in raw_peers:
            if not isinstance(p, dict):
                continue
            addr = str(p.get("address", "")).strip().split("/")[0].strip()
            if not addr or addr in seen:
                continue
            seen.add(addr)
            out.append(
                {
                    "name": str(p.get("name", "")).strip(),
                    "address": addr,
                    "router": str(p.get("router", "")).strip(),
                    "namespace": str(p.get("namespace", "")).strip(),
                }
            )
    if out:
        return out
    for rte in transit.get("routes") or []:
        if not isinstance(rte, dict):
            continue
        via = str(rte.get("via", "")).strip().split("/")[0].strip()
        if not via or via in seen:
            continue
        seen.add(via)
        out.append({"name": "", "address": via, "router": "", "namespace": ""})
    return out


def probe_peer_latency(doc: dict[str, Any] | None) -> list[dict[str, Any]]:
    """ICMP ping each TransitGateway peer from the transit NIC."""
    if not isinstance(doc, dict):
        return []
    if not shutil.which("ping"):
        log("ping not found; install iputils-ping to report peer latency")
        return []
    now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    samples: list[dict[str, Any]] = []
    for t in doc.get("transit") or []:
        if not isinstance(t, dict):
            continue
        gateway = str(t.get("gateway", "")).strip() or "tgw"
        mac = str(t.get("mac", "")).strip().lower()
        self_addr = str(t.get("address", "")).strip().split("/")[0].strip()
        iface = if_by_mac(mac) if mac else None
        for peer in _peer_entries(t):
            addr = peer["address"]
            if self_addr and addr == self_addr:
                continue
            sample: dict[str, Any] = {
                "gateway": gateway,
                "name": peer["name"],
                "address": addr,
                "reachable": False,
                "loss": 100,
                "checkedAt": now,
            }
            if not iface:
                samples.append(sample)
                continue
            try:
                result = subprocess.run(
                    [
                        "ping",
                        "-4",
                        "-n",
                        "-c",
                        "3",
                        "-i",
                        "0.2",
                        "-W",
                        "1",
                        "-I",
                        iface,
                        addr,
                    ],
                    check=False,
                    text=True,
                    capture_output=True,
                    timeout=8,
                )
            except FileNotFoundError:
                log("ping not found; install iputils-ping to report peer latency")
                samples.append(sample)
                continue
            except subprocess.TimeoutExpired:
                samples.append(sample)
                continue
            avg, loss = parse_ping_output(result.stdout or "")
            sample["loss"] = loss
            if avg is not None and loss < 100:
                sample["reachable"] = True
                sample["rttMs"] = int(round(avg))
            samples.append(sample)
    if samples:
        log(f"peer latency samples={len(samples)}")
    return samples


def iface_ipv4_cidrs(iface: str) -> list[str]:
    out = run(["ip", "-4", "-o", "addr", "show", "dev", iface], check=False)
    cidrs: list[str] = []
    for line in (out.stdout or "").splitlines():
        parts = line.split()
        if "inet" in parts:
            i = parts.index("inet")
            if i + 1 < len(parts):
                cidrs.append(parts[i + 1])
    return cidrs


def send_garp(iface: str, ip: str) -> None:
    """Announce floating IP via arping (iputils-arping is installed by cloud-init)."""
    # -U: unsolicited ARP (update neighbors); -A: advertise mode on some builds
    for args in (
        ["arping", "-c", "2", "-U", "-I", iface, ip],
        ["arping", "-c", "2", "-A", "-I", iface, ip],
    ):
        r = run(args, check=False)
        if r.returncode == 0:
            return
    log(
        f"garp {ip} on {iface} failed: arping not available or failed "
        f"(install iputils-arping)"
    )


def ensure_float_addr(iface: str, pub: str) -> None:
    want = f"{pub}/32"
    existing = iface_ipv4_cidrs(iface)
    has_exact = want in existing
    for cidr in existing:
        ip = cidr.split("/")[0]
        if ip == pub and cidr != want:
            run(["ip", "addr", "del", cidr, "dev", iface], check=False)
            has_exact = False
    if not has_exact:
        run(["ip", "addr", "add", want, "dev", iface], check=False)
    run(["sysctl", "-w", f"net.ipv4.conf.{iface}.arp_notify=1"], check=False)
    send_garp(iface, pub)


def apply_external_and_floats(
    doc: dict[str, Any], private_ifaces: list[str]
) -> str | None:
    """SNAT/MASQUERADE + floating IPs + port forwards when external gateway is set.

    Owns external primary L3 (primaryCidr + default via pool gateway). Returns a
    pending message if the public Multus NIC is not present yet; None when done
    (including when external is absent).
    """
    external = doc.get("external") or None
    floats = doc.get("floatingIPs") or []
    port_forwards = doc.get("portForwards") or []

    # Clear float chains even without external so removals stick after clearExternal.
    ensure_float_chains()
    iptables("-t", "nat", "-F", "KMC_FLOAT_PRE", check=False)
    iptables("-t", "nat", "-F", "KMC_FLOAT_POST", check=False)
    iptables("-F", "KMC_FLOAT_FWD", check=False)

    if not external or not isinstance(external, dict):
        for old in list_managed_floats():
            # Best-effort: cannot know public iface without external; skip del
            pass
        set_managed_floats([])
        return None

    public_mac = str(external.get("mac", "")).strip().lower()
    snat = external.get("snat", True)
    if not public_mac:
        log("external present but no mac; skip SNAT/floats")
        return None

    primary_cidr = str(external.get("primaryCidr", "")).strip()
    primary_pub = primary_cidr.split("/")[0].strip() if primary_cidr else ""
    ext_gw = str(external.get("gateway", "")).strip()

    public_if = ensure_external_primary(public_mac, primary_cidr, ext_gw)
    if not public_if:
        return f"waiting for external Multus NIC ({public_mac})"

    # Ensure MASQUERADE for general egress when snat enabled.
    if snat:
        if (
            iptables(
                "-t",
                "nat",
                "-C",
                "POSTROUTING",
                "-o",
                public_if,
                "-j",
                "MASQUERADE",
                check=False,
            ).returncode
            != 0
        ):
            iptables(
                "-t",
                "nat",
                "-A",
                "POSTROUTING",
                "-o",
                public_if,
                "-j",
                "MASQUERADE",
            )
        for priv in private_ifaces:
            # Egress private → public
            if (
                iptables(
                    "-C",
                    "FORWARD",
                    "-i",
                    priv,
                    "-o",
                    public_if,
                    "-j",
                    "ACCEPT",
                    check=False,
                ).returncode
                != 0
            ):
                iptables("-A", "FORWARD", "-i", priv, "-o", public_if, "-j", "ACCEPT")
            # Ingress public → private (NEW + established) for DNAT / return traffic
            if (
                iptables(
                    "-C",
                    "FORWARD",
                    "-i",
                    public_if,
                    "-o",
                    priv,
                    "-j",
                    "ACCEPT",
                    check=False,
                ).returncode
                != 0
            ):
                iptables(
                    "-A",
                    "FORWARD",
                    "-i",
                    public_if,
                    "-o",
                    priv,
                    "-j",
                    "ACCEPT",
                )

    new_floats: list[str] = []
    seen_pub: set[str] = set()

    def track_pub(pub: str) -> None:
        if not pub or pub in seen_pub:
            return
        seen_pub.add(pub)
        new_floats.append(f"{pub}/32")
        # Primary is installed with its pool prefix by ensure_external_primary;
        # secondary FIPs / port-forward host IPs land as /32.
        if pub != primary_pub:
            ensure_float_addr(public_if, pub)
        else:
            # Re-announce primary so neighbors learn the router MAC.
            send_garp(public_if, pub)

    # Port-specific DNAT first (more specific than 1:1 float rules).
    pf_count = 0
    for pf in port_forwards:
        if not isinstance(pf, dict):
            continue
        pub = str(pf.get("public", "")).split("/")[0].strip()
        priv = str(pf.get("private", "")).split("/")[0].strip()
        proto = str(pf.get("protocol", "tcp")).strip().lower()
        if proto not in ("tcp", "udp"):
            continue
        try:
            pub_port = int(pf.get("publicPort"))
            priv_port = int(pf.get("privatePort"))
        except (TypeError, ValueError):
            continue
        if not pub or not priv or not (1 <= pub_port <= 65535) or not (1 <= priv_port <= 65535):
            continue
        track_pub(pub)
        iptables(
            "-t",
            "nat",
            "-A",
            "KMC_FLOAT_PRE",
            "-p",
            proto,
            "-d",
            f"{pub}/32",
            "--dport",
            str(pub_port),
            "-j",
            "DNAT",
            "--to-destination",
            f"{priv}:{priv_port}",
        )
        iptables(
            "-A",
            "KMC_FLOAT_FWD",
            "-p",
            proto,
            "-d",
            f"{priv}/32",
            "--dport",
            str(priv_port),
            "-j",
            "ACCEPT",
        )
        iptables(
            "-A",
            "KMC_FLOAT_FWD",
            "-p",
            proto,
            "-s",
            f"{priv}/32",
            "--sport",
            str(priv_port),
            "-j",
            "ACCEPT",
        )
        pf_count += 1

    for f in floats:
        if not isinstance(f, dict):
            continue
        pub = str(f.get("public", "")).split("/")[0].strip()
        priv = str(f.get("private", "")).split("/")[0].strip()
        if not pub:
            continue
        track_pub(pub)
        if not priv:
            # Held: address on NIC, no 1:1 DNAT (may still host port forwards).
            continue
        iptables(
            "-t",
            "nat",
            "-A",
            "KMC_FLOAT_PRE",
            "-d",
            f"{pub}/32",
            "-j",
            "DNAT",
            "--to-destination",
            priv,
        )
        iptables(
            "-t",
            "nat",
            "-A",
            "KMC_FLOAT_POST",
            "-s",
            f"{priv}/32",
            "-o",
            public_if,
            "-j",
            "SNAT",
            "--to-source",
            pub,
        )
        iptables("-A", "KMC_FLOAT_FWD", "-d", f"{priv}/32", "-j", "ACCEPT")
        iptables("-A", "KMC_FLOAT_FWD", "-s", f"{priv}/32", "-j", "ACCEPT")

    for old in list_managed_floats():
        old_ip = old.split("/")[0]
        if any(nf.split("/")[0] == old_ip for nf in new_floats):
            continue
        # Never remove the external primary from the NIC.
        if primary_pub and old_ip == primary_pub:
            continue
        run(["ip", "addr", "del", old, "dev", public_if], check=False)
        run(["ip", "addr", "del", f"{old_ip}/32", "dev", public_if], check=False)

    set_managed_floats(new_floats)
    log(
        f"external on {public_if}: primary={primary_cidr or '-'} snat={snat} "
        f"floats={len(floats)} portForwards={pf_count} managedAddrs={len(new_floats)}"
    )
    return None


def apply_policy(doc: dict[str, Any]) -> tuple[str, str, str]:
    """Apply RouterPolicy.

    Returns ``(status, generation, error)`` where status is Ready, Pending, or Error.
    Pending means one or more Multus NICs (private or external) are not yet present.
    """
    meta = doc.get("metadata") or {}
    generation = str(meta.get("generation", ""))
    interfaces = doc.get("interfaces") or []
    leases_all = doc.get("leases") or []

    ensure_dnsmasq_main()
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    DNSMASQ_D.mkdir(parents=True, exist_ok=True)

    # Enable forwarding between private interfaces (multi-VPC) + external
    run(["sysctl", "-w", "net.ipv4.ip_forward=1"], check=False)
    run(["sysctl", "-w", "net.ipv4.conf.all.rp_filter=2"], check=False)

    active_vpcs: set[str] = set()
    private_ifaces: list[str] = []
    pending_macs: list[str] = []
    for iface_doc in interfaces:
        vpc = str(iface_doc.get("vpc", "")).strip()
        mac = str(iface_doc.get("mac", "")).strip().lower()
        cidr = str(iface_doc.get("cidr", "")).strip()
        gateway = str(iface_doc.get("gateway", "")).strip()
        domain = str(iface_doc.get("domain", "")).strip()
        dhcp = iface_doc.get("dhcp") or {}
        enabled = dhcp.get("enabled", True)
        lease_time = str(dhcp.get("leaseTime", "12h")).strip() or "12h"
        if not vpc or not mac or not cidr or not gateway:
            log(f"skip incomplete interface: {iface_doc!r}")
            continue
        if not enabled:
            continue
        iface = ensure_private_l3(mac, gateway, cidr)
        if not iface:
            pending_macs.append(f"{vpc}({mac})")
            log(f"pending private NIC for VPC {vpc} MAC {mac}")
            continue
        private_ifaces.append(iface)
        ns = str(iface_doc.get("namespace", "")).strip()
        stem = iface_conf_stem(iface_doc)
        active_vpcs.add(stem)
        vpc_leases = [
            L
            for L in leases_all
            if isinstance(L, dict) and lease_matches(L, vpc, ns)
        ]
        conf = render_vpc_dnsmasq(
            vpc=vpc,
            iface=iface,
            cidr=cidr,
            gateway=gateway_address(gateway),
            domain=domain,
            lease_time=lease_time,
            leases=vpc_leases,
        )
        path = DNSMASQ_D / f"{stem}.conf"
        path.write_text(conf, encoding="utf-8")
        log(f"wrote {path} ({len(vpc_leases)} leases) on {iface} addr={gateway_address(gateway)}")

    # Remove stale per-VPC confs
    for path in DNSMASQ_D.glob("*.conf"):
        stem = path.stem
        if stem not in active_vpcs:
            path.unlink(missing_ok=True)
            log(f"removed stale {path}")

    # Inter-private FORWARD among ready ifaces
    for a in private_ifaces:
        for b in private_ifaces:
            if a == b:
                continue
            ensure_forward(a, b)

    ext_pending = apply_external_and_floats(doc, private_ifaces)
    transit_pending = apply_transit(doc, private_ifaces)
    global _last_private_ifaces
    _last_private_ifaces = list(private_ifaces)
    # After external L3 so tailscaled has a default route. Failures stay in
    # the Tailscale annotation — do not mark the whole agent Error.
    apply_tailscale(doc, private_ifaces)
    reload_dnsmasq(leases_all if isinstance(leases_all, list) else [])

    if pending_macs:
        msg = f"waiting for Multus NIC(s): {', '.join(pending_macs)}"
        return "Pending", generation, msg
    if ext_pending:
        return "Pending", generation, ext_pending
    if transit_pending:
        return "Pending", generation, transit_pending
    if not private_ifaces and interfaces:
        return "Pending", generation, "no private interfaces ready"
    return "Ready", generation, ""


def policy_fingerprint(raw: str) -> str:
    return sha256_text(raw.replace("\r\n", "\n"))


def reconcile_once(*, force: bool = False) -> None:
    """Apply policy.json when it changes; skip annotation-only watch events.

    Always GET the ConfigMap so we never trust a partial watch object. Compare
    a hash of policy.json so reformatting / annotation-only updates do not
    flush iptables DNAT (which would send FIP SSH to the router itself).

    While status is Pending (waiting for Multus hotplug), re-apply even when the
    policy fingerprint is unchanged so L3 can land without a ConfigMap write.
    """
    global _last_apply_status, _pending_since, _last_policy_doc

    cm = get_configmap()
    if maybe_self_update(cm):
        return
    data = cm.get("data") or {}
    raw = data.get(KMC_POLICY_KEY, "") or "{}"
    if not isinstance(raw, str):
        raw = "{}"
    raw = raw.replace("\r\n", "\n")
    if not raw.endswith("\n") and raw.strip():
        # Normalize trailing newline for stable comparison
        raw_cmp = raw
    else:
        raw_cmp = raw

    fp = policy_fingerprint(raw_cmp)
    pending_retry = _last_apply_status == "Pending"
    if not force and not pending_retry and APPLIED_FILE.is_file():
        try:
            prev = APPLIED_FILE.read_text(encoding="utf-8").strip()
            # File may store fingerprint (sha256:...) or legacy raw policy body
            if prev == fp or prev == raw_cmp or prev == raw_cmp.strip():
                return
            if prev.startswith("sha256:") and prev[7:] == fp:
                return
        except OSError:
            pass

    try:
        doc = json.loads(raw_cmp) if str(raw_cmp).strip() else {}
    except json.JSONDecodeError as e:
        _last_apply_status = "Error"
        patch_status(status="Error", error=f"invalid policy JSON: {e}")
        raise
    if isinstance(doc, dict):
        _last_policy_doc = doc

    status, generation, err = apply_policy(doc)
    now = time.time()
    if status == "Pending":
        if _pending_since is None:
            _pending_since = now
        elapsed = now - _pending_since
        if elapsed >= KMC_IFACE_PENDING_TIMEOUT_SECONDS:
            err = f"{err} (after {int(elapsed)}s)"
            # Stay in retry loop (_last_apply_status Pending) but surface Error in UI.
            _last_apply_status = "Pending"
            patch_status(status="Error", generation=str(generation), error=err)
            log(f"pending timeout generation={generation or '?'}: {err}")
            return
        _last_apply_status = "Pending"
        # Do not write APPLIED_FILE — stay sticky-pending until Ready
        patch_status(status="Pending", generation=str(generation), error=err)
        log(f"pending generation={generation or '?'}: {err}")
        return

    _pending_since = None
    _last_apply_status = status
    try:
        # Store fingerprint only — smaller and stable
        APPLIED_FILE.write_text(f"sha256:{fp}\n", encoding="utf-8")
    except OSError as e:
        log(f"write applied policy failed: {e}")
    latency = None
    if status == "Ready" and (doc.get("transit") or []):
        latency = probe_peer_latency(doc)
    patch_status(
        status=status,
        generation=str(generation),
        applied=True,
        error=err if status != "Ready" else "",
        peer_latency=latency,
    )
    log(
        f"applied status={status} generation={generation or '?'} "
        f"floats={len(doc.get('floatingIPs') or [])} "
        f"portForwards={len(doc.get('portForwards') or [])}"
    )


def watch_loop() -> None:
    """Watch policy ConfigMap; re-apply only when policy.json changes.

    Heartbeat on watch timeout (not on every event) to limit annotation churn.
    """
    last_resync = 0.0
    resource_version = ""
    if LAST_RV_FILE.is_file():
        resource_version = LAST_RV_FILE.read_text(encoding="utf-8").strip()

    while not _shutdown:
        now = time.time()
        need_resync = not resource_version or (now - last_resync) >= KMC_RESYNC_SECONDS
        if need_resync:
            try:
                cm = get_configmap()
                resource_version = str(
                    (cm.get("metadata") or {}).get("resourceVersion") or ""
                )
                if resource_version:
                    LAST_RV_FILE.write_text(resource_version, encoding="utf-8")
                reconcile_once(force=True)
                last_resync = time.time()
                resource_version = str(
                    (get_configmap().get("metadata") or {}).get("resourceVersion")
                    or resource_version
                )
                if resource_version:
                    LAST_RV_FILE.write_text(resource_version, encoding="utf-8")
            except Exception as e:  # noqa: BLE001
                log(f"resync failed: {e}")
                traceback.print_exc()
                patch_status(status="Error", error=str(e))
                time.sleep(KMC_RECONNECT_SECONDS)
                continue

        # While waiting for Multus NICs, poll aggressively instead of long watch.
        if _last_apply_status == "Pending":
            watch_timeout = max(3, min(KMC_PENDING_RETRY_SECONDS, KMC_HEARTBEAT_SECONDS))
        else:
            watch_timeout = max(5, min(KMC_HEARTBEAT_SECONDS, KMC_WATCH_TIMEOUT_SECONDS))
        qs = urllib.parse.urlencode(
            {
                "watch": "true",
                "allowWatchBookmarks": "true",
                "timeoutSeconds": str(watch_timeout),
                "fieldSelector": f"metadata.name={KMC_POLICY_CM}",
                "resourceVersion": resource_version,
            }
        )
        path = (
            f"/api/v1/namespaces/{urllib.parse.quote(KMC_NAMESPACE)}"
            f"/configmaps?{qs}"
        )
        resp = None
        try:
            resp = api_request(
                "GET",
                path,
                timeout=watch_timeout + 60,
                stream=True,
            )
            while not _shutdown:
                line = resp.readline()
                if not line:
                    break
                line = line.decode("utf-8") if isinstance(line, bytes) else line
                line = line.strip()
                if not line:
                    continue
                try:
                    event = json.loads(line)
                except json.JSONDecodeError:
                    continue
                obj = event.get("object") or {}
                meta = obj.get("metadata") or {}
                new_rv = meta.get("resourceVersion")
                if new_rv:
                    resource_version = str(new_rv)
                    LAST_RV_FILE.write_text(resource_version, encoding="utf-8")
                etype = event.get("type", "")
                if etype == "BOOKMARK":
                    continue
                if etype in ("ADDED", "MODIFIED", "DELETED"):
                    # Always GET; compare policy hash — ignore annotation-only noise
                    reconcile_once(force=False)
                    last_resync = time.time()
            # Watch ended (timeout) — heartbeat; re-apply while Pending (hotplug lag)
            if _last_apply_status == "Pending":
                try:
                    reconcile_once(force=True)
                    last_resync = time.time()
                except Exception as e:  # noqa: BLE001
                    log(f"pending retry failed: {e}")
                    traceback.print_exc()
            else:
                latency = None
                if (
                    _last_apply_status == "Ready"
                    and _last_policy_doc is not None
                    and (_last_policy_doc.get("transit") or [])
                ):
                    latency = probe_peer_latency(_last_policy_doc)
                try:
                    refresh_tailscale_on_heartbeat()
                except Exception as e:  # noqa: BLE001
                    log(f"tailscale heartbeat failed: {e}")
                    traceback.print_exc()
                patch_status(heartbeat_only=True, peer_latency=latency)
        except Exception as e:  # noqa: BLE001
            log(f"watch/reconcile error: {e}")
            traceback.print_exc()
            patch_status(status="Error", error=str(e))
            time.sleep(KMC_RECONNECT_SECONDS)
        finally:
            if resp is not None:
                try:
                    resp.close()
                except Exception:  # noqa: BLE001
                    pass


def on_signal(signum: int, _frame: Any) -> None:
    global _shutdown
    log(f"signal {signum}; shutting down")
    _shutdown = True


def main() -> None:
    load_env_file(ENV_FILE)
    apply_config_from_env()
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)
    log(f"starting version={AGENT_VERSION} cm={KMC_NAMESPACE}/{KMC_POLICY_CM}")
    patch_status(status="Pending")
    try:
        reconcile_once()
    except Exception as e:  # noqa: BLE001
        log(f"initial reconcile failed: {e}")
        traceback.print_exc()
        patch_status(status="Error", error=str(e))
    watch_loop()


if __name__ == "__main__":
    main()
