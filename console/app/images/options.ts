import type { ImageInfo } from "~/lib/types";

export function isKubernetesImage(name: string): boolean {
  return /(^|[-_.])(kube|kubeadm|kubernetes|k8s)([-_.]|$)/i.test(name);
}

function imageTimestamp({ name, createdAt }: ImageInfo): number {
  // Reimporting an old build gives it a new PVC, but doesn't make it newer.
  const match = /-(\d{4})(\d{2})(\d{2})$/.exec(name);
  if (match) {
    const day = `${match[1]}-${match[2]}-${match[3]}`;
    const date = new Date(day);
    if (date.toJSON()?.startsWith(day)) return date.getTime();
  }
  return Date.parse(createdAt ?? "") || 0;
}

function launchOrder(image: ImageInfo) {
  const { name } = image;
  if (!/(^|[-_.])ubuntu([-_.]|\d|$)/i.test(name)) {
    return { image, group: 3, time: 0 };
  }
  const group = isKubernetesImage(name) ? 2 : /^ubuntu-server\b/i.test(name) ? 0 : 1;
  return { image, group, time: imageTimestamp(image) };
}

/** Launch VM prefers stock Ubuntu Server, other Ubuntu, then Ubuntu node images. */
export function sortVmImages(images: readonly ImageInfo[]): ImageInfo[] {
  return images
    .map(launchOrder)
    .sort(
      (a, b) =>
        a.group - b.group || b.time - a.time || a.image.name.localeCompare(b.image.name),
    )
    .map(({ image }) => image);
}

export function selectVmImage(images: readonly ImageInfo[], value: string) {
  if (!value) return images[0];
  return images.find(
    (img) => img.name === value || `${img.namespace}/${img.name}` === value,
  );
}
