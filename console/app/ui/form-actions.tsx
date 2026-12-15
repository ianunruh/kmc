import { Group } from "@mantine/core";
import type { ReactNode } from "react";
import { ConsolePaper } from "./console-paper";

/** Sticky footer actions for full-page create/edit forms. */
export function FormActions({ children }: { children: ReactNode }) {
  return (
    <ConsolePaper
      style={{
        position: "sticky",
        bottom: "calc(var(--app-shell-footer-height, 0px) + 12px)",
        zIndex: 5,
      }}
    >
      <Group justify="flex-end" w="100%" wrap="wrap" gap="sm">
        {children}
      </Group>
    </ConsolePaper>
  );
}
