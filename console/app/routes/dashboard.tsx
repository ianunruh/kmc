import { Alert, TextInput, Title } from "@mantine/core";
import { IconArrowRight, IconFolder, IconSearch } from "@tabler/icons-react";
import { useState } from "react";
import { Link, useLoaderData } from "react-router";
import { LaunchActions } from "~/launch/launch-actions";
import { pageTitle } from "~/lib/brand";
import { listClusterIds } from "~/lib/k8s/cluster-config.server";
import { ALL_CLUSTERS } from "~/lib/search-params";
import { matchesQuery } from "~/lib/use-list-filters";
import { listProjectOptions } from "~/namespaces/namespaces.server";
import { ProjectDashboard } from "~/projects/dashboard";
import { loadProject } from "~/projects/dashboard.server";
import { currentScope, projectChoices, scopedHref } from "~/shell/scope";
import type { Route } from "./+types/dashboard";

export function meta({ loaderData }: Route.MetaArgs) {
  const title =
    loaderData && "namespace" in loaderData
      ? loaderData.namespace + " · Project overview"
      : "Projects";
  return [{ title: pageTitle(title) }];
}

export function headers() {
  return { "Cache-Control": "private, no-store" };
}

export async function loader({ url, request }: Route.LoaderArgs) {
  const { cluster, namespace } = currentScope(url, {}, listClusterIds());
  if (cluster !== ALL_CLUSTERS && namespace) {
    return loadProject(cluster, namespace, request.signal);
  }
  const { items, partial } = await listProjectOptions(
    cluster === ALL_CLUSTERS ? undefined : cluster,
  );
  return {
    cluster,
    projects: projectChoices({ cluster, namespace: null }, items),
    partial,
  };
}

function ProjectDirectory({
  projects,
  partial,
}: {
  projects: ReturnType<typeof projectChoices>;
  partial: string[];
}) {
  const [query, setQuery] = useState("");
  const matches = projects.filter((p) => matchesQuery(query, [p.namespace, p.cluster]));
  return (
    <div className="kmc-home project-home project-directory">
      <Title>Projects</Title>
      <p>Select a project to view resources, capacity, events and health.</p>
      {partial.length > 0 && (
        <Alert color="yellow">Could not list projects in {partial.join(", ")}.</Alert>
      )}
      <section className="kmc-panel project-panel" aria-label="Projects">
        <TextInput
          type="search"
          leftSection={<IconSearch size={16} />}
          aria-label="Filter projects"
          placeholder="Filter by project or region"
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
        />
        {matches.map((project) => (
          <Link
            key={project.cluster + "/" + project.namespace}
            to={scopedHref("/dashboard", project)}
          >
            <IconFolder size={19} />
            <strong>{project.namespace}</strong>
            <span>{project.cluster}</span>
            <IconArrowRight size={16} />
          </Link>
        ))}
        {!matches.length && (
          <p className="project-empty">
            {projects.length
              ? "No matching projects."
              : "No projects available. Try another region."}
          </p>
        )}
      </section>
    </div>
  );
}

export default function Dashboard() {
  const data = useLoaderData<typeof loader>();
  if ("projects" in data) return <ProjectDirectory key={data.cluster} {...data} />;
  return (
    <div className="kmc-home project-home">
      <header className="home-heading">
        <div>
          <div className="project-kicker">Project overview</div>
          <Title>{data.namespace}</Title>
        </div>
        <LaunchActions />
      </header>
      <ProjectDashboard key={data.cluster + "/" + data.namespace} data={data} />
    </div>
  );
}
