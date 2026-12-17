"""Exercise the installed helper with real Git and OpenSSL and no network."""
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import devbox


class Broker:
    status = 200

    def __init__(self, host, port, timeout):
        assert (host, port) == ("kmc.example.test", None)

    def request(self, method, path, body, headers):
        assert (method, path, body) == ("POST", "/auth/devbox-git", b"")
        (Path.home() / "request").write_text(headers["Authorization"])

    def getresponse(self):
        return self

    def read(self, size):
        return b'{"token":"test-credential"}'

    def close(self):
        pass


if len(sys.argv) > 1:
    with patch("http.client.HTTPSConnection", Broker):
        runpy.run_path(str(ROOT / "scripts/devbox.py"), run_name="__main__")
    sys.exit(0)


config = json.load(sys.stdin)
with tempfile.TemporaryDirectory() as folder:
    home = Path(folder)
    os.environ.update(HOME=folder, GIT_CONFIG_NOSYSTEM="1", GIT_TERMINAL_PROMPT="0",
                      GIT_CONFIG_GLOBAL=os.devnull, GIT_ASKPASS="/usr/bin/false")
    with patch.object(devbox, "git_user", return_value=([], home)):
        public_key = devbox.prepare_git({})
        assert devbox.prepare_git({}) == public_key
        (home / ".config/kmc/git.json").write_text(json.dumps(config))
        with patch.object(devbox, "run") as command:
            devbox.firewall()
            rules = command.call_args.kwargs["stdin"]
            assert 'iifname "tailscale0" drop' in rules and "tcp dport 22 accept" in rules
        # Existing directories without a matching remote must survive checkout.
        target = home / "src/private"
        target.mkdir(parents=True)
        (target / "work").write_text("local changes")
        try:
            devbox.checkout({}, config)
            raise AssertionError("overwrote an unrelated folder")
        except subprocess.CalledProcessError:
            assert (target / "work").read_text() == "local changes"

    helper = home / "git-helper"
    helper.write_text('#!/bin/sh\nexec python3 -B "' + str(Path(__file__).resolve()) + '" "$@"\n')
    helper.chmod(0o700)
    cmd = [shutil.which("git"), "-c", "credential.useHttpPath=true", "-c",
           "credential.helper=", "-c", "credential.helper=" + str(helper), "credential", "fill"]
    for url in ("https://github.com/org/other.git", "http://github.com/org/private.git",
                "https://github.com.example.test/org/private.git"):
        result = subprocess.run(cmd, cwd=home, input=f"url={url}\n\n", capture_output=True, text=True)
        assert result.returncode and not (home / "request").exists()
    result = subprocess.run(cmd, cwd=home, input="url=https://github.com/org/private.git\n\n",
                            capture_output=True, text=True, check=True)
    assert "username=x-access-token\npassword=test-credential" in result.stdout
    assert "test-credential" not in result.stderr
    print(json.dumps({"publicKey": public_key, "header": (home / "request").read_text()}))
