#!/usr/bin/python3
"""Installed by cloud-init. Only named operations are available to the console."""
import http.client
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit

STATE = Path("/var/lib/kmc")
RUN = Path("/run/kmc-setup")
CODEX = "/usr/local/bin/codex"
TAILSCALE_RULES = Path("/etc/systemd/system/tailscaled.service.d/kmc.conf")
# https://github.com/openai/codex/releases/expanded_assets/rust-v0.177.4
VERSION = "0.177.4"
DIGEST = {
    "x86_64": "ce7f935d57c42f85e579062da33705e99bd1f88dd174d2abd866db077e63d22c",
    "aarch64": "191243322a421a9d6004051abae7258438566b726ac748d91a10c6aaf01bfeff",
}


def run(*args, stdin=None, check=True, timeout=15):
    return subprocess.run(args, input=stdin, capture_output=True, check=check,
                          text=True, timeout=timeout)


def install_packages(packages):
    # An explicit apt install normally upgrades already-installed packages.
    # On images with held libraries this can break even unrelated installs.
    os.environ["DEBIAN_FRONTEND"] = "noninteractive"
    run("apt-get", "update", timeout=240)
    run("apt-get", "-y", "--no-upgrade", "--no-remove", "-o", "DPkg::Lock::Timeout=90",
        "install", *packages, timeout=600)


def install_base(config):
    packages = config.get("packages", [])
    if not packages or (STATE / "packages-ready").exists():
        return
    install_packages(packages)
    if "qemu-guest-agent" in packages:
        run("systemctl", "enable", "--now", "qemu-guest-agent")
    if "docker.io" in packages:
        run("usermod", "-aG", "docker", config["user"])
    (STATE / "packages-ready").touch()


def install_codex():
    if Path(CODEX).is_file():
        return
    arch = os.uname().machine
    name = f"codex-{arch}-unknown-linux-musl"
    url = f"https://github.com/openai/codex/releases/download/rust-v{VERSION}/{name}.tar.gz"
    with tempfile.TemporaryDirectory() as work:
        archive = work + "/codex.tgz"
        run("curl", "-fsSL", "--retry", "3", "--proto", "=https", url, "-o", archive, timeout=300)
        run("sha256sum", "-c", "-", stdin=f"{DIGEST[arch]}  {archive}\n")
        run("tar", "-xzf", archive, "-C", work, timeout=60)
        run("install", "-m", "0755", work + "/" + name, CODEX)


def firewall():
    # Before destination NAT (including Docker), after connection tracking.
    # Use a private chain and keep rules effective across tailscaled restarts.
    run("nft", "-f", "-", stdin="""table inet kmc_devbox {}
flush table inet kmc_devbox
table inet kmc_devbox {
  chain ingress {
    type filter hook prerouting priority -110; policy accept;
    iifname "tailscale0" ct state established,related accept
    iifname "tailscale0" tcp dport 22 accept
    iifname "tailscale0" drop
  }
}
""")


def install_tailscale():
    if not shutil.which("tailscale"):
        release = run("lsb_release", "-cs").stdout.strip()
        base = "https://pkgs.tailscale.com/stable/ubuntu/" + release
        for suffix, path in [("noarmor.gpg", "/usr/share/keyrings/tailscale-archive-keyring.gpg"),
                             ("tailscale-keyring.list", "/etc/apt/sources.list.d/tailscale.list")]:
            run("curl", "-fsSL", "--retry", "3", base + "." + suffix, "-o", path, timeout=60)
            os.chmod(path, 0o644)
    missing = [package for tool, package in (("tailscale", "tailscale"), ("nft", "nftables"))
               if not shutil.which(tool)]
    if missing:
        install_packages(missing)
    TAILSCALE_RULES.parent.mkdir(parents=True, exist_ok=True)
    TAILSCALE_RULES.write_text("[Service]\nExecStartPre=/usr/local/sbin/kmc-setup firewall\n")
    run("systemctl", "daemon-reload")
    firewall()
    run("systemctl", "enable", "--now", "tailscaled")


def active(name):
    return run("systemctl", "is-active", "--quiet", "kmc-" + name, check=False).returncode == 0


def installing():
    if active("devbox-install"):
        return True
    # SSH can come up before cloud-init starts the install unit.
    return not (STATE / "ready").exists() and run(
        "cloud-init", "status", check=False).stdout.strip() == "status: running"


def start(name, args, user=None):
    # Login continues if the web page closes. Output is root-only in tmpfs,
    # never in cloud-init output, journal, Kubernetes metadata or arguments.
    if active(name):
        return
    output = RUN / name
    output.write_text("")
    if user:
        # Have systemd open the private output file before dropping privileges.
        args = ["sudo", "-n", "-H", "-u", user, "--", *args]
    run("systemd-run", "--quiet", "--collect", "--unit=kmc-" + name,
        "-p", "RuntimeMaxSec=900", "-p", "StandardOutput=file:" + str(output),
        "-p", "StandardError=inherit", *args)


