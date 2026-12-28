import {
  ActionIcon,
  Alert,
  Button,
  Group,
  Stack,
  Text,
  TextInput,
  Tooltip,
} from "@mantine/core";
import { useReducedMotion } from "@mantine/hooks";
import {
  IconAdjustmentsHorizontal,
  IconChevronDown,
  IconCpu,
  IconDice,
  IconKey,
  IconPlus,
  IconServer,
} from "@tabler/icons-react";
import type { FormEventHandler, ReactNode } from "react";
import { useNavigation } from "react-router";
import { ConsolePaper, PageHeader } from "~/ui";
import { suggestDevBoxName } from "~/devboxes/names";
import { SshAccess, type LaunchKey } from "./ssh-access";
import "./launch.css";

export function MachineName({
  value,
  onChange,
  error,
  plural = false,
}: {
  value: string;
  onChange: (name: string) => void;
  error?: ReactNode;
  plural?: boolean;
}) {
  return (
    <TextInput
      label={plural ? "Base name" : "Name"}
      required
      autoComplete="off"
      value={value}
      error={error}
      onChange={(e) => onChange(e.currentTarget.value)}
      placeholder="amber-fox-3"
      rightSection={
        <Tooltip label="Suggest another name">
          <ActionIcon
            type="button"
            variant="subtle"
            aria-label="Suggest another name"
            onClick={() => onChange(suggestDevBoxName())}
          >
            <IconDice size={16} />
          </ActionIcon>
        </Tooltip>
      }
    />
  );
}

function LaunchSection({
  title,
  icon: Icon,
  children,
}: {
  title: string;
  icon: typeof IconServer;
  children: ReactNode;
}) {
  return (
    <ConsolePaper>
      <Stack gap="sm">
        <Group gap="xs">
          <Icon size={18} className="launch-icon" />
          <Text component="h3" className="kmc-section-title">
            {title}
          </Text>
        </Group>
        {children}
      </Stack>
    </ConsolePaper>
  );
}

export function LaunchPage({
  title,
  description,
  maxWidth = "70rem",
  submitLabel,
  access,
  children,
  resources,
  customize,
  customizeDescription = "Placement, compute, storage and more",
  summary,
  after,
  blocker,
  error,
  onSubmit,
}: {
  title: string;
  description: string;
  maxWidth?: string;
  submitLabel: string;
  access: LaunchKey;
  children: ReactNode;
  resources?: ReactNode;
  customize: ReactNode;
  customizeDescription?: string;
  summary: Array<[string, string]>;
  after: string;
  blocker?: string;
  error?: string;
  onSubmit: FormEventHandler<HTMLFormElement>;
}) {
  const submitting = useNavigation().state === "submitting";
  const reducedMotion = useReducedMotion();
  const missing =
    blocker || (!access.label ? "Choose a public key to continue." : undefined);
  const rows = [...summary, ["SSH", access.label || "Choose a key"]];
  if (access.account.login) rows.push(["Owner", "@" + access.account.login]);
  return (
    <Stack gap="md" className="launch-page" w="100%" maw={maxWidth}>
      <PageHeader title={title} description={description} />
      {error && (
        <Alert color="red" role="alert">
          {error}
        </Alert>
      )}
      <form
        className="launch-grid"
        onSubmit={(e) => {
          if (missing || submitting) e.preventDefault();
          else onSubmit(e);
        }}
        onInvalidCapture={(e) => {
          const details = (e.target as HTMLElement).closest("details");
          if (details) details.open = true;
        }}
      >
        <Stack gap="md" miw={0}>
          <LaunchSection title="Basics" icon={IconServer}>
            {children}
          </LaunchSection>
          {resources && (
            <LaunchSection title="Resources" icon={IconCpu}>
              {resources}
            </LaunchSection>
          )}
          <LaunchSection title="SSH access" icon={IconKey}>
            <SshAccess access={access} />
          </LaunchSection>
          <ConsolePaper p={0}>
            <details
              className="launch-custom"
              onToggle={({ currentTarget }) => {
                if (!currentTarget.open) return;
                currentTarget.scrollIntoView({
                  block: "start",
                  behavior: reducedMotion ? "instant" : "smooth",
                });
              }}
            >
              <summary>
                <IconAdjustmentsHorizontal size={18} className="launch-icon" />
                <div>
                  <Text className="kmc-section-title">Customize</Text>
                  <Text size="xs" c="dimmed">
                    {customizeDescription}
                  </Text>
                </div>
                <IconChevronDown size={18} className="launch-chevron" />
              </summary>
              <Stack gap="md" p="var(--panel-gutter)" pt={0}>
                {customize}
              </Stack>
            </details>
          </ConsolePaper>
        </Stack>
        <aside className="launch-summary">
          <ConsolePaper>
            <Stack gap="md">
              <Text component="h3" className="kmc-section-title">
                Launch summary
              </Text>
              <dl>
                {rows.map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
              <Text size="sm" c={missing ? "yellow.4" : "dimmed"} role="status">
                {missing || after}
              </Text>
              <Button
                type="submit"
                fullWidth
                loading={submitting}
                disabled={!!missing}
                leftSection={<IconPlus size={16} />}
              >
                {submitLabel}
              </Button>
            </Stack>
          </ConsolePaper>
        </aside>
      </form>
    </Stack>
  );
}
