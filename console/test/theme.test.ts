import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_THEME,
  defaultCssVariablesResolver,
  luminance,
  mergeMantineTheme,
  toRgba,
} from "@mantine/core";
import { consoleVariables, theme } from "~/theme";

const resolved = mergeMantineTheme(DEFAULT_THEME, theme);
const defaults = defaultCssVariablesResolver(resolved);
const overrides = consoleVariables(resolved);

// Mantine's light variants are translucent on top of the surrounding panel.
function over(tint: string, surface: string) {
  const fg = toRgba(tint);
  const bg = toRgba(surface);
  const mix = (key: "r" | "g" | "b") => Math.round(fg[key] * fg.a + bg[key] * (1 - fg.a));
  return `rgb(${mix("r")}, ${mix("g")}, ${mix("b")})`;
}

for (const mode of ["light", "dark"] as const) {
  void test(`${mode} theme keeps text, tinted labels and controls legible`, () => {
    const variables: Record<string, string> = {
      ...defaults.variables,
      ...overrides.variables,
      ...defaults[mode],
      ...overrides[mode],
    };
    function color(value: string): string {
      return value.startsWith("var(") ? color(variables[value.slice(4, -1)]) : value;
    }
    function check(foreground: string, background: string, minimum = 4.5) {
      const a = luminance(color(foreground));
      const b = luminance(color(background));
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      assert.ok(ratio >= minimum, `${foreground} on ${background} has contrast ${ratio}`);
    }

    const primary = resolved.variantColorResolver({
      theme: resolved,
      color: resolved.primaryColor,
      variant: "filled",
    });
    check(primary.color, primary.background);
    check(primary.color, primary.hover);
    check("var(--mantine-color-disabled-color)", "var(--mantine-color-disabled)");

    for (const surface of [
      "--kmc-bg",
      "--kmc-chrome",
      "--mantine-color-body",
      "--kmc-subtle",
      ...(mode === "light" ? ["--kmc-bg-glow", "--kmc-sidebar-end"] : []),
    ]) {
      const background = color(variables[surface]);
      check("var(--mantine-color-bright)", background);
      check("var(--mantine-color-text)", background);
      check("var(--mantine-color-dimmed)", background);
      check("var(--kmc-secondary)", background);
      check("var(--kmc-control-border)", background, 3);
      check(primary.background, background, 3);
      for (const name of Object.keys(resolved.colors)) {
        const prefix = `--mantine-color-${name}`;
        check(`var(${prefix}-text)`, background);
        for (const variant of ["light", "light-hover"]) {
          check(
            `var(${prefix}-light-color)`,
            over(variables[`${prefix}-${variant}`], background),
          );
        }
      }
    }
  });
}
