import {
  Button,
  Group,
  SegmentedControl,
  Select,
  Stack,
  Text,
  TextInput,
  ThemeIcon,
  Tooltip,
} from "@mantine/core";
import {
  IconActivityHeartbeat,
  IconArrowUpRight,
  IconBellRinging,
  IconBrandGithub,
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
  IconLock,
  IconMovie,
  IconNetwork,
  IconPackages,
  IconPlayerPlay,
  IconRocket,
  IconSearch,
  IconServer,
  IconShieldCheck,
  IconSubtitles,
  IconTopologyStar3,
  IconWorld,
} from "@tabler/icons-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import type { Route } from "./+types/apps";
import { catalog, loadCatalog, type CatalogApp } from "~/apps/catalog.server";
import { pageTitle } from "~/lib/brand";
import { patchSearchParams } from "~/lib/search-params";
import { useListFilters } from "~/lib/use-list-filters";
import { PageHeader } from "~/ui";
import "~/apps/catalog.css";

export function meta() {
  return [{ title: pageTitle("App Catalog") }];
}

export function headers() {
  return { "Cache-Control": "private, no-store" };
}

export async function loader({ request }: Route.LoaderArgs) {
  const config = await loadCatalog().catch((error: unknown) => {
    console.error("[kmc] Cannot load app catalog", error);
    throw new Response(
      "The app catalog is unavailable. Check KMC_APP_CATALOG_CONFIG and the console logs.",
      {
        status: 503,
        headers: headers(),
      },
    );
  });
  return catalog(new URL(request.url).searchParams, config);
}

const icons: Record<string, typeof IconWorld> = {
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
const regionLabels = { prod: "Prod", homelab: "Homelab" };

function AppCard({ app, showCategory }: { app: CatalogApp; showCategory: boolean }) {
  const Icon = Object.hasOwn(icons, app.icon) ? icons[app.icon] : IconWorld;
  const vpn = app.access === "vpn";
  const NetworkIcon = vpn ? IconLock : IconWorld;
  const ProviderIcon = app.sso === "github" ? IconBrandGithub : IconPlayerPlay;
  const ssoLabel = app.sso === "github" ? "GitHub SSO" : "Plex SSO";
  const [showSsoOnFocus, setShowSsoOnFocus] = useState(false);
  return (
    <a
      className="app-card"
      href={app.url}
      target="_blank"
      rel="noopener noreferrer"
      onFocus={(event) =>
        setShowSsoOnFocus(event.currentTarget.matches(":focus-visible"))
      }
      onBlur={() => setShowSsoOnFocus(false)}
      onKeyDown={(event) => {
        if (event.key === "Escape") setShowSsoOnFocus(false);
      }}
    >
      <Group gap={10} wrap="nowrap">
        <ThemeIcon size={32} variant="light" color={app.color} aria-hidden>
          <Icon size={20} stroke={1.8} />
        </ThemeIcon>
        <div>
          {showCategory && <small>{app.category}</small>}
          <h4>{app.name}</h4>
        </div>
        <IconArrowUpRight className="app-arrow" size={17} aria-hidden />
      </Group>
      <p>{app.description}</p>
      <div className="app-meta">
        <span className="app-region" data-region={app.region}>
          {regionLabels[app.region]}
        </span>
        <span className="app-network" data-access={app.access}>
          <NetworkIcon size={14} aria-hidden />
          {vpn ? "VPN" : "Public"}
        </span>
        {app.sso && (
          <Tooltip label={ssoLabel} withArrow opened={showSsoOnFocus || undefined}>
            <span className="app-sso" role="img" aria-label={ssoLabel}>
              <ProviderIcon size={16} aria-hidden />
            </span>
          </Tooltip>
        )}
      </div>
    </a>
  );
}

export default function Apps({ loaderData }: Route.ComponentProps) {
  const { statusUrl, region, access, sso, groupBy, groups, count } = loaderData;
  const { qDraft, setQ } = useListFilters();
  const [params, setParams] = useSearchParams();
  const scope = region === "all" ? "across all regions" : `in ${regionLabels[region]}`;

  function update(patch: Record<string, string | null>) {
    setParams(patchSearchParams(params, { q: qDraft.trim(), ...patch }), {
      replace: true,
    });
  }

  return (
    <Stack gap="lg" className="app-catalog">
      <PageHeader
        title="App Catalog"
        description={`${count} ${count === 1 ? "app" : "apps"} ${scope}`}
        actions={
          statusUrl && (
            <Button
              component="a"
              href={statusUrl}
              target="_blank"
              rel="noopener noreferrer"
              variant="default"
              leftSection={<IconActivityHeartbeat size={16} />}
              rightSection={<IconArrowUpRight size={15} />}
            >
              Status
            </Button>
          )
        }
      />
      <div className="app-filters">
        <TextInput
          type="search"
          aria-label="Search apps"
          placeholder="Search apps…"
          leftSection={<IconSearch size={17} />}
          value={qDraft}
          onChange={(event) => setQ(event.currentTarget.value)}
        />
        <Select
          aria-label="Region"
          allowDeselect={false}
          value={region}
          onChange={(region) =>
            update(region === "homelab" ? { region, access: null } : { region })
          }
          data={[
            { value: "prod", label: "Prod" },
            { value: "homelab", label: "Homelab" },
            { value: "all", label: "All regions" },
          ]}
        />
        <Select
          aria-label="Network access"
          allowDeselect={false}
          value={access}
          onChange={(access) => update({ access })}
          data={[
            { value: "all", label: "All access" },
            { value: "public", label: "Public only" },
            { value: "vpn", label: "VPN only" },
          ]}
        />
        <Select
          aria-label="Sign-in provider"
          allowDeselect={false}
          value={sso}
          onChange={(sso) => update({ sso: sso === "all" ? null : sso })}
          data={[
            { value: "all", label: "All sign-ins" },
            { value: "github", label: "GitHub SSO" },
            { value: "plex", label: "Plex SSO" },
            { value: "none", label: "No SSO" },
          ]}
        />
        <Group gap="xs" wrap="nowrap">
          <Text size="sm" c="dimmed">
            Group by
          </Text>
          <SegmentedControl
            aria-label="Group by"
            value={groupBy}
            size="sm"
            data={[
              { value: "category", label: "Category" },
              { value: "region", label: "Region" },
              { value: "none", label: "Name" },
            ]}
            onChange={(group) =>
              update(group === "region" ? { group, region: "all" } : { group })
            }
          />
        </Group>
      </div>
      {groups.length === 0 && (
        <Stack gap="sm" align="center" py="xl">
          <Text c="dimmed">No apps match these filters.</Text>
          <Button
            variant="default"
            onClick={() => {
              setQ("");
              setParams({ region: "all", access: "all" }, { replace: true });
            }}
          >
            Clear filters
          </Button>
        </Stack>
      )}
      {groups.map(({ key, apps }) => (
        <section key={key}>
          <h3 className="kmc-section-title">
            {groupBy === "region" && (key === "prod" || key === "homelab")
              ? regionLabels[key]
              : key}
            <span>{apps.length}</span>
          </h3>
          <div className="app-grid">
            {apps.map((app) => (
              <AppCard key={app.url} app={app} showCategory={groupBy !== "category"} />
            ))}
          </div>
        </section>
      ))}
    </Stack>
  );
}
