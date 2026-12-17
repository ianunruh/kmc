"""Exercise first boot and retry without modifying the host or contacting apt."""
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import devbox


with tempfile.TemporaryDirectory() as folder, patch.object(devbox, "run") as run:
    devbox.STATE = Path(folder)
    devbox.TAILSCALE_RULES = devbox.STATE / "systemd" / "kmc.conf"
    with patch.object(devbox, "active", return_value=False):
        run.return_value.stdout = "status: running\n"
        assert devbox.installing()
        run.return_value.stdout = "status: error\n"
        assert not devbox.installing()

    config = {"packages": ["qemu-guest-agent", "curl", "nftables", "docker.io"], "user": "ubuntu"}
    run.side_effect = [None, subprocess.CalledProcessError(100, "apt-get")]
    try:
        devbox.install_base(config)
        raise AssertionError("ignored failed install")
    except subprocess.CalledProcessError:
        assert not (devbox.STATE / "packages-ready").exists()

    run.reset_mock(side_effect=True)
    devbox.install_base(config)
    apt = run.call_args_list[1].args
    assert apt[0] == "apt-get" and "--no-upgrade" in apt and "--no-remove" in apt
    assert list(apt[apt.index("install") + 1:]) == config["packages"]
    run.assert_any_call("usermod", "-aG", "docker", "ubuntu")
    run.assert_any_call("systemctl", "enable", "--now", "qemu-guest-agent")
    run.reset_mock()
    devbox.install_base(config)
    run.assert_not_called()

    # The Ubuntu node image already has nftables and its matching library held.
    with patch("shutil.which", side_effect=lambda tool: tool == "nft"), patch("os.chmod"):
        run.return_value.stdout = "noble\n"
        devbox.install_tailscale()
    installs = [call.args for call in run.call_args_list
                if call.args[0] == "apt-get" and "install" in call.args]
    assert len(installs) == 1 and "--no-upgrade" in installs[0]
    assert installs[0][installs[0].index("install") + 1:] == ("tailscale",)
