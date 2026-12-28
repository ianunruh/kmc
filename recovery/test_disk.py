"""Exercise the actual appliance on a disposable raw ext4 image, without a cluster."""
import guestfs
import tempfile
from recover import recover, add_key, reset_password

key = b"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIM9jSXXh520fm30huoOaeYsewl+/U/gTM7hPPtU0x2Y5"
hashed = b"$6$abcdefghijklmnop$" + b"q" * 86
shadow = b"root:!:20200:0:99999:7:::\nubuntu:!:20200:0:99999:7:::\n"


def open_disk(path):
    g = guestfs.GuestFS(python_return_dict=True)
    g.set_network(False)
    g.set_memsize(512)
    g.add_drive_opts(path, format="raw")
    g.launch()
    return g


with tempfile.TemporaryDirectory() as temp:
    path = temp + "/scratch.raw"
    with open(path, "wb") as stream:
        stream.truncate(256 * 1024 * 1024)
    g = open_disk(path)
    g.mkfs("ext4", "/dev/sda")
    g.mount("/dev/sda", "/")
    for directory in ["/bin", "/etc", "/usr/bin", "/home/ubuntu", "/boot", "/var", "/lib"]:
        g.mkdir_p(directory)
    g.write("/etc/os-release", b'ID=ubuntu\nNAME="Ubuntu"\nVERSION_ID="24.04"\n')
    g.write("/etc/fstab", b"/dev/sda / ext4 defaults 0 1\n")
    g.write("/etc/passwd", b"root:x:0:0::/root:/bin/bash\nubuntu:x:1000:1000::/home/ubuntu:/bin/bash\n")
    g.write("/etc/shadow", shadow)
    g.chown(0, 42, "/etc/shadow")
    g.chmod(0o640, "/etc/shadow")
    g.umount_all()
    g.shutdown()
    g.close()
    recover(path, "reset-root", "ubuntu", hashed)
    recover(path, "add-key", "ubuntu", key)
    g = open_disk(path)
    g.mount("/dev/sda", "/")
    assert g.read_file("/etc/shadow") == shadow.replace(b"root:!:20200", b"root:" + hashed + b":0")
    meta = g.statns("/etc/shadow")
    assert meta["st_gid"] == 42 and meta["st_mode"] & 0o777 == 0o640
    target = "/home/ubuntu/.ssh/authorized_keys"
    assert g.read_file(target) == key + b"\n"
    assert g.statns(target)["st_uid"] == 1000 and g.statns(target)["st_mode"] & 0o777 == 0o600
    old = b"# keep me\nssh-ed25519 OTHER comment"
    g.write(target, old)
    add_key(g, "ubuntu", key)
    add_key(g, "ubuntu", key)
    assert g.read_file(target) == old + b"\n" + key + b"\n"
    restricted = b'command="read only" ' + key + b"\n"
    g.write(target, restricted)
    try:
        add_key(g, "ubuntu", key)
    except ValueError:
        pass
    else:
        raise AssertionError("Added an unrestricted duplicate of a restricted key")
    assert g.read_file(target) == restricted
    g.rm(target)
    g.ln_s("/etc/shadow", target)
    for fn in [lambda: add_key(g, "ubuntu", key), lambda: reset_password(g, b"weak"),
               lambda: add_key(g, "root", key), lambda: add_key(g, "ubuntu", key + b"\nx")]:
        try:
            fn()
        except ValueError:
            continue
        raise AssertionError("Unsafe input accepted")
    g.umount_all()
    g.shutdown()
    g.close()
    print("Offline recovery checks passed")