def login_output(name):
    output = RUN / name
    if not active(name) or not output.exists():
        output.unlink(missing_ok=True)
        return ""
    with output.open() as f:
        return re.sub(r"\x1b\[[0-9;]*m", "", f.read(8192))


def tail_status():
    if not shutil.which("tailscale") or not TAILSCALE_RULES.is_file():
        return {}
    result = run("tailscale", "status", "--json", check=False, timeout=6)
    try:
        return json.loads(result.stdout)
    except ValueError:
        return {}


def git_user(config):
    user = config["user"]
    home = Path(pwd.getpwnam(user).pw_dir)
    return ["sudo", "-H", "-u", user, "--", "env", "GIT_TERMINAL_PROMPT=0"], home


def prepare_git(config):
    # This key belongs to the developer. Never return the private half.
    as_user, home = git_user(config)
    folder = home / ".config/kmc"
    key = str(folder / "git.pem")
    run(*as_user, "mkdir", "-p", "-m", "700", str(folder))
    if run(*as_user, "test", "-s", key, check=False).returncode != 0:
        run(*as_user, "openssl", "genpkey", "-algorithm", "EC", "-pkeyopt",
            "ec_paramgen_curve:prime256v1", "-out", key)
    public = run(*as_user, "openssl", "pkey", "-in", key, "-pubout").stdout
    return "".join(public.splitlines()[1:-1])


def checkout(config, grant):
    as_user, home = git_user(config)
    repo = grant["repo"]
    if not re.fullmatch(r"[A-Za-z0-9-]+/[A-Za-z0-9._-]+", repo) or repo.split("/")[1] in (".", ".."):
        raise ValueError("Invalid repository")
    target = home / "src" / repo.split("/")[1]
    url = f"https://github.com/{repo}.git"
    run(*as_user, "mkdir", "-p", str(target.parent))
    if target.exists():
        remote = run(*as_user, "git", "-C", str(target), "config", "--local", "--get", "remote.origin.url")
        if remote.stdout.strip() != url or not (target / ".git").is_dir():
            raise ValueError("Refusing to replace a different checkout")
    # The helper receives no GitHub credentials or KMC session cookies on disk.
    run(*as_user, "sh", "-ec", 'umask 077; cat > "$HOME/.config/kmc/git.json"', stdin=json.dumps(grant))
    helper = "/usr/local/sbin/kmc-setup"
    if not target.exists():
        run(*as_user, "git", "-c", "credential.useHttpPath=true", "-c", "credential.helper=",
            "-c", "credential.helper=" + helper, "clone", "--", url, str(target), timeout=180)
    else:
        # A matching checkout may have uncommitted changes. Verify remote access only.
        run(*as_user, "git", "-c", "credential.useHttpPath=true", "-c", "credential.helper=",
            "-c", "credential.helper=" + helper, "ls-remote", "--", url, "HEAD", timeout=60)
    git = [*as_user, "git", "-C", str(target), "config", "--local"]
    run(*git, "credential.useHttpPath", "true")
    run(*git, "--replace-all", "credential.helper", "")
    run(*git, "--add", "credential.helper", helper)
    (STATE / "checkout.json").write_text(json.dumps({"repo": str(target), "name": repo}))


def git_credential(fields, folder):
    # Called by Git as the developer, including after a VM reboot. A different
    # remote, including a different repo on the same host, never gets a token.
    if fields.get("protocol") != "https" or fields.get("host") != "github.com":
        return
    grant = json.loads((folder / "git.json").read_text())
    path = grant["repo"] + ".git"
    if fields.get("path") != path:
        return
    dest = urlsplit(grant["endpoint"])
    if dest.scheme != "https" or dest.path != "/auth/devbox-git":
        raise ValueError("Invalid credential endpoint")
    handle = grant["handle"]
    stamp = str(time.time_ns())
    message = "\n".join([handle.rsplit(".", 1)[0], stamp, "https://github.com/" + path])
    signature = run("openssl", "dgst", "-sha256", "-sign", str(folder / "git.pem"),
                    "-hex", stdin=message).stdout.split()[-1]
    connection = http.client.HTTPSConnection(dest.hostname, dest.port, timeout=40)
    try:
        proof = f"KMC {handle}.{stamp}.{signature}"
        connection.request("POST", dest.path, body=b"", headers={"Authorization": proof})
        response = connection.getresponse()
        if response.status != 200:
            raise ValueError("Grant unavailable")
        token = json.loads(response.read(8192))["token"]
        if not token or "\n" in token or "\r" in token:
            raise ValueError("Invalid token")
        print("username=x-access-token\npassword=" + token)
    finally:
        connection.close()


