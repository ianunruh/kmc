import { Tooltip, UnstyledButton } from "@mantine/core";
import { IconStar, IconStarFilled } from "@tabler/icons-react";
import { createContext, useContext } from "react";

export const PinsContext = createContext<{
  pins: string[];
  toggle: (to: string) => void;
} | null>(null);

export function PinButton({ to, label }: { to: string; label: string }) {
  const context = useContext(PinsContext);
  if (!context) return null;
  const pinned = context.pins.includes(to);
  const title = (pinned ? "Unpin " : "Pin ") + label;
  const Icon = pinned ? IconStarFilled : IconStar;
  return (
    <Tooltip label={title} openDelay={350}>
      <UnstyledButton
        className="kmc-pin"
        aria-label={title}
        aria-pressed={pinned}
        onClick={() => context.toggle(to)}
      >
        <Icon size={16} />
      </UnstyledButton>
    </Tooltip>
  );
}
