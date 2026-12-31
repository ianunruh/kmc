import { Button, Group, Title } from "@mantine/core";
import { IconArrowRight, IconPlus } from "@tabler/icons-react";
import { Link, redirect, useRouteLoaderData } from "react-router";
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
  { label: "Virtual Machines", to: vmsListPath(), icon: "/home/vms.svg" },
  { label: "Dev Boxes", to: devBoxesListPath(), icon: "/home/dev-boxes.svg" },
  { label: "App Catalog", to: "/apps", icon: "/home/apps.svg" },
];

export default function Home() {
  const username = useRouteLoaderData<RootLoaderData>("root")?.user?.githubLogin;

  return (
    <div className="kmc-home">
      <Group justify="space-between">
        <Title>Welcome back{username && `, ${username}`}</Title>
        <Group gap="xs">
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
      </Group>
      <nav aria-label="Shortcuts" className="home-links">
        {destinations.map(({ label, to, icon }) => (
          <Link className="kmc-panel" key={to} to={to}>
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
