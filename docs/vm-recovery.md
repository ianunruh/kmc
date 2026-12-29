# Recover access to an Ubuntu VM

Open **Virtual Machines** and choose **⋮ → Recover access** on the VM's row. On the VM details page, use the **Recovery** tab or **More → Recover access**. Opening the page does not change the VM. Take a snapshot first if you need a rollback point. Recovery works without guest networking, SSH or the QEMU guest agent.

- **Add SSH key** accepts a saved key, a verified GitHub key or one uploaded or pasted OpenSSH public key. KMC appends the key to the configured guest user's `authorized_keys` (normally `ubuntu`). It keeps existing entries and skips an exact match. It refuses to add an unrestricted duplicate of a restricted key. It leaves passwords and SSH server settings alone.
- **Reset root password** enables local root password login. KMC generates a 32-character random password on the server. Keep the page open until the edit finishes, copy the password and open **Serial console**. Sign in as `root` and change the password at the prompt. Dismissing the password or leaving the page loses the only copy in KMC. Generate another if needed. First-login rotation is enforced by the guest. There is no time-based expiry. The existing SSH policy still applies, including any permission for root password login over the network.

KMC shuts down a running VM and requests a restart after a successful edit. A previously stopped VM stays stopped. Power and storage changes must wait for recovery. The disk write can finish even if you close the browser.

## Cancel a pending recovery

Choose **Cancel recovery** while KMC is waiting for the disk or starting the helper. If Kubernetes cannot pull the image, you can cancel and try again when the image is available. Cancellation leaves the VM stopped, even if it was running before recovery. KMC keeps the disk locked until the Job is gone and the disk is idle. Use **Check cancellation** to resume cleanup if the console restarted.

The helper waits for an input file before opening the disk. A versioned update to the VM decides whether cancellation or editing proceeds. KMC supplies the input Secret only after the helper has started and the update to the editing phase succeeds. Once editing begins, KMC disables cancellation to avoid interrupting a write.

## Supported targets

Use a standalone KMC VM that has already completed Ubuntu first boot. Supported states are running with `Always` and stopped with `Halted`. Dev Boxes, appliances, controller-owned VMs and VMs with KubeVirt access credentials are excluded.

The volume named `root` must reference a dedicated KMC DataVolume with a same-name bound PVC and a single-writer access mode. The helper supports raw block devices and raw `disk.img` files owned by UID 107. It checks for a single unencrypted Ubuntu installation with the login home and local account files on the root filesystem. Separate boot partitions are fine. Adding a key requires an existing non-root `KMC_CONSOLE_SSH_USER` with a conventional `/home/<user>` directory.

## Operator setup

The main image workflow publishes `ghcr.io/ianunruh/kmc-recovery` from `recovery/Dockerfile`. Configure the console through **kcloud-ops** with a trusted `KMC_RECOVERY_IMAGE` digest available to the default ServiceAccount in the VM namespace. The helper can write the entire guest disk. The console image includes OpenSSL for generating salted SHA-512 crypt hashes. Local development needs `openssl passwd -6`.

Use HTTPS, set `KMC_PUBLIC_URL` to the console origin and use `KMC_AUTH_MODE=impersonate`. Recovery requires confirmation within the past 15 minutes. With local GitHub OAuth, sign in again. On an edge console, select **Confirm with Dex** on the recovery tab. Dex sends you through GitHub and asks you to approve KMC VM recovery. An existing GitHub session may satisfy GitHub’s part of this flow.

KMC uses a separate `kmc-recovery` public client with an exact `/auth/recovery` callback, S256 PKCE, state, nonce, `prompt=login consent` and `max_age=0`. The five-minute challenge and resulting proof are encrypted and bound to the original verified console token. KMC verifies the recovery token’s signature, audience, code hash, current team, matching Dex session, email and GitHub ID. Its signed `auth_time` must fall within the challenge. Ordinary SSO can reuse an account-wide last login. Neither that timestamp nor a token’s issuance or refresh time unlocks recovery. Missing or stale proof denies the action.

KMC checks a dedicated `recover` verb through a Kubernetes SelfSubjectAccessReview for the named VM. An owner annotation does not authorize recovery. The following rule can be added to an existing trusted operator role. Scope it to the intended VM names.

```yaml
- apiGroups: ["kubevirt.io"]
  resources: ["virtualmachines"]
  resourceNames: ["example"]
  verbs: ["recover"]
```

All Kubernetes calls use the requesting identity. It also needs VM get/list/patch, VMI get, DataVolume and PVC get, Pod list, Job get/create/delete and Secret create in the namespace. Limit these permissions to trusted operators. Job creation by itself can grant access to other workloads in the namespace. Do not grant these privileges broadly to enable the button.

The helper runs libguestfs in software emulation with appliance networking disabled and no guest executables. The Pod has no service account token, drops Linux capabilities and uses a read-only container filesystem. A block PVC requires access to the device as UID 0. A filesystem PVC runs as UID 107. No privileged container or KVM device is required.

## Concurrency and failures

KMC uses a version-checked VM patch to set `Halted` and a unique temporary node selector. It checks the VM and PVC UIDs, other VM references, the VMI and Pod consumers before editing. A Job named for the PVC UID serializes edits. KMC waits for Job termination and disk release before removing the selector. Avoid out-of-band starts, mounts, restores or edits during recovery. [ReadWriteOnce permits multiple Pods on one node](https://kubernetes.io/docs/concepts/storage/persistent-volumes/#access-modes). Use storage and admission controls if other clients can attach disks independently.

Only the salted hash or validated public key goes into an immutable Secret owned by the Job. The helper checks its digest. The Job has an eight-minute deadline, no retries and a ten-minute cleanup TTL after termination. KMC deletes it on completion. Look for `[kmc:recovery]` in console logs for actor, target, operation ID and outcome. The VM annotation `kmc.ianunruh.com/recovery` contains operation state only.

If the console process restarts mid-operation, reopen **Recovery**. After 12 minutes, **Check and finish** repeats the ownership and disk-use checks. A failed or missing Job leaves the VM halted. An active writer or changed disk blocks automatic release. Investigate the Job, PVC and VM events before intervening. A failed operation can have partially completed, so verify access before repeating it.

## Local verification

Run `pnpm test` from `console/` for the authenticated mock Kubernetes workflow. From the repository root, test actual guest filesystem changes on a disposable image with Docker.

```sh
docker build -t kmc-recovery:test recovery
docker run --rm -i --network none --read-only --tmpfs /tmp --tmpfs /var/tmp \
  --cap-drop ALL --security-opt no-new-privileges --user 107:107 \
  --workdir /opt --entrypoint python3 kmc-recovery:test -B - < recovery/test_disk.py
```
