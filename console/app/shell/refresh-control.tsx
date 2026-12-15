import { ActionIcon, Group, Switch, Tooltip } from "@mantine/core";
import { IconRefresh } from "@tabler/icons-react";
import { useRefresh } from "~/lib/refresh";

export function RefreshControl() {
  const { enabled, setEnabled, intervalSec, refreshNow, isRefreshing } = useRefresh();

  return (
    <Group gap="sm" wrap="nowrap">
      <Tooltip label={`Refresh every ${intervalSec} seconds`}>
        <Switch
          className="kmc-refresh-switch"
          size="xs"
          label={
            <>
              Auto<span>-refresh</span>
            </>
          }
          labelPosition="left"
          checked={enabled}
          onChange={(e) => setEnabled(e.currentTarget.checked)}
          aria-label={`Auto-refresh every ${intervalSec}s`}
        />
      </Tooltip>
      <Tooltip label="Refresh now">
        <ActionIcon
          variant="default"
          size={32}
          onClick={refreshNow}
          loading={isRefreshing}
          aria-label="Refresh now"
        >
          <IconRefresh size={16} />
        </ActionIcon>
      </Tooltip>
    </Group>
  );
}
