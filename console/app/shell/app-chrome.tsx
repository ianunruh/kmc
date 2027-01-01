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
import { useDisclosure, useMediaQuery, useLocalStorage } from "@mantine/hooks";
import {
  IconChevronDown,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconLogin,
  IconShieldCheck,
  IconLogout,
  IconPlus,
  IconUser,
  IconArrowUpRight,
} from "@tabler/icons-react";
import { Form, useLocation, useMatches } from "react-router";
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

import { navigationSections } from "./navigation";
import { appLabel, regionLabels, type AppShortcut } from "~/apps/shortcuts";
import { PinButton, PinsContext } from "./pins";
import { ShellControls } from "./shell-controls";
import { currentScope, ScopeContext, ScopedLink as Link } from "./scope";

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
  apps = [],
  authMode = "kubeconfig",
  user = null,
}: {
  children: ReactNode;
  clusters?: ClusterInfo[];
  apps?: AppShortcut[];
  authMode?: AuthMode;
  user?: SessionUser | null;
}) {
  const [opened, { toggle, close }] = useDisclosure();
  const [collapsed, { toggle: toggleSidebar }] = useDisclosure();
  const { breakpoints } = useMantineTheme();
  const mobile = useMediaQuery(`(width < ${breakpoints.sm})`);
  const pageCovered = opened && mobile;
  const location = useLocation();
  const { pathname } = location;
  const params = useMatches().at(-1)?.params ?? {};
  const scope = currentScope(
    location,
    params,
    clusters.map((c) => c.id),
  );
  const account = user?.githubLogin ?? authMode;
  const [pins, setPins] = useLocalStorage<string[]>({
    key: "kmc.pins." + account,
    defaultValue: [],
  });
  const [folded, setFolded] = useLocalStorage<string[]>({
    key: "kmc.folded." + account,
    defaultValue: [],
  });
  const sections = navigationSections(pins, apps);
  function togglePin(to: string) {
    if (!pins.includes(to) && folded.includes("Pinned"))
      setFolded((previous) => previous.filter((label) => label !== "Pinned"));
    setPins((previous) => toggleItem(previous, to));
  }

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
    <ScopeContext value={scope}>
      <PinsContext value={{ pins, toggle: togglePin }}>
        <AppShell
          header={{ height: { base: 96, sm: 56 } }}
          footer={{ height: 40 }}
          navbar={{
            width: 240,
            breakpoint: "sm",
            collapsed: { mobile: !opened, desktop: collapsed },
          }}
          padding={{ base: 14, sm: 18, lg: 24 }}
          classNames={{
            header: "kmc-header",
            navbar: "kmc-sidebar",
            footer: "kmc-footer",
          }}
        >
          <TopLoadingBar />
          <AppShell.Header>
            <Group className="kmc-header-row" h="100%" gap={0} wrap="nowrap">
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
                <ShellControls
                  key={account}
                  clusters={clusters}
                  scope={scope}
                  account={account}
                  apps={apps}
                  pins={pins}
                  closeMenu={close}
                />
                <ThemeSelector />
                <Group className="kmc-account" gap="sm" wrap="nowrap">
                  {authMode === "kubeconfig" && (
                    <Group gap={5} wrap="nowrap" visibleFrom="xl" c="dimmed">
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
                            <Text size="xs" visibleFrom="xl" lineClamp={1} maw={140}>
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
              {sections.map((section) => (
                <div
                  key={section.label}
                  className={section.label ? "kmc-nav-section" : undefined}
                >
                  {section.label && (
                    <h2>
                      <UnstyledButton
                        aria-expanded={!folded.includes(section.label)}
                        onClick={() =>
                          setFolded((previous) => toggleItem(previous, section.label))
                        }
                      >
                        {section.label}
                        <IconChevronDown size={13} />
                      </UnstyledButton>
                    </h2>
                  )}
                  {!folded.includes(section.label) &&
                    section.items.map((item) => (
                      <div className="kmc-nav-item" key={item.to}>
                        {item.app ? (
                          <a
                            className="kmc-nav-link"
                            href={item.app.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={close}
                            title={
                              appLabel(item.app) +
                              (item.app.access === "vpn" ? " · VPN" : "")
                            }
                          >
                            <item.icon size={18} stroke={1.7} />
                            <span className="kmc-app-name">{item.label}</span>
                            <span className="kmc-app-region">
                              {regionLabels[item.app.region]}
                            </span>
                            <IconArrowUpRight size={13} aria-hidden />
                          </a>
                        ) : (
                          <Link
                            className="kmc-nav-link"
                            to={item.to}
                            aria-current={
                              pathname === item.to || pathname.startsWith(item.to + "/")
                                ? "page"
                                : undefined
                            }
                            onClick={close}
                          >
                            <item.icon size={18} stroke={1.7} />
                            {item.label}
                            {item.beta && (
                              <Badge
                                component="span"
                                size="xs"
                                radius="sm"
                                variant="light"
                              >
                                BETA
                              </Badge>
                            )}
                          </Link>
                        )}
                        {section.label && (
                          <PinButton
                            to={item.to}
                            label={item.app ? appLabel(item.app) : item.label}
                          />
                        )}
                        {item.createLabel &&
                          (item.to === "/vms" || item.to === "/dev-boxes") && (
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
            <Group h="100%" px="sm" gap="xs" wrap="nowrap" justify="flex-end">
              <Box visibleFrom="sm" mr="auto" miw={0}>
                <ClusterHealth clusters={clusters} />
              </Box>
              <TimeZoneControl />
              <RefreshControl />
              <PerformanceFooter />
            </Group>
          </AppShell.Footer>
        </AppShell>
      </PinsContext>
    </ScopeContext>
  );
}

function toggleItem(values: string[], value: string) {
  return values.includes(value) ? values.filter((v) => v !== value) : [...values, value];
}
