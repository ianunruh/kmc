import {
  ActionIcon,
  AppShell,
  Badge,
  Box,
  Burger,
  Button,
  Group,
  MantineThemeProvider,
  Menu,
  Popover,
  Tooltip,
  Text,
  UnstyledButton,
  useMantineTheme,
} from "@mantine/core";
import { useDisclosure, useMediaQuery } from "@mantine/hooks";
import {
  IconActivityHeartbeat,
  IconApps,
  IconChevronDown,
  IconDatabase,
  IconHome,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconLogin,
  IconShieldCheck,
  IconCpu,
  IconFolder,
  IconKey,
  IconLogout,
  IconNetwork,
  IconPhoto,
  IconPlus,
  IconRoute,
  IconRouter,
  IconServer,
  IconTerminal2,
  IconTopologyStar3,
  IconUser,
  IconArrowsRightLeft,
  IconWorldWww,
  IconCloudComputing,
  IconHexagon,
  IconStack2,
  IconBolt,
  IconBucket,
  IconAffiliate,
} from "@tabler/icons-react";
import { Form, Link, useLocation } from "react-router";
import type { ReactNode } from "react";
import type { ClusterInfo } from "~/lib/types";
import type { AuthMode, SessionUser } from "~/lib/auth/types";
import { Brand } from "./brand";
import { ClusterHealth } from "./cluster-health";
import { RefreshControl } from "./refresh-control";
import { ThemeSelector } from "./theme-selector";
import { TimeZoneControl } from "./time-zone-control";
import { PerformanceFooter } from "~/performance/performance-footer";
import { TopLoadingBar } from "./top-loading-bar";

type NavItem = {
  to: string;
  label: string;
  beta?: boolean;
  createLabel?: string;
  icon: typeof IconServer;
  match: (path: string) => boolean;
};

type NavSection = {
  label: string;
  items: NavItem[];
};

const NAV_SECTIONS: NavSection[] = [
  {
    label: "",
    items: [
      {
        to: "/",
        label: "Home",
        icon: IconHome,
        match: (path) => path === "/",
      },
      {
        to: "/apps",
        label: "App Catalog",
        icon: IconApps,
        match: (path) => path === "/apps",
      },
      {
        to: "/fleet",
        label: "Fleet",
        icon: IconActivityHeartbeat,
        match: (path) => path === "/fleet",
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
        match: (path) => path.startsWith("/vms"),
      },
      {
        to: "/dev-boxes",
        label: "Dev Boxes",
        beta: true,
        createLabel: "Create Dev Box",
        icon: IconTerminal2,
        match: (path: string) => path.startsWith("/dev-boxes"),
      },
      {
        to: "/clusters",
        label: "Kubernetes",
        beta: true,
        icon: IconHexagon,
        match: (path: string) => path.startsWith("/clusters"),
      },
      {
        to: "/datavolumes",
        label: "Data Volumes",
        icon: IconDatabase,
        match: (path: string) => path.startsWith("/datavolumes"),
      },
      {
        to: "/images",
        label: "Images",
        icon: IconPhoto,
        match: (path: string) => path.startsWith("/images"),
      },
      {
        to: "/ssh-keys",
        label: "SSH Keys",
        icon: IconKey,
        match: (path: string) => path.startsWith("/ssh-keys"),
      },
    ],
  },
  {
    label: "Data",
    items: [
      {
        to: "/databases",
        label: "Databases",
        icon: IconStack2,
        match: (path: string) => path.startsWith("/databases"),
      },
      {
        to: "/caches",
        label: "Cache",
        icon: IconBolt,
        match: (path: string) => path.startsWith("/caches"),
      },
      {
        to: "/object-storage",
        label: "Object Storage",
        icon: IconBucket,
        match: (path: string) => path.startsWith("/object-storage"),
      },
    ],
  },
  {
    label: "Network",
    items: [
      {
        to: "/http-routes",
        label: "HTTP Routes",
        icon: IconRoute,
        match: (path: string) => path.startsWith("/http-routes"),
      },
      {
        to: "/load-balancers",
        label: "Load Balancers",
        icon: IconCloudComputing,
        match: (path: string) => path.startsWith("/load-balancers"),
      },
      {
        to: "/topology",
        label: "Network Map",
        icon: IconTopologyStar3,
        match: (path: string) => path.startsWith("/topology"),
      },
    ],
  },
  {
    label: "Private Network",
    items: [
      {
        to: "/vpcs",
        label: "VPCs",
        icon: IconNetwork,
        match: (path: string) => path.startsWith("/vpcs"),
      },
      {
        to: "/routers",
        label: "Routers",
        icon: IconRouter,
        match: (path: string) => path.startsWith("/routers"),
      },
      {
        to: "/transit-gateways",
        label: "Transit Gateways",
        beta: true,
        icon: IconAffiliate,
        match: (path: string) => path.startsWith("/transit-gateways"),
      },
      {
        to: "/floating-ips",
        label: "Floating IPs",
        icon: IconWorldWww,
        match: (path: string) => path.startsWith("/floating-ips"),
      },
      {
        to: "/port-forwards",
        label: "Port Forwards",
        icon: IconArrowsRightLeft,
        match: (path: string) => path.startsWith("/port-forwards"),
      },
    ],
  },
  {
    label: "Admin",
    items: [
      {
        to: "/namespaces",
        label: "Namespaces",
        icon: IconFolder,
        match: (path: string) => path.startsWith("/namespaces"),
      },
      {
        to: "/instancetypes",
        label: "Instance Types",
        icon: IconCpu,
        match: (path: string) => path.startsWith("/instancetypes"),
      },
    ],
  },
];

