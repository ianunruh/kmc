import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import type { V1Job } from "@kubernetes/client-node";
import { FENCE, type Recovery } from "./recovery";

// Send only a salted crypt(3) hash to the cluster. The temporary password never
// appears in process arguments, Kubernetes API objects, or subsequent reads.
export async function generateRootPassword() {
  const password = randomBytes(24).toString("base64url");
  const credential = await new Promise<string>((resolve, reject) => {
    const fail = () => reject(new Error("Could not generate the temporary password."));
    const child = execFile(
      "openssl",
      ["passwd", "-6", "-stdin"],
      { timeout: 5000 },
      (error, stdout) => {
        const hash = stdout.trim();
        if (error || !/^\$6\$[./\w]{1,16}\$[./\w]{86}$/.test(hash)) return fail();
        resolve(hash);
      },
    );
    child.stdin?.on("error", fail).end(password + "\n");
  });
  return { password, credential };
}

export function jobName(r: Recovery) {
  return "kmc-recover-" + r.pvcUid;
}

export function recoveryJob(
  name: string,
  r: Recovery,
  block: boolean,
  user: string,
  credential: string,
): V1Job {
  const labels = { "app.kubernetes.io/managed-by": "kmc", [FENCE]: r.id };
  return {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: {
      name: jobName(r),
      labels,
      ownerReferences: [
        { apiVersion: "kubevirt.io/v1", kind: "VirtualMachine", name, uid: r.uid },
      ],
    },
    spec: {
      backoffLimit: 0,
      podReplacementPolicy: "Failed",
      activeDeadlineSeconds: 480,
      ttlSecondsAfterFinished: 600,
      template: {
        metadata: {
          labels,
          annotations: {
            "sidecar.istio.io/inject": "false",
            "linkerd.io/inject": "disabled",
          },
        },
        spec: {
          restartPolicy: "Never",
          automountServiceAccountToken: false,
          enableServiceLinks: false,
          securityContext: {
            seccompProfile: { type: "RuntimeDefault" },
            // Filesystem disk.img belongs to KubeVirt's qemu user.
            ...(block ? {} : { runAsUser: 107, runAsGroup: 107, runAsNonRoot: true }),
          },
          containers: [
            {
              name: "recovery",
              image:
                process.env.KMC_RECOVERY_IMAGE?.trim() ||
                "ghcr.io/ianunruh/kmc-recovery:latest",
              // Let the image pull before committing to a disk edit. KMC creates
              // the Secret only after the VM transitions from preparing to editing.
              command: [
                "/bin/sh",
                "-ec",
                'until [ -s /input/credential ]; do sleep 1; done; exec /usr/bin/python3 -B /opt/recover.py "$@"',
                "kmc-recovery",
              ],
              // Pin the exact hash or public key. A different Secret created
              // under the same name must never supply the credential.
              args: [
                r.action,
                user,
                createHash("sha256").update(credential).digest("hex"),
              ],
              securityContext: {
                allowPrivilegeEscalation: false,
                capabilities: { drop: ["ALL"] },
                readOnlyRootFilesystem: true,
              },
              resources: {
                requests: { cpu: "250m", memory: "768Mi" },
                limits: { cpu: "2", memory: "1536Mi" },
              },
              volumeDevices: block
                ? [{ name: "root", devicePath: "/dev/kmc-root" }]
                : undefined,
              volumeMounts: [
                { name: "input", mountPath: "/input", readOnly: true },
                { name: "tmp", mountPath: "/tmp" },
                { name: "tmp", mountPath: "/var/tmp" },
                ...(block ? [] : [{ name: "root", mountPath: "/disk" }]),
              ],
            },
          ],
          volumes: [
            { name: "root", persistentVolumeClaim: { claimName: r.claim } },
            {
              name: "input",
              secret: {
                secretName: "kmc-input-" + r.id,
                optional: true,
                defaultMode: block ? 0o400 : 0o444,
              },
            },
            { name: "tmp", emptyDir: {} },
          ],
        },
      },
    },
  };
}
