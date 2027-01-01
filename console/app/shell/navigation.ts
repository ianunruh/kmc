import {
  IconActivityHeartbeat,
  IconApps,
  IconDatabase,
  IconHome,
  IconCpu,
  IconFolder,
  IconFolderOpen,
  IconKey,
  IconNetwork,
  IconPhoto,
  IconRoute,
  IconRouter,
  IconServer,
  IconTerminal2,
  IconTopologyStar3,
  IconArrowsRightLeft,
  IconWorldWww,
  IconCloudComputing,
  IconHexagon,
  IconStack2,
  IconBolt,
  IconBucket,
  IconAffiliate,
} from "@tabler/icons-react";
import { appIcon, type AppShortcut } from "~/apps/shortcuts";

type NavItem = {
  to: string;
  label: string;
  keywords?: string;
  beta?: boolean;
  createLabel?: string;
  icon: typeof IconServer;
  app?: AppShortcut;
};

type NavSection = {
  label: string;
  items: NavItem[];
};

export const NAV_SECTIONS: NavSection[] = [
  {
    label: "",
    items: [
      {
        to: "/",
        label: "Home",
        icon: IconHome,
      },
      {
        to: "/dashboard",
        label: "Projects",
        keywords: "project overview project dashboard",
        icon: IconFolderOpen,
      },
      {
        to: "/apps",
        label: "App Catalog",
        icon: IconApps,
      },
      {
        to: "/fleet",
        label: "Fleet",
        icon: IconActivityHeartbeat,
      },
    ],
  },
  {
    label: "Compute",
    items: [
      {
        to: "/vms",
        label: "Virtual Machines",
        createLabel: "Launch VM",
        icon: IconServer,
      },
      {
        to: "/dev-boxes",
        label: "Dev Boxes",
        beta: true,
        createLabel: "Create Dev Box",
        icon: IconTerminal2,
      },
      {
        to: "/clusters",
        label: "Kubernetes",
        beta: true,
        icon: IconHexagon,
      },
      {
        to: "/datavolumes",
        createLabel: "Create data volume",
        label: "Data Volumes",
        icon: IconDatabase,
      },
      {
        to: "/images",
        createLabel: "Import image",
        label: "Images",
        icon: IconPhoto,
      },
      {
        to: "/ssh-keys",
        label: "SSH Keys",
        icon: IconKey,
      },
    ],
  },
  {
    label: "Data",
    items: [
      {
        to: "/databases",
        createLabel: "Create database",
        label: "Databases",
        icon: IconStack2,
      },
      {
        to: "/caches",
        createLabel: "Create cache",
        label: "Cache",
        icon: IconBolt,
      },
      {
        to: "/object-storage",
        createLabel: "Create bucket",
        label: "Object Storage",
        icon: IconBucket,
      },
    ],
  },
  {
    label: "Network",
    items: [
      {
        to: "/http-routes",
        createLabel: "Create HTTP route",
        label: "HTTP Routes",
        icon: IconRoute,
      },
      {
        to: "/load-balancers",
        createLabel: "Create load balancer",
        label: "Load Balancers",
        icon: IconCloudComputing,
      },
      {
        to: "/topology",
        label: "Network Map",
        icon: IconTopologyStar3,
      },
    ],
  },
  {
    label: "Private Network",
    items: [
      {
        to: "/vpcs",
        createLabel: "Create VPC",
        label: "VPCs",
        icon: IconNetwork,
      },
      {
        to: "/routers",
        createLabel: "Create router",
        label: "Routers",
        icon: IconRouter,
      },
      {
        to: "/transit-gateways",
        label: "Transit Gateways",
        beta: true,
        icon: IconAffiliate,
      },
      {
        to: "/floating-ips",
        createLabel: "Associate floating IP",
        label: "Floating IPs",
        icon: IconWorldWww,
      },
      {
        to: "/port-forwards",
        createLabel: "Create port forward",
        label: "Port Forwards",
        icon: IconArrowsRightLeft,
      },
    ],
  },
  {
    label: "Admin",
    items: [
      {
        to: "/namespaces",
        createLabel: "Create namespace",
        label: "Namespaces",
        icon: IconFolder,
      },
      {
        to: "/instancetypes",
        createLabel: "Create instance type",
        label: "Instance Types",
        icon: IconCpu,
      },
    ],
  },
];

export const services = NAV_SECTIONS.flatMap((section) => section.items);
// Local storage only selects known destinations. Never turn a stored value
// into an href or keep linking to an app removed from the catalog.
export function navigationSections(pins: string[], apps: AppShortcut[]): NavSection[] {
  const pinned: NavItem[] = services.filter((item) => pins.includes(item.to));
  for (const app of apps) {
    if (pins.includes(app.url))
      pinned.push({ to: app.url, label: app.name, icon: appIcon(app.icon), app });
  }
  return [
    NAV_SECTIONS[0],
    { label: "Pinned", items: pinned },
    ...NAV_SECTIONS.slice(1).map((section) => ({
      ...section,
      items: section.items.filter((item) => !pins.includes(item.to)),
    })),
  ].filter((section) => section.items.length);
}
export const actions = services.flatMap(({ to, createLabel, icon }) =>
  createLabel ? [{ to: to + "/create", label: createLabel, icon }] : [],
);
