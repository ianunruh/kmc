import { ScopedLink as Link } from "~/shell/scope";
import { Alert, Button, Code, Select, Stack, Text, TextInput } from "@mantine/core";
import { useForm } from "@mantine/form";
import { useEffect, useMemo } from "react";
import { redirect, useNavigation, useSubmit } from "react-router";
import type { Route } from "./+types/floating-ips.create";
import { pageTitle } from "~/lib/brand";
import { formText } from "~/lib/form";
import { FormActions, FormSection, PageHeader } from "~/ui";
import { notifyActionError } from "~/lib/action-feedback";
import { logServerError } from "~/lib/errors";
import { floatingIpsListPath, vpcPath } from "~/lib/format";
import { getSearchParam } from "~/lib/search-params";
import {
  associateFloatingIp,
  listFloatingIpEligibleVpcs,
  reserveFloatingIp,
} from "~/vpcs/vpcs.server";

export function meta(_args: Route.MetaArgs) {
  return [{ title: pageTitle("Floating IP") }];
}

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const eligible = await listFloatingIpEligibleVpcs();
  const modeParam = getSearchParam(url.searchParams, "mode");
  return {
    eligible,
    prefill: {
      cluster: getSearchParam(url.searchParams, "cluster") ?? "",
      namespace: getSearchParam(url.searchParams, "namespace") ?? "",
      vpc: getSearchParam(url.searchParams, "vpc") ?? "",
      targetVm: getSearchParam(url.searchParams, "targetVm") ?? "",
      publicIpv4: getSearchParam(url.searchParams, "publicIpv4") ?? "",
      mode: (modeParam === "reserve" ? "reserve" : "associate") as
        | "associate"
        | "reserve",
    },
  };
}

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  const mode = formText(form, "mode", "associate").trim();
  const cluster = formText(form, "cluster").trim();
  const namespace = formText(form, "namespace").trim();
  const vpcName = formText(form, "vpcName").trim();
  const targetVm = formText(form, "targetVm").trim() || undefined;
  const privateIpv4 = formText(form, "privateIpv4").trim() || undefined;
  const publicIpv4 = formText(form, "publicIpv4").trim() || undefined;

  if (!cluster || !namespace || !vpcName) {
    return { error: "Cluster, namespace, and VPC are required" };
  }

  try {
    if (mode === "reserve") {
      await reserveFloatingIp({
        cluster,
        namespace,
        vpcName,
        publicIpv4,
      });
      return redirect(
        floatingIpsListPath({ cluster, namespace, vpc: vpcName, state: "held" }),
      );
    }

    if (!targetVm && !privateIpv4) {
      return { error: "Select a target VM or enter a private IPv4" };
    }
    await associateFloatingIp({
      cluster,
      namespace,
      vpcName,
      targetVm,
      privateIpv4,
      publicIpv4,
    });
    return redirect(
      floatingIpsListPath({ cluster, namespace, vpc: vpcName, state: "associated" }),
    );
  } catch (err) {
    return {
      error: logServerError(
        mode === "reserve" ? "floatingIp.reserve" : "floatingIp.associate",
        err,
        {
          cluster,
          namespace,
          vpcName,
          targetVm,
          privateIpv4,
          publicIpv4,
          mode,
        },
      ),
    };
  }
}

