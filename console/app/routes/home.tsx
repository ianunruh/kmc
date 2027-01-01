import { ScopedLink as Link } from "~/shell/scope";
import { Button, Group, Title } from "@mantine/core";
import {
  IconActivityHeartbeat,
  IconArrowRight,
  IconArrowUpRight,
  IconPlus,
} from "@tabler/icons-react";
import { redirect, useRouteLoaderData } from "react-router";
import { HomeNetwork } from "~/fleet/home-network";
import { pageTitle } from "~/lib/brand";
import { devBoxCreatePath, devBoxesListPath, vmsListPath } from "~/lib/format";
import type { RootLoaderData } from "~/root";
import type { Route } from "./+types/home";

export function meta() {
  return [{ title: pageTitle("Home") }];
}

export function loader({ url }: Route.LoaderArgs) {
  // The VM inventory used to live at /, including bookmarks with list filters.
  const filters = ["q", "cluster", "namespace", "status", "instancetype", "owner"];
  if (filters.some((key) => url.searchParams.has(key))) {
    return redirect(vmsListPath() + url.search);
  }
  return null;
}

const destinations = [
  { label: "Virtual Machines", to: vmsListPath(), icon: "/home/vms.svg", tone: "violet" },
  {
    label: "Dev Boxes",
    to: devBoxesListPath(),
    icon: "/home/dev-boxes.svg",
    tone: "mint",
  },
  { label: "App Catalog", to: "/apps", icon: "/home/apps.svg", tone: "peach" },
];

export default function Home() {
  const { user, statusUrl } = useRouteLoaderData<RootLoaderData>("root") ?? {};
  const greetingName = user?.name?.match(/\S+/)?.[0] ?? user?.githubLogin;

  return (
    <div className="kmc-home">
      <header className="home-heading">
        <Title>Welcome back{greetingName && `, ${greetingName}`}</Title>
        <Group gap="xs" className="home-create">
          <Button component={Link} to="/vms/create" leftSection={<IconPlus size={16} />}>
            Launch VM
          </Button>
          <Button
            component={Link}
            to={devBoxCreatePath()}
            variant="default"
            leftSection={<IconPlus size={16} />}
          >
            Create Dev Box
          </Button>
        </Group>
        {statusUrl && (
          <Button
            component="a"
            href={statusUrl}
            target="_blank"
            rel="noopener noreferrer"
            variant="subtle"
            color="gray"
            px="xs"
            leftSection={<IconActivityHeartbeat size={16} />}
            rightSection={<IconArrowUpRight size={15} />}
          >
            Status
          </Button>
        )}
      </header>
      <nav aria-label="Shortcuts" className="home-links">
        {destinations.map(({ label, to, icon, tone }) => (
          <Link className="kmc-panel" key={to} to={to} data-tone={tone}>
            <img src={icon} width="80" height="80" alt="" />
            {label}
            <IconArrowRight size={22} stroke={1.7} aria-hidden />
          </Link>
        ))}
      </nav>
      <HomeNetwork />
    </div>
  );
}
