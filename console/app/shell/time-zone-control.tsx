import { Button, Menu, Text } from "@mantine/core";
import { IconChevronDown, IconWorld } from "@tabler/icons-react";
import { clockFormat, timeZoneOptions } from "~/lib/time";
import { useClock, useTimeZone } from "~/lib/time-zone";

function ZoneChoices({ now }: { now: number }) {
  const { timeZone, setTimeZone } = useTimeZone();
  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <Menu.RadioGroup value={timeZone} onChange={setTimeZone}>
      {timeZoneOptions(localZone, timeZone).map(({ value, label, browser }) => (
        <Menu.RadioItem
          key={value}
          value={value}
          closeMenuOnClick
          title={value}
          rightSection={
            <Text size="xs" ff="monospace" c="dimmed">
              {clockFormat(value).format(now)}
            </Text>
          }
        >
          {label}
          {browser && (
            <Text span size="xs" c="dimmed">
              {" "}
              (browser)
            </Text>
          )}
        </Menu.RadioItem>
      ))}
    </Menu.RadioGroup>
  );
}

export function TimeZoneControl() {
  const { timeZone, formats } = useTimeZone();
  const now = useClock((ms) => Math.floor(ms / 60000) * 60000);
  const shortName = formats.sample
    .formatToParts(now)
    .find((p) => p.type === "timeZoneName")?.value;
  return (
    <Menu position="bottom-end" shadow="md" width={288}>
      <Menu.Target>
        <Button
          variant="default"
          className="kmc-time-zone"
          size="xs"
          h={32}
          aria-label={`Choose timezone. Current timezone: ${timeZone}`}
          title={`Timezone: ${timeZone}`}
        >
          <IconWorld size={17} stroke={1.8} />
          <span>{shortName}</span>
          <IconChevronDown size={13} />
        </Button>
      </Menu.Target>
      <Menu.Dropdown mah="min(36rem, calc(100dvh - 80px))" style={{ overflowY: "auto" }}>
        <Menu.Label>Timezone for this session</Menu.Label>
        <ZoneChoices now={now} />
      </Menu.Dropdown>
    </Menu>
  );
}
