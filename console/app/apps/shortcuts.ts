import {
  IconActivityHeartbeat,
  IconBellRinging,
  IconBrandGitlab,
  IconChartArcs,
  IconChartBar,
  IconChartDots,
  IconChartHistogram,
  IconDatabase,
  IconDeviceTv,
  IconDownload,
  IconGitMerge,
  IconHeartRateMonitor,
  IconKey,
  IconListCheck,
  IconMovie,
  IconNetwork,
  IconPackages,
  IconPlayerPlay,
  IconRocket,
  IconServer,
  IconShieldCheck,
  IconSubtitles,
  IconTopologyStar3,
  IconWorld,
} from "@tabler/icons-react";
import type { CatalogApp } from "./catalog.server";

export type AppShortcut = Pick<CatalogApp, "url" | "name" | "icon" | "region" | "access">;

export const appIcons: Record<string, typeof IconWorld> = {
  "activity-heartbeat": IconActivityHeartbeat,
  "bell-ringing": IconBellRinging,
  "brand-gitlab": IconBrandGitlab,
  "chart-arcs": IconChartArcs,
  "chart-bar": IconChartBar,
  "chart-dots": IconChartDots,
  "chart-histogram": IconChartHistogram,
  database: IconDatabase,
  "device-tv": IconDeviceTv,
  download: IconDownload,
  "git-merge": IconGitMerge,
  "heart-rate-monitor": IconHeartRateMonitor,
  key: IconKey,
  "list-check": IconListCheck,
  movie: IconMovie,
  network: IconNetwork,
  packages: IconPackages,
  "player-play": IconPlayerPlay,
  rocket: IconRocket,
  server: IconServer,
  "shield-check": IconShieldCheck,
  subtitles: IconSubtitles,
  "topology-star3": IconTopologyStar3,
};
export const regionLabels = { prod: "Prod", homelab: "Homelab" };

export function appIcon(icon: string) {
  return Object.hasOwn(appIcons, icon) ? appIcons[icon] : IconWorld;
}

export function appLabel(app: AppShortcut) {
  return app.name + " · " + regionLabels[app.region];
}
