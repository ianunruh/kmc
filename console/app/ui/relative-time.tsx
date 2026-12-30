import { HoverCard } from "@mantine/core";
import { formatRelativeTime, parseTimestamp } from "~/lib/time";
import { useClock, useTimeZone } from "~/lib/time-zone";

export function RelativeTime({
  value,
  age = false,
}: {
  value: string | Date | number | null | undefined;
  age?: boolean;
}) {
  const { formats } = useTimeZone();
  const date = parseTimestamp(value);
  const label = useClock((now) =>
    date ? formatRelativeTime(date.getTime(), now, age) : "—",
  );
  if (!date) return "—";
  const absolute = formats.absolute.format(date);
  return (
    <HoverCard
      role="tooltip"
      events={{ touch: true }}
      position="top"
      shadow="md"
      openDelay={150}
      interactive
      withArrow
    >
      <HoverCard.Target>
        <time className="kmc-relative-time" dateTime={date.toISOString()} tabIndex={0}>
          {label}
        </time>
      </HoverCard.Target>
      <HoverCard.Dropdown py={6} px="sm" fz="sm">
        {absolute}
      </HoverCard.Dropdown>
    </HoverCard>
  );
}
