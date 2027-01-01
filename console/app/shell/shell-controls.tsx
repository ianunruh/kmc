import { Modal, TextInput, UnstyledButton } from "@mantine/core";
import { useHotkeys, useOs, useSessionStorage } from "@mantine/hooks";
import {
  IconArrowUpRight,
  IconCheck,
  IconChevronDown,
  IconFolder,
  IconMapPin,
  IconSearch,
  IconServer,
} from "@tabler/icons-react";
import { useEffect, useId, useState } from "react";
import { useFetcher, useLocation, useMatches, useNavigate } from "react-router";
import { ALL_CLUSTERS } from "~/lib/search-params";
import { wanSites } from "~/fleet/map-sites";
import { appIcon, regionLabels, type AppShortcut } from "~/apps/shortcuts";
import type { ClusterInfo } from "~/lib/types";
import type { loader } from "~/routes/api.search";
import { actions, services } from "./navigation";
import { projectChoices, scopedHref, switchScope, type Scope } from "./scope";
import { resourceHref, searchApps, searchResources } from "./search";

type Mode = "project" | "region" | "search";
type Props = {
  scope: Scope;
  clusters: ClusterInfo[];
  apps: AppShortcut[];
  pins: string[];
  account: string;
  closeMenu: () => void;
};
type Choice = {
  title: string;
  detail: string;
  to: string;
  icon: typeof IconServer;
  group: string;
  selected?: boolean;
  health?: boolean;
  external?: boolean;
};

function regionName(c: ClusterInfo) {
  return c.displayName && c.displayName !== c.id
    ? c.displayName
    : (wanSites.find((site) => site.id === c.id)?.place ?? c.id);
}

export function ShellControls(props: Props) {
  const [mode, setMode] = useState<Mode | null>(null);
  const os = useOs();
  const { scope, clusters, closeMenu } = props;
  const selected = clusters.find((c) => c.id === scope.cluster);
  const region = scope.cluster === ALL_CLUSTERS ? "All regions" : scope.cluster;
  const project = scope.namespace ?? "All projects";
  const { pathname } = useLocation();
  const { cluster, namespace, name } = useMatches().at(-1)?.params ?? {};
  const [recent, setRecent] = useSessionStorage<string[]>({
    key: "kmc.recent." + props.account,
    defaultValue: [],
    getInitialValueInEffect: false,
  });
  // Store only paths. Recent results must still be present in a fresh authorized inventory.
  const detail =
    cluster && name
      ? pathname
          .split("/")
          .slice(0, namespace ? 5 : 4)
          .join("/")
      : "";
  useEffect(() => {
    if (detail)
      setRecent((old) => [detail, ...old.filter((p) => p !== detail)].slice(0, 12));
  }, [detail, setRecent]);
  function open(next: Mode) {
    closeMenu();
    setMode(next);
  }
  useHotkeys([["mod+K", () => (mode ? setMode(null) : open("search"))]], []);
  return (
    <>
      <div className="kmc-scope">
        <UnstyledButton
          onClick={() => open("project")}
          aria-haspopup="dialog"
          aria-label={"Project: " + project}
          title={project}
        >
          <IconFolder size={17} />
          <span>{project}</span>
          <IconChevronDown size={13} />
        </UnstyledButton>
        <UnstyledButton
          onClick={() => open("region")}
          aria-haspopup="dialog"
          aria-label={"Region: " + region}
          title={selected ? regionName(selected) + " · " + region : region}
        >
          {selected ? (
            <span
              className="kmc-health-dot"
              data-reachable={selected.reachable}
              aria-label={selected.reachable ? "Reachable" : "Unreachable"}
            />
          ) : (
            <IconMapPin size={16} />
          )}
          <span>{region}</span>
          <IconChevronDown size={13} />
        </UnstyledButton>
      </div>
      <UnstyledButton
        className="kmc-search-trigger"
        aria-label="Search KCloud"
        aria-haspopup="dialog"
        aria-keyshortcuts="Meta+k Control+k"
        onClick={() => open("search")}
      >
        <IconSearch size={17} />
        <span>Search resources, apps and actions</span>
        <kbd>{os === "macos" || os === "ios" ? "⌘ K" : "Ctrl K"}</kbd>
      </UnstyledButton>
      {mode && (
        <Picker {...props} mode={mode} recent={recent} close={() => setMode(null)} />
      )}
    </>
  );
}

