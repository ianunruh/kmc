"""One offline edit to a KMC Ubuntu system disk. Never run guest executables."""
from hashlib import sha256
import os
from pathlib import Path
import re
import stat
import sys


def require(valid):
    if not valid:
        raise ValueError("Unsupported guest layout or recovery input")


def regular(g, path):
    info = g.lstatns(path)
    require(stat.S_ISREG(info["st_mode"]) and info["st_nlink"] == 1
            and 0 <= info["st_size"] <= 1024 * 1024)
    return g.read_file(path)


def replace(g, path, content, owner=None):
    # Rename on the same filesystem, after metadata and data are durable.
    tmp = g.mktemp(path + ".kmc-XXXXXX")
    try:
        g.write(tmp, content)
        if owner:
            g.chown(*owner, tmp)
            g.chmod(0o600, tmp)
        else:
            g.copy_attributes(path, tmp, all=True)
        g.sync()
        g.mv(tmp, path)
    except Exception:
        g.rm_f(tmp)
        raise


def account(content, user, count):
    rows = [line.split(b":") for line in content.splitlines()
            if line.startswith(user.encode("ascii") + b":")]
    require(len(rows) == 1 and len(rows[0]) == count)
    return rows[0]


def reset_password(g, hashed):
    require(re.fullmatch(rb"\$6\$[./0-9A-Za-z]{1,16}\$[./0-9A-Za-z]{86}", hashed))
    require(account(regular(g, "/etc/passwd"), "root", 7)[2] == b"0")
    path = "/etc/shadow"
    content = regular(g, path)
    fields = account(content, "root", 9)
    old = b":".join(fields)
    # sp_lstchg = 0 requires a new password at the first PAM login.
    fields[1:3] = [hashed, b"0"]
    updated = b"\n".join(b":".join(fields) if row == old else row
                         for row in content.split(b"\n"))
    require(updated != content)
    replace(g, path, updated)


def add_key(g, user, key):
    require(re.fullmatch(r"[a-z_][a-z0-9_-]{0,31}", user) and user != "root")
    require(re.fullmatch(rb"(?:ssh-|ecdsa-|sk-)[\w@.-]+ [A-Za-z0-9+/]+={0,2}", key))
    fields = account(regular(g, "/etc/passwd"), user, 7)
    uid, gid = int(fields[2]), int(fields[3])
    home = "/home/" + user
    require(uid > 0 and gid >= 0 and fields[5] == home.encode("ascii"))
    for directory in ["/home", home]:
        require(g.is_dir(directory, followsymlinks=False))
    ssh = home + "/.ssh"
    if not g.exists(ssh):
        g.mkdir_mode(ssh, 0o700)
    require(g.is_dir(ssh, followsymlinks=False))
    path = ssh + "/authorized_keys"
    require(not g.is_symlink(path))
    old = regular(g, path) if g.exists(path) else b""
    # Never turn a key with options (e.g. a forced command) into a second,
    # unrestricted login. Preserve all other entries and comments verbatim.
    present = False
    for line in old.splitlines():
        if line.lstrip().startswith(b"#"):
            continue
        parts = line.split()
        if parts[:2] == key.split():
            present = True
        elif key.split()[1] in parts:
            raise ValueError("Existing key has restrictions")
    g.chown(uid, gid, ssh)
    g.chmod(0o700, ssh)
    if present:
        g.chown(uid, gid, path)
        g.chmod(0o600, path)
        return
    separator = b"\n" if old and not old.endswith(b"\n") else b""
    replace(g, path, old + separator + key + b"\n", (uid, gid))


def recover(disk, action, user, credential):
    import guestfs
    g = guestfs.GuestFS(python_return_dict=True)
    try:
        g.set_network(False)
        g.set_memsize(512)
        g.add_drive_opts(disk, format="raw", readonly=False)
        g.launch()
        roots = g.inspect_os()
        require(len(roots) == 1)
        root = roots[0]
        require(g.inspect_get_distro(root) == "ubuntu")
        # Only support a single system filesystem, including the login home.
        for path in g.inspect_get_mountpoints(root):
            require(path == "/" or path == "/boot" or path.startswith("/boot/"))
        g.mount_options("nosuid,nodev,noexec", root, "/")
        require(g.is_dir("/etc", followsymlinks=False))
        if action == "reset-root":
            reset_password(g, credential)
        elif action == "add-key":
            add_key(g, user, credential)
        else:
            raise ValueError("Unknown recovery operation")
        g.umount_all()
        g.shutdown()
    finally:
        g.close()


if __name__ == "__main__":
    try:
        disk = "/dev/kmc-root" if os.path.exists("/dev/kmc-root") else "/disk/disk.img"
        mode = os.lstat(disk).st_mode
        require(stat.S_ISBLK(mode) if disk.startswith("/dev/") else stat.S_ISREG(mode))
        credential = Path("/input/credential").read_bytes()
        require(sha256(credential).hexdigest() == sys.argv[3])
        recover(disk, sys.argv[1], sys.argv[2], credential)
    except Exception:
        # Never print guest-controlled data, exception arguments or credentials.
        sys.exit("Recovery failed. Check the Ubuntu disk layout and login account.")
