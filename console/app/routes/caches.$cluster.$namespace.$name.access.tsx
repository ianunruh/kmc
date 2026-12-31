import { Alert, Button, SimpleGrid, Stack, Text } from "@mantine/core";
import { data, useFetcher } from "react-router";
import type { Route } from "./+types/caches.$cluster.$namespace.$name.access";
import { getCachePassword } from "~/caches/caches.server";
import { useCache } from "~/caches/use-cache";
import { formText } from "~/lib/form";
import { formatError } from "~/lib/errors";
import {
  CopyableBlock,
  CopyableValue,
  DetailField,
  DetailSection,
  RevealableValue,
} from "~/ui";

export async function action({ params, request }: Route.ActionArgs) {
  const form = await request.formData();
  const uid = formText(form, "uid");
  try {
    const password = await getCachePassword(params, uid);
    return data({ password, uid }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return { error: formatError(error) };
  }
}

export default function CacheAccess() {
  const c = useCache();
  const fetcher = useFetcher<typeof action>();
  const result = fetcher.data;
  return (
    <Stack gap="md">
      <DetailSection title="Connection">
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <DetailField label="Host" value={<CopyableValue value={c.host} />} />
          <DetailField label="Port" value={c.port} />
          <DetailField label="TLS" value={c.tls ? "Enabled" : "Disabled"} />
          <DetailField
            label="Password secret"
            value={
              c.secret ? (
                <CopyableValue
                  value={[c.secret.name, c.secret.key].filter(Boolean).join(" / ")}
                />
              ) : c.anonymous ? (
                "Anonymous access"
              ) : (
                "Check the deployment configuration"
              )
            }
          />
        </SimpleGrid>
      </DetailSection>
      {c.generatedPassword && (
        <DetailSection title="Password">
          {result && "password" in result && result.uid === c.uid ? (
            <RevealableValue value={result.password} />
          ) : (
            <fetcher.Form method="post">
              <input type="hidden" name="uid" value={c.uid} />
              <Button variant="default" type="submit" loading={fetcher.state !== "idle"}>
                Load password
              </Button>
            </fetcher.Form>
          )}
          {result && "error" in result && (
            <Alert mt="sm" color="orange">
              {result.error}
            </Alert>
          )}
        </DetailSection>
      )}
      <DetailSection title="Test from a client pod">
        <Stack gap="sm">
          <Text size="sm">
            Run in the cache namespace.
            {!c.anonymous &&
              " Set VALKEYCLI_AUTH from the application’s password secret first."}
          </Text>
          <CopyableBlock
            value={`valkey-cli ${c.tls ? "--tls " : ""}-h ${c.host} -p ${c.port} PING`}
          />
        </Stack>
      </DetailSection>
    </Stack>
  );
}