def status(config):
    user = config["user"]
    as_user = ["sudo", "-H", "-u", user, "--"]
    version = run(*as_user, "bash", "-lc", "codex --version", check=False).stdout.strip() if Path(CODEX).is_file() else ""
    signed_in = bool(version) and run(*as_user, CODEX, "login", "status", check=False).returncode == 0
    codex_output = login_output("codex-login")
    code = re.search(r"\b[A-Z0-9]{4}-[A-Z0-9]{4}\b", codex_output)
    public = Path("/etc/ssh/ssh_host_ed25519_key.pub").read_text().split()
    keys = Path(pwd.getpwnam(user).pw_dir) / ".ssh/authorized_keys"
    # Only read the developer's file as the developer.
    lines = run(*as_user, "head", "-c", "65536", str(keys), check=False).stdout
    fingerprints = []
    for line in lines.splitlines():
        parts = line.split()
        if len(parts) >= 2 and parts[1] != config["managementKey"] and parts[0].startswith(("ssh-", "ecdsa-", "sk-")):
            fingerprints.append(parts[1])
    result = dict(version=version, signedIn=signed_in, hostKey=public[1], keys=fingerprints,
                  installing=installing(), loginPending=active("codex-login"))
    if code and not signed_in:
        result["code"] = code.group()
    if (STATE / "checkout.json").exists():
        checkout_info = json.loads((STATE / "checkout.json").read_text())
        config["repo"] = checkout_info["repo"]
        result["github"] = checkout_info["name"]
    if config.get("repo"):
        root = run(*as_user, "git", "-C", config["repo"], "rev-parse", "--show-toplevel", check=False)
        if root.stdout.strip() == config["repo"]:
            result["workspace"] = config["repo"]
    if config["personal"]:
        node = tail_status()
        result["network"] = node.get("BackendState", "Installing")
        if result["network"] == "Running":
            result["dns"] = (node.get("Self") or {}).get("DNSName", "").rstrip(".")
            result["ips"] = node.get("TailscaleIPs", [])
        output = login_output("tailscale-login")
        url = re.search(r"https://login\.tailscale\.com/a/[a-zA-Z0-9_-]+", output)
        if url and result["network"] == "NeedsLogin":
            result["loginUrl"] = url.group()
        result["tailPending"] = active("tailscale-login")
    return result


def main(action):
    os.umask(0o077)
    RUN.mkdir(mode=0o700, exist_ok=True)
    config = json.loads((STATE / "setup.json").read_text())
    if action == "firewall":
        return firewall()
    if action == "install":
        # Package manager and systemd drop-ins need readable system files.
        os.umask(0o022)
        install_base(config)
        install_codex()
        if config["personal"]:
            install_tailscale()
        return
    if action == "retry":
        if not installing():
            start("devbox-install", ["/usr/local/sbin/kmc-setup", "install"])
    elif action == "sign-in":
        if not status(config)["signedIn"]:
            start("codex-login", [CODEX, "login", "--device-auth"], config["user"])
    elif action == "connect" and config["personal"]:
        if tail_status().get("BackendState") in ("NeedsLogin", "Stopped"):
            firewall()
            start("tailscale-login", ["tailscale", "up", "--accept-routes=false", "--accept-dns=false",
                                     "--ssh=false", "--hostname=" + config["hostname"], "--timeout=10m"])
    elif action == "disconnect" and config["personal"]:
        run("systemctl", "stop", "kmc-tailscale-login", check=False)
        run("tailscale", "logout")
    elif action == "prepare-git":
        print(json.dumps({"gitPublicKey": prepare_git(config)}))
        return
    elif action == "checkout":
        checkout(config, json.load(sys.stdin))
    elif action == "pair":
        key = sys.stdin.readline(16384).strip()
        if not re.fullmatch(r"[\w@.-]+ [A-Za-z0-9+/]+=*", key):
            raise ValueError("Invalid public key")
        user = config["user"]
        # Never open user-controlled paths as root.
        run("sudo", "-H", "-u", user, "--", "sh", "-ec",
            'umask 077; mkdir -p ~/.ssh; read -r key; '
            'grep -Fxq "$key" ~/.ssh/authorized_keys || printf "\\n%s\\n" "$key" >> ~/.ssh/authorized_keys',
            stdin=key + "\n")
    elif action != "status":
        raise ValueError("Unknown operation")
    print(json.dumps(status(config)))


if __name__ == "__main__":
    operation = sys.argv[1]
    if operation in ("get", "store", "erase"):
        if operation == "get":
            try:
                fields = dict(line.split("=", 1) for line in sys.stdin.read(8192).splitlines() if "=" in line)
                git_credential(fields, Path.home() / ".config/kmc")
            except Exception:
                print("Git access unavailable. Check the Dev Box Overview tab in KMC.", file=sys.stderr)
                print("quit=true")
    else:
        main(operation)
