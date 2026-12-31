import { ActionIcon, Tooltip } from "@mantine/core";
import { IconPlayerPause, IconRefresh } from "@tabler/icons-react";
import { useRefresh } from "~/lib/refresh";

export function RefreshControl() {
  const { enabled, setEnabled, intervalSec, refreshNow } = useRefresh();
  const running = enabled && intervalSec > 0;
  const description = !intervalSec
    ? "This page does not refresh automatically."
    : running
      ? `Pause auto-refresh (every ${intervalSec}s while visible)`
      : `Refresh now and every ${intervalSec}s while visible`;
  const Icon = running ? IconPlayerPause : IconRefresh;

  return (
    <Tooltip
      label={description}
      position="bottom-end"
      events={{ hover: true, focus: true, touch: false }}
      withArrow
    >
      <ActionIcon
        aria-label="Auto-refresh"
        aria-description={description}
        aria-pressed={running}
        disabled={!intervalSec}
        variant={running ? "light" : "default"}
        size={32}
        onClick={() => {
          setEnabled(!enabled);
          if (!enabled) refreshNow();
        }}
      >
        <Icon size={18} stroke={1.8} aria-hidden />
      </ActionIcon>
    </Tooltip>
  );
}