export default function FloatingIpCreatePage({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const { eligible, prefill } = loaderData;
  const navigation = useNavigation();
  const submit = useSubmit();
  const submitting = navigation.state === "submitting";

  useEffect(() => {
    if (actionData && "error" in actionData && actionData.error) {
      notifyActionError(
        prefill.mode === "reserve" ? "Reserve failed" : "Associate failed",
        actionData.error,
      );
    }
  }, [actionData, prefill.mode]);

  const form = useForm({
    initialValues: {
      cluster: prefill.cluster,
      vpcKey:
        prefill.cluster && prefill.namespace && prefill.vpc
          ? `${prefill.cluster}/${prefill.namespace}/${prefill.vpc}`
          : "",
      targetVm: prefill.targetVm,
      privateIpv4: "",
      publicIpv4: prefill.publicIpv4,
      targetMode: (prefill.targetVm ? "vm" : "vm") as "vm" | "ip",
      mode: prefill.mode as "associate" | "reserve",
    },
    validate: {
      cluster: (v) => (!v ? "Required" : null),
      vpcKey: (v) => (!v ? "Required" : null),
      targetVm: (v, values) =>
        values.mode === "associate" && values.targetMode === "vm" && !v
          ? "Select a VM"
          : null,
      privateIpv4: (v, values) =>
        values.mode === "associate" && values.targetMode === "ip" && !v.trim()
          ? "Private IPv4 is required"
          : null,
    },
  });

  const selected = useMemo(() => {
    const key = form.values.vpcKey;
    if (!key) return null;
    return eligible.find((e) => `${e.cluster}/${e.namespace}/${e.name}` === key);
  }, [eligible, form.values.vpcKey]);

  const clusterOptions = useMemo(() => {
    const set = new Set(eligible.map((e) => e.cluster));
    return Array.from(set).sort();
  }, [eligible]);

  const vpcOptions = useMemo(() => {
    return eligible
      .filter((e) => !form.values.cluster || e.cluster === form.values.cluster)
      .map((e) => ({
        value: `${e.cluster}/${e.namespace}/${e.name}`,
        label: `${e.namespace}/${e.name} · ${e.floatingCount} float(s)${
          e.agentStatus ? ` · agent ${e.agentStatus}` : ""
        }`,
      }));
  }, [eligible, form.values.cluster]);

  const vmOptions = useMemo(() => {
    if (!selected) return [];
    return selected.targetVms.map((vm) => ({
      value: vm.name,
      label: vm.allocatedIpv4 ? `${vm.name} (${vm.allocatedIpv4})` : vm.name,
    }));
  }, [selected]);

  const publicOptions = useMemo(() => {
    const held = selected?.heldPublicIps ?? [];
    return held.map((ip) => ({
      value: ip,
      label: `${ip} (held)`,
    }));
  }, [selected]);

  useEffect(() => {
    if (!form.values.cluster && clusterOptions[0]) {
      form.setFieldValue("cluster", clusterOptions[0]);
    }
  }, [clusterOptions]); // oxlint-disable-line react/exhaustive-deps

  useEffect(() => {
    const preferred =
      prefill.namespace && prefill.cluster === form.values.cluster
        ? vpcOptions.find((o) =>
            o.value.startsWith(prefill.cluster + "/" + prefill.namespace + "/"),
          )
        : vpcOptions[0];
    if (!form.values.vpcKey && preferred) {
      form.setFieldValue("vpcKey", preferred.value);
    }
  }, [vpcOptions]); // oxlint-disable-line react/exhaustive-deps

  const onSubmit = form.onSubmit((values) => {
    if (!selected) return;
    const fd = new FormData();
    fd.set("mode", values.mode);
    fd.set("cluster", selected.cluster);
    fd.set("namespace", selected.namespace);
    fd.set("vpcName", selected.name);
    if (values.mode === "associate") {
      if (values.targetMode === "vm") {
        fd.set("targetVm", values.targetVm);
      } else {
        fd.set("privateIpv4", values.privateIpv4.trim());
      }
    }
    if (values.publicIpv4.trim()) {
      fd.set("publicIpv4", values.publicIpv4.trim());
    }
    void submit(fd, { method: "post" });
  });

  const blocked = eligible.length === 0;
  const isReserve = form.values.mode === "reserve";

  return (
    <Stack gap="md" pb={80}>
      <PageHeader
        title={isReserve ? "Reserve floating IP" : "Associate floating IP"}
        description={
          isReserve
            ? "Hold a public Multus address for a VPC without mapping a private target. Associate later when ready."
            : "Map a public Multus address through a router external gateway to a private VM (1:1 DNAT/SNAT)."
        }
      />

      {actionData && "error" in actionData && actionData.error && (
        <Alert
          color="red"
          title={isReserve ? "Reserve failed" : "Associate failed"}
          variant="light"
        >
          {actionData.error}
        </Alert>
      )}

      {blocked && (
        <Alert color="yellow" variant="light" title="No eligible VPCs">
          Floating IPs require a VPC with private IPAM and a shared router with an
          external gateway. Create a VPC, attach a router, enable external, then return
          here.
        </Alert>
      )}

      <form onSubmit={onSubmit}>
        <Stack gap="md">
          <FormSection title="Action">
            <Select
              label="Mode"
              data={[
                {
                  value: "associate",
                  label: "Associate — map public → private now",
                },
                {
                  value: "reserve",
                  label: "Reserve — hold public address only",
                },
              ]}
              disabled={blocked}
              value={form.values.mode}
              onChange={(v) =>
                form.setFieldValue("mode", v === "reserve" ? "reserve" : "associate")
              }
            />
          </FormSection>

          <FormSection title="VPC">
            <Select
              label="Cluster"
              data={clusterOptions}
              searchable
              required
              disabled={blocked}
              {...form.getInputProps("cluster")}
              onChange={(v) => {
                form.setFieldValue("cluster", v ?? "");
                form.setFieldValue("vpcKey", "");
                form.setFieldValue("targetVm", "");
              }}
            />
            <Select
              label="VPC"
              description="Must have a shared router with an external gateway."
              data={vpcOptions}
              searchable
              required
              disabled={blocked}
              {...form.getInputProps("vpcKey")}
              onChange={(v) => {
                form.setFieldValue("vpcKey", v ?? "");
                form.setFieldValue("targetVm", "");
              }}
            />
            {selected && (
              <Text size="xs" c="dimmed">
                Router <Code>{selected.routerName ?? "—"}</Code>
                {selected.publicNetwork ? ` · egress ${selected.publicNetwork}` : ""}
                {selected.cidr ? ` · ${selected.cidr}` : ""} ·{" "}
                <Link to={vpcPath(selected)}>open VPC</Link>
              </Text>
            )}
          </FormSection>

          {!isReserve && (
            <FormSection title="Target">
              <Select
                label="Target mode"
                data={[
                  { value: "vm", label: "VM (from IPAM)" },
                  { value: "ip", label: "Private IPv4" },
                ]}
                disabled={blocked}
                {...form.getInputProps("targetMode")}
              />
              {form.values.targetMode === "vm" ? (
                <Select
                  label="Target VM"
                  description="Private address is taken from kmc IPAM for this VPC attachment."
                  data={vmOptions}
                  searchable
                  required
                  disabled={blocked || !selected}
                  {...form.getInputProps("targetVm")}
                />
              ) : (
                <TextInput
                  label="Private IPv4"
                  description="Must be inside the VPC CIDR."
                  placeholder="10.0.0.50"
                  required
                  disabled={blocked}
                  {...form.getInputProps("privateIpv4")}
                />
              )}
            </FormSection>
          )}

          <FormSection title="Public address">
            {isReserve ? (
              <TextInput
                label="Public IPv4 (optional)"
                description="Leave empty to allocate the next free address from the router’s public Multus pool. The address is held for this VPC until associated or released."
                placeholder="auto"
                disabled={blocked}
                {...form.getInputProps("publicIpv4")}
              />
            ) : (selected?.heldPublicIps.length ?? 0) > 0 ? (
              <Select
                label="Public IPv4"
                description="Pick a held address or clear to allocate a new free address."
                placeholder="Allocate new from pool"
                data={publicOptions}
                searchable
                clearable
                disabled={blocked}
                value={form.values.publicIpv4 || null}
                onChange={(v) => form.setFieldValue("publicIpv4", v ?? "")}
              />
            ) : (
              <TextInput
                label="Public IPv4 (optional)"
                description="Leave empty to allocate the next free address from the router’s public Multus pool."
                placeholder="auto"
                disabled={blocked}
                {...form.getInputProps("publicIpv4")}
              />
            )}
          </FormSection>

          <FormActions>
            <Button
              component={Link}
              to={floatingIpsListPath()}
              variant="default"
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button type="submit" color="teal" loading={submitting} disabled={blocked}>
              {isReserve ? "Reserve" : "Associate"}
            </Button>
          </FormActions>
        </Stack>
      </form>
    </Stack>
  );
}
