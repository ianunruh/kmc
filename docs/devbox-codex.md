# Connect a Dev Box to Codex

**Implementation and rollout plan · December 2026**

Set up a personal Dev Box from the KMC web console. The developer chooses a GitHub repository, approves the VM in their own Tailscale account and signs in to Codex on the box. The desktop app then opens the remote project over SSH. No terminal commands, local KMC software or custom image build are required.

This is the personal Dev Box flow in the [agent workspace proposal](agent-workspaces.md). It works independently of disposable workspaces and MCP.

## Current console setup

The console opens to **Virtual Machines** (`/` or `/vms`). Go to **Dev Boxes** (`/dev-boxes`) and select **Create Dev Box**.

1. In **Basics**, review the name, cluster, and namespace. Keep **Codex** selected. Use the default **KCloud Tailscale** network or select **My Tailscale** to join your own tailnet.
2. In **Resources**, choose the instance type, disk size, and storage class.
3. In **SSH access**, choose a public key from your GitHub account, use a saved key, select a `.pub` file, or pair later.
4. Open **Customize** if you want to change the template or clone a public Git repository on first boot. Review the launch summary and select **Create Dev Box**.

After creation, open **Overview** to resume setup or connect a GitHub App repository.

The automated flow covers newly created Codex boxes. Existing Dev Boxes with an SSH address have desktop setup links. Installing the guest tools on an existing disk, automatic Tailscale logout on deletion and sanitizing cloned disks are still pending. Disconnect Tailscale before deletion or remove the device in the Tailscale admin console. Treat snapshots and retained disks as credentials. Keep these boxes in trusted namespaces where other users cannot mount or replace their disks, modify the VM or access the console through Kubernetes directly.

### Operator configuration