function Picker({
  mode,
  scope,
  clusters,
  apps,
  pins,
  close,
  recent,
}: Props & { mode: Mode; close: () => void; recent: string[] }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const listId = useId();
  const location = useLocation();
  const matches = useMatches();
  const navigate = useNavigate();
  const { load, data, state } = useFetcher<typeof loader>();
  const term = query.trim().toLowerCase();
  const url =
    mode === "region"
      ? null
      : mode === "project"
        ? "/api/search?projects" +
          (scope.cluster === ALL_CLUSTERS
            ? ""
            : "&cluster=" + encodeURIComponent(scope.cluster))
        : "/api/search";
  useEffect(() => {
    if (url) void load(url);
  }, [load, url]);
  const choices: Choice[] = [];
  function add(choice: Choice, keywords = "") {
    if (
      (choice.title + " " + choice.detail + " " + keywords).toLowerCase().includes(term)
    )
      choices.push(choice);
  }
  if (mode === "region") {
    const group = "Regions";
    add({
      group,
      title: "All regions",
      detail: "Browse across clusters",
      to: switchScope(location, { cluster: ALL_CLUSTERS, namespace: null }),
      icon: IconMapPin,
      selected: scope.cluster === ALL_CLUSTERS,
    });
    for (const c of clusters) {
      const health = c.reachable ? "Reachable" : "Unreachable";
      const latency = c.latencyMs != null ? " · " + c.latencyMs + " ms" : "";
      add({
        group,
        title: regionName(c),
        detail: c.id + " · " + health + latency + (c.error ? " · " + c.error : ""),
        health: c.reachable,
        icon: IconMapPin,
        selected: c.id === scope.cluster,
        to: switchScope(location, { cluster: c.id, namespace: null }),
      });
    }
  } else if (mode === "project") {
    const group = scope.cluster === ALL_CLUSTERS ? "All regions" : scope.cluster;
    add({
      group,
      title: "All projects",
      detail: "Browse across namespaces",
      to: switchScope(location, { ...scope, namespace: null }),
      icon: IconFolder,
      selected: !scope.namespace,
    });
    // External resources (e.g. GitOps caches) can live outside VM-enabled namespaces.
    const visible = matches.at(-1)?.loaderData as
      | {
          items?: { cluster: string; namespace?: string }[];
          topology?: {
            vms: { cluster: string; namespace: string }[];
            networks: { cluster: string; namespace?: string }[];
          };
        }
      | undefined;
    const projects = data?.mode === "project" ? [...data.items] : [];
    for (const item of [
      ...(visible?.items ?? []),
      ...(visible?.topology?.vms ?? []),
      ...(visible?.topology?.networks ?? []),
    ]) {
      if (item.namespace && location.pathname !== "/images")
        projects.push({ cluster: item.cluster, name: item.namespace });
    }
    for (const next of projectChoices(scope, projects)) {
      add({
        group,
        title: next.namespace,
        detail: next.cluster === ALL_CLUSTERS ? "All regions" : next.cluster,
        icon: IconFolder,
        selected: next.namespace === scope.namespace && next.cluster === scope.cluster,
        to: switchScope(location, next),
      });
    }
  } else {
    const items = data?.mode === "search" ? data.items : [];
    const found = term
      ? searchResources(items, term, scope).slice(0, 30)
      : recent
          .flatMap((path) => {
            const item = items.find((r) => resourceHref(r) === path);
            return item ? [{ item, match: undefined }] : [];
          })
          .slice(0, 4);
    const resources = found.map(({ item, match }) => ({
      title: item.name,
      detail: [item.kind, item.cluster, item.namespace, match]
        .filter(Boolean)
        .join(" · "),
      group: term ? "Resources" : "Recent resources",
      to: scopedHref(resourceHref(item), scope),
      icon: services.find((s) => s.to === item.service)?.icon ?? IconServer,
    }));
    if (!term) choices.push(...resources);
    for (const app of searchApps(apps, term, scope, pins)) {
      choices.push({
        group: term ? "Apps" : "Pinned",
        title: app.name,
        detail:
          regionLabels[app.region] + (app.access === "vpn" ? " · VPN" : " · Public"),
        to: app.url,
        external: true,
        icon: appIcon(app.icon),
      });
    }
    for (const service of [...services].sort(
      (a, b) => Number(pins.includes(b.to)) - Number(pins.includes(a.to)),
    )) {
      add(
        {
          group: !term && pins.includes(service.to) ? "Pinned" : "Services",
          title: service.label,
          detail: "",
          to: scopedHref(service.to, scope),
          icon: service.icon,
        },
        service.keywords ?? service.to.slice(1).replaceAll("-", " "),
      );
    }
    for (const action of actions) {
      add(
        {
          group: "Actions",
          title: action.label,
          detail: "",
          to: scopedHref(action.to, scope),
          icon: action.icon,
        },
        action.to === "/vms/create" ? "create vm launch virtual machine" : "",
      );
    }
    if (term) choices.push(...resources);
  }
  const active = Math.min(index, choices.length - 1);
  function choose(choice: Choice) {
    if (!choice.selected) {
      if (
        mode !== "search" &&
        /\.(create|edit)$/.test(matches.at(-1)?.id ?? "") &&
        !window.confirm("Switch scope and discard changes to this form?")
      )
        return;
      if (choice.external) window.open(choice.to, "_blank", "noopener,noreferrer");
      else void navigate(choice.to);
    }
    close();
  }
  const title =
    mode === "project"
      ? "Select project"
      : mode === "region"
        ? "Select region"
        : "Search KCloud";
  const partial = data?.partial.filter(
    (id) => mode === "search" || scope.cluster === ALL_CLUSTERS || scope.cluster === id,
  );
  const loading = !!url && (!data || state !== "idle");
  return (
    <Modal
      opened
      onClose={close}
      title={title}
      size="lg"
      yOffset="8dvh"
      classNames={{ title: "kmc-section-title" }}
    >
      <TextInput
        data-autofocus
        autoComplete="off"
        placeholder={
          mode === "search"
            ? "Name, IP address, hostname, service or action…"
            : "Filter " + mode + "s…"
        }
        value={query}
        onChange={(e) => {
          document.getElementById(listId)?.scrollTo(0, 0);
          setQuery(e.currentTarget.value);
          setIndex(0);
        }}
        leftSection={<IconSearch size={17} />}
        role="combobox"
        aria-label={title}
        aria-expanded
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? listId + active : undefined}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || !choices.length) return;
          if (e.key === "Enter") {
            e.preventDefault();
            choose(choices[active]);
          }
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const next =
              (active + (e.key === "ArrowDown" ? 1 : -1) + choices.length) %
              choices.length;
            setIndex(next);
            document.getElementById(listId + next)?.scrollIntoView({ block: "nearest" });
          }
        }}
      />
      <div className="kmc-picker-notes" role="status">
        {loading && (mode === "project" ? "Loading projects…" : "Searching all regions…")}
        {!loading &&
          !!partial?.length &&
          "Some results are unavailable in " + partial.join(", ") + ". "}
        {!loading && !choices.length && "No matches."}
      </div>
      <div className="kmc-picker" role="listbox" id={listId} aria-label={title}>
        {choices.map(
          ({ group, title: label, detail, icon: Icon, selected, health, to }, i) => (
            <div key={group + to}>
              {choices[i - 1]?.group !== group && (
                <div className="kmc-picker-group">{group}</div>
              )}
              <UnstyledButton
                onMouseDown={(e) => e.preventDefault()}
                className="kmc-option"
                id={listId + i}
                role="option"
                aria-selected={i === active}
                tabIndex={-1}
                onMouseMove={() => setIndex(i)}
                onClick={() => choose(choices[i])}
              >
                {health === undefined ? (
                  <Icon size={18} />
                ) : (
                  <span className="kmc-health-dot" data-reachable={health} />
                )}
                <span>
                  {label}
                  {detail && <small>{detail}</small>}
                </span>
                {selected && <IconCheck aria-label="Current" size={16} />}
                {choices[i].external && (
                  <IconArrowUpRight aria-label="Opens in a new tab" size={15} />
                )}
              </UnstyledButton>
            </div>
          ),
        )}
      </div>
    </Modal>
  );
}