export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <Box component="main" className="kmc-auth" mih="100dvh" px="md">
      <ThemeSelector />
      {children}
    </Box>
  );
}

// Portaled tooltips and dropdowns escape an inert main element. Disable them
// only for page content, leaving navigation and header controls usable.
const coveredPageTheme = {
  components: {
    Tooltip: Tooltip.extend({ defaultProps: { disabled: true } }),
    Popover: Popover.extend({ defaultProps: { disabled: true } }),
  },
};

export function AppChrome({
  children,
  clusters = [],
  authMode = "kubeconfig",
  user = null,
}: {
  children: ReactNode;
  clusters?: ClusterInfo[];
  authMode?: AuthMode;
  user?: SessionUser | null;
}) {
  const [opened, { toggle, close }] = useDisclosure();
  const [collapsed, { toggle: toggleSidebar }] = useDisclosure();
  const { breakpoints } = useMantineTheme();
  const mobile = useMediaQuery(`(width < ${breakpoints.sm})`);
  const pageCovered = opened && mobile;
  const { pathname } = useLocation();

  if (pathname === "/login" || pathname.startsWith("/auth/")) {
    return (
      <>
        <TopLoadingBar />
        <AuthLayout>{children}</AuthLayout>
      </>
    );
  }

  const sidebarLabel = collapsed ? "Show sidebar" : "Hide sidebar";
  const SidebarIcon = collapsed
    ? IconLayoutSidebarLeftExpand
    : IconLayoutSidebarLeftCollapse;

  return (
    <AppShell
      header={{ height: 60 }}
      footer={{ height: 32 }}
      navbar={{
        width: 256,
        breakpoint: "sm",
        collapsed: { mobile: !opened, desktop: collapsed },
      }}
      padding={{ base: 14, sm: 20, lg: 28 }}
      classNames={{ header: "kmc-header", navbar: "kmc-sidebar", footer: "kmc-footer" }}
    >
      <TopLoadingBar />
      <AppShell.Header>
        <Group h="100%" gap={0} wrap="nowrap">
          <Group className="kmc-brand-area" wrap="nowrap" justify="space-between">
            <Burger
              opened={opened}
              onClick={toggle}
              hiddenFrom="sm"
              size="sm"
              aria-expanded={opened}
              aria-label="Toggle navigation"
            />
            <Brand onClick={close} />
            <Tooltip label={sidebarLabel}>
              <ActionIcon
                visibleFrom="sm"
                onClick={toggleSidebar}
                aria-label={sidebarLabel}
                variant="subtle"
                color="gray"
              >
                <SidebarIcon size={18} stroke={1.65} />
              </ActionIcon>
            </Tooltip>
          </Group>
          <Group className="kmc-header-tools" wrap="nowrap" justify="flex-end">
            <Box visibleFrom="sm" style={{ minWidth: 0 }}>
              <ClusterHealth clusters={clusters} />
            </Box>
            <RefreshControl />
            <TimeZoneControl />
            <ThemeSelector />
            <Group className="kmc-account" gap="sm" wrap="nowrap">
              {authMode === "kubeconfig" && (
                <Group gap={5} wrap="nowrap" visibleFrom="md" c="dimmed">
                  <IconShieldCheck size={16} />
                  <Text size="xs" fw={500}>
                    kubeconfig
                  </Text>
                </Group>
              )}
              {user ? (
                <Menu shadow="md" width={220} position="bottom-end">
                  <Menu.Target>
                    <UnstyledButton aria-label={`Account for ${user.email}`}>
                      <Group gap={8} wrap="nowrap">
                        <span className="kmc-avatar">
                          {user.githubLogin.slice(0, 1).toUpperCase()}
                        </span>
                        <Text size="xs" visibleFrom="md" lineClamp={1} maw={140}>
                          {user.email}
                        </Text>
                        <IconChevronDown size={14} />
                      </Group>
                    </UnstyledButton>
                  </Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Label>{user.githubLogin}</Menu.Label>
                    <Menu.Item
                      component={Link}
                      to="/me"
                      leftSection={<IconUser size={14} />}
                    >
                      Identity
                    </Menu.Item>
                    <Menu.Divider />
                    <Menu.Item
                      color="red"
                      leftSection={<IconLogout size={14} />}
                      component="button"
                      type="submit"
                      form="kmc-logout"
                    >
                      Sign out
                    </Menu.Item>
                  </Menu.Dropdown>
                </Menu>
              ) : (
                <Button
                  component={Link}
                  to="/login"
                  aria-label="Sign in"
                  size="xs"
                  h={32}
                  variant="default"
                  leftSection={<IconLogin size={15} />}
                >
                  Sign in
                </Button>
              )}
            </Group>
          </Group>
        </Group>
      </AppShell.Header>

      <Form reloadDocument id="kmc-logout" method="post" action="/auth/logout" />

      <AppShell.Navbar
        aria-label="Main navigation"
        data-mobile-open={opened}
        data-desktop-collapsed={collapsed}
      >
        <AppShell.Section grow className="kmc-navigation">
          <Box hiddenFrom="sm" mb="md">
            <ClusterHealth clusters={clusters} />
          </Box>
          {NAV_SECTIONS.map((section) => (
            <div
              key={section.label}
              className={section.label ? "kmc-nav-section" : undefined}
            >
              {section.label && <h2>{section.label}</h2>}
              {section.items.map((item) => (
                <div className="kmc-nav-item" key={item.to}>
                  <Link
                    className="kmc-nav-link"
                    to={item.to}
                    aria-current={item.match(pathname) ? "page" : undefined}
                    onClick={close}
                  >
                    <item.icon size={18} stroke={1.7} />
                    {item.label}
                    {item.beta && (
                      <Badge component="span" size="xs" radius="sm" variant="light">
                        BETA
                      </Badge>
                    )}
                  </Link>
                  {item.createLabel && (
                    <Tooltip label={item.createLabel} position="right">
                      <Link
                        className="kmc-launch"
                        to={`${item.to}/create`}
                        onClick={close}
                        aria-label={item.createLabel}
                      >
                        <IconPlus size={16} />
                      </Link>
                    </Tooltip>
                  )}
                </div>
              ))}
            </div>
          ))}
        </AppShell.Section>
      </AppShell.Navbar>

      <AppShell.Main className="kmc-shell-main" inert={pageCovered}>
        <MantineThemeProvider theme={pageCovered ? coveredPageTheme : undefined}>
          {children}
        </MantineThemeProvider>
      </AppShell.Main>
      <AppShell.Footer>
        <PerformanceFooter />
      </AppShell.Footer>
    </AppShell>
  );
}