- Configure edge SSO (or local GitHub OAuth), a strong `KMC_SESSION_SECRET` and the HTTPS `KMC_PUBLIC_URL`. Older sessions need a fresh login to pick up the numeric GitHub ID. The console needs KubeVirt port-forward access and the settings cluster's existing `kmc-settings` Secret permissions in `kmc-system`. Restrict that namespace to trusted operators.
- Use a stock Ubuntu cloud image with cloud-init, Python 3, systemd, OpenSSH and passwordless sudo for the configured guest user. Set `KMC_DEVBOX_IMAGE` explicitly or use a ready image with `ubuntu` in the name. Allow guest HTTPS egress for Ubuntu packages, GitHub, OpenAI, KMC and, for personal boxes, Tailscale. KCloud needs `devbox.metallb.addressPool` configured for private SSH.
- For the optional repository picker, create a separate GitHub App with **Metadata** read and **Contents** read. Choose Contents write only to offer pushes. Register `https://<console-host>/dev-boxes/github` as the authorization callback. Supply `KMC_DEVBOX_GITHUB_CLIENT_ID`, `KMC_DEVBOX_GITHUB_CLIENT_SECRET`, `KMC_DEVBOX_GITHUB_SLUG` and `KMC_DEVBOX_GITHUB_PRIVATE_KEY` (PEM) via **kcloud-ops**. Keep the private key on the console. The guest must reach `POST /auth/devbox-git` over trusted HTTPS without an interactive proxy challenge. Preserve the Authorization header and exclude credentials from request logging.
- The GitHub App consent state and user token live in an encrypted HttpOnly cookie. The key depends on the verified console credential and numeric GitHub ID. Signing out or receiving a different ID token requires new consent before picking a repository. This does not revoke an existing guest grant.
- The console stores one active grant per VM in the settings cluster. Git uses the [guest helper](../console/scripts/devbox.py) when HTTPS credentials are requested. It signs a timestamp and the exact repository URL. The [console](../console/app/devboxes/git-broker.server.ts) checks the signature, replay state, VM UID and owner. For the VM read, edge mode intersects the grant’s saved teams with the current KMC allowlist. Team membership is a snapshot. Revoke the grant when offboarding a user. It checks [current GitHub repository permissions](https://docs.github.com/en/rest/collaborators/collaborators#get-repository-permissions-for-a-user) before releasing a scoped token. No background timer or browser session is needed for Git. KMC and GitHub need to be reachable for authenticated operations.
- **Disconnect repository** stops new credentials even while the VM is off. Tokens already issued can remain valid for up to one hour. Disconnect to change repositories or permissions. A console-initiated restore disconnects the grant before submitting the restore. Removing a user from a KMC team alone does not refresh their saved group list. Revoke their grants or remove their repository permissions when offboarding.

## Target experience and remaining checks

Start from **Create Dev Box → Set up for Codex** or **Overview → Connect to Codex** on an existing box. Use one resumable setup page.

| Step | Action | Success |
| --- | --- | --- |
| Repository | **Advanced setup → Connect GitHub**, select an installation, repository and access level. Allow an existing checkout or empty folder. | KMC verifies the selection. After boot the guest verifies the checkout and returns its actual path. |
| Network | Choose **My Tailscale** or **KCloud**. For a personal network, select **Connect Tailscale** and approve the named VM on Tailscale's site. | Show the assigned DNS name and IP, or a distinct **Waiting for device approval** state. |
| Codex | Select **Sign in on this box** and complete the guest's sign-in in the browser. | The guest confirms sign-in for the same Linux user that SSH will use. |
| This computer | Select a saved SSH public key or choose a public key file. Select **Set up on this computer** for guided pairing if needed. | The developer has a matching local key and a named SSH host. |
| Desktop | Select **Add to Codex**, enable the host and save the remote folder shown by KMC, for example `/home/ubuntu/src/kmc`. | The developer opens the saved project in Codex. Future chats need no console visit. |

Start provisioning while the user connects accounts. Let them close the page, resume, retry a failed step or reconnect an expired account without recreating the VM. Keep **Guest ready**, **Network connected** and **Opened from this computer** distinct. KMC cannot infer a successful desktop connection from VM status or a deep-link click.

## Bootstrap on the existing Ubuntu base

Keep the current [Dev Box image selection](../console/app/devboxes/devboxes.server.ts). Use [cloud-init](../console/app/vms/cloud-init.ts) to install Git, a pinned Codex CLI and, for My Tailscale, the [Linux Tailscale client](https://tailscale.com/docs/install/linux). Skip a dedicated golden image and image pipeline. This trades some first-boot time and dependence on package availability for a simpler release.

- Start a retryable setup job on first boot. Verify downloads, install only missing components and check the configured login user's shell, CLI version, DNS and HTTPS access. Report individual failures and make **Retry installation** safe after a partial download or reboot. Never block cloud-init on a human sign-in.
- For an existing box, inspect installed versions and existing logins first. Offer the same setup job through **Install missing tools**. Preserve any checkout, local edits, keys and network settings. Never replay cloud-init on an existing disk.
- Reuse the [KubeVirt port-forward transport](../console/app/vms/ssh-console-ws.server.ts) so the web console can reach the VM before the laptop can. Expose fixed setup operations and sanitized results. Keep the browser independent of shell prompts and arbitrary command execution.

**Protect the setup session.** Standard VMs [use a shared console key](../console/app/vms/console-ssh-key.server.ts). Anyone who can get a shell as the developer can use their credentials. For personal boxes, use per-box management credentials and restrict setup, terminal, disk and restore access to authorized principals. Bind each operation to the authenticated user and immutable VM UID. A claimable owner annotation is insufficient. Keep credentials, sign-in links and device codes out of cloud-init, VM metadata, persistent status, analytics and logs.

## Authenticate Tailscale directly on the VM

For **My Tailscale**, run `tailscaled` on the guest. The laptop connects directly to the guest's existing OpenSSH server over Tailscale. New personal-only boxes skip the [MetalLB SSH service](../console/app/devboxes/access.server.ts). **KCloud** keeps the private VIP path. Adding Tailscale to an existing box preserves its current access unless the owner explicitly removes it.

1. Install the client without enrolling it. On a fresh setup, choose a unique hostname, advertise no routes or exit node, and leave route acceptance and DNS overrides off. Keep ordinary OpenSSH key authentication. Enabling [Tailscale SSH](https://tailscale.com/docs/features/tailscale-ssh) would change who handles port 22 and introduce another authorization policy.
2. On **Connect Tailscale**, have a guest-side operation watch the local daemon and [start interactive login](https://pkg.go.dev/tailscale.com/client/local#Client.StartLoginInteractive). Return the resulting `BrowseToURL` only to the owner's active setup session. Validate the HTTPS destination before offering **Continue to Tailscale**. The user selects their tailnet and approves the VM. No reusable auth key or KCloud access to their Tailscale account is needed.
3. Poll [status without peer details](https://pkg.go.dev/tailscale.com/client/local#Client.StatusWithoutPeers). Show the actual assigned address, pending approval, expired login or failure. Offer **Retry**, **Reauthenticate** and **Disconnect**. Never silently switch an already connected VM to another account.
4. Preserve device state on reboot. Log out on disconnect or before deletion when possible. If the VM is unreachable, link to device removal in Tailscale. For a clone or restored copy, clear the copied identity before starting `tailscaled` and prompt for fresh enrollment.

**Explain what joining means.** The VM becomes a device on the user's network. [Default tailnet policies](https://tailscale.com/docs/concepts/device-visibility) can permit traffic in both directions. Explain this before approval and recommend restrictive grants. On a fresh box, restrict incoming tailnet traffic to SSH by default, including forwarded container ports. Verify those rules before connecting. [Docker publishing can bypass ordinary host firewall rules](https://docs.docker.com/engine/network/packet-filtering-firewalls/#docker-and-ufw), and the [browser IDE template](../console/app/vms/cloud-init.ts) listens on all interfaces without in-guest authentication. Block enrollment if the IDE would be reachable outside its authenticated gateway.

## Connect GitHub once, grant access per repository

Use the [verified console identity](../README.md#edge-sso) for identity and teams. Use a separate **GitHub App** for the repository picker and Git over HTTPS. The SSH key used to log into a Dev Box stays independent of GitHub.

1. **Authorize.** Support installation on selected repositories and an organization approval request. Match the GitHub App user to the signed-in user's numeric GitHub ID. Show only [repositories the user can access through the installation](https://docs.github.com/en/rest/apps/installations#list-repositories-accessible-to-the-user-access-token). Record user, installation, repository, VM UID and access level in a protected grant.
2. **Clone.** Pair a guest-generated public key with the grant over the authenticated setup channel. Configure the [Git credential helper](https://git-scm.com/docs/gitcredentials) with `credential.useHttpPath=true`. Require proof of possession and check the exact HTTPS host, repository path, grant and current user rights on each request. Supply a [one-hour installation token](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app) scoped to the selected repository in memory. Keep the GitHub App signing key and refresh credentials server-side. Clone as the developer using a clean URL and argument arrays.
3. **Control writes.** Default to read-only. Explain that local commits still work. Offer **Allow push as the GitHub App** only if the user and installation both have write permission. [Installation credentials act as the app](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation). Code running as the developer can use the active grant.
4. **Disconnect.** Stop issuing credentials on access loss, removal, uninstall or VM deletion. Revoke outstanding tokens where possible and account for remaining validity until expiry. Invalidate guest pairing on restore. Preserve existing work and explain that removing a grant does not erase downloaded files.

## Sign in and open desktop Codex

**Sign in on this box** starts the [official headless sign-in](https://learn.chatgpt.com/docs/environments/dev-box) as the developer in their private guest session. Give the user a browser action to open the verification page and copy the one-time code from that session. Keep the resulting credentials on the VM. Skip sign-in when already authenticated. If device codes are disabled, show the workspace restriction and an administrator action. Never ask for a copied laptop authentication cache or use the user's login to run a hosted KMC agent.

**Set up on this computer** bridges the one local requirement. [Desktop Codex discovers concrete aliases](https://learn.chatgpt.com/docs/remote-connections#connect-to-an-ssh-host) in `~/.ssh/config`. A web page cannot silently install one, and [browser file pickers](https://developer.mozilla.org/en-US/docs/Web/API/Window/showSaveFilePicker) may restrict sensitive paths.

- Generate a unique alias tied to the VM UID. Show the address, login user, selected key fingerprint and server key obtained through the trusted control-plane connection. Keep the alias stable across reboots. Stop on host-key mismatches.
- Offer **Copy setup prompt** and a [prefilled local Codex chat](https://learn.chatgpt.com/docs/reference/commands#chats) to help install the alias with the user's approval. Use fixed instructions with validated public connection data for the selected box. Include the target alias, SSH address, login user, network, workspace and available public fingerprints. Keep sign-in codes, login URLs, credentials and raw guest output out of the link. The local app can match an existing key or help generate a new one, preview changes and preserve unrelated entries. Only the public key returns to KMC through the web form. This is a guided desktop step, subject to local permissions.
- Support **Pair later** when creating a box without a laptop key. The [creation form](../console/app/routes/dev-boxes.create.tsx) accepts an optional public key for Codex boxes. Allow deferred pairing only with protected per-box setup access. After the user confirms the laptop key fingerprint, install the public key in the running guest, then enable external SSH and offer a connection test from desktop Codex.
- Offer **Copy SSH config** for users who prefer a graphical editor. On a laptop without an existing config, also offer **Download config** and show where to save it. Never overwrite an existing file or request the laptop's private key or entire SSH config.

**Add to Codex** opens `codex://settings/connections/ssh/add?name=kmc-amber-otter-3-a12f09` with the encoded alias. The [documented link](https://learn.chatgpt.com/docs/reference/commands#settings) requires an existing alias and leaves automatic connection off. Show **Enable host** and **Copy project path**, plus **Settings → Connections → SSH** if links are blocked. The [desktop app starts the remote server](https://learn.chatgpt.com/docs/remote-connections#connect-to-an-ssh-host) over SSH. No additional public listener is needed.

## Delivery checks

| Scenario | Acceptance test |
| --- | --- |
| First boot | Use the current Ubuntu base. Interrupt a package download, retry from the web page and verify the login shell without asking the user to run a command. |
| Personal Tailscale | With KCloud disconnected, approve the VM, test SSH from the laptop, confirm the IDE and published Docker ports stay private, and test expiry and logout. |
| Private repository | Verify a fresh clone, fetch after token expiry, denied access to another repository, an unapproved push and revocation. Preserve edits on retry. |
| Fresh laptop | Start with no SSH alias or key. Complete pairing through the web and desktop UIs, sign in, open the correct folder and reconnect after reboot. Test a conflicting alias and a changed host key. |
| Existing box | Keep its current network and checkout. Confirm another user cannot start setup, retrieve a pending login link or open the developer's session. |

Deploy any new services and configuration through **kcloud-ops**.
