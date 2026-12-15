import { Paper, type PaperProps } from "@mantine/core";
import type { ReactNode } from "react";

export function ConsolePaper({
  children,
  ...props
}: PaperProps & { children: ReactNode }) {
  return (
    <Paper className="kmc-panel" radius="lg" {...props}>
      {children}
    </Paper>
  );
}
