import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import test from "node:test";
import {
  alpha,
  DEFAULT_THEME,
  defaultCssVariablesResolver,
  luminance,
  MantineProvider,
  mergeMantineTheme,
  toRgba,
} from "@mantine/core";
import { parse } from "postcss";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NamespaceCapacityPanel } from "~/namespaces/capacity-panel";
import { mapResourceQuota } from "~/namespaces/quota";
import { consoleVariables, theme } from "~/theme";

const resolved = mergeMantineTheme(DEFAULT_THEME, theme);
const defaults = defaultCssVariablesResolver(resolved);
const overrides = consoleVariables(resolved);

function variablesFor(mode: "light" | "dark"): Record<string, string> {
  return {
    ...defaults.variables,
    ...overrides.variables,
    ...defaults[mode],
    ...overrides[mode],
  };
}

// Check both Mantine tokens (e.g. --mantine-radius-lg) and component CSS
// (e.g. --sc-radius), since either can change a control's shape on toggle.
void test("light and dark share component geometry and typography", () => {
  const geometry =
    /(?:^|-)(?:radius|spacing|gap|padding|margin|size|width|height|font|line-height|letter-spacing)(?:-|$)/;
  const differences: string[] = [];
  const light = variablesFor("light");
  const dark = variablesFor("dark");
  for (const key of Object.keys({ ...light, ...dark })) {
    if (geometry.test(key) && light[key] !== dark[key]) differences.push(key);
  }
  for (const file of globSync("app/**/*.css")) {
    const css = parse(readFileSync(file, "utf8"), { from: file });
    css.walkRules(/data-mantine-color-scheme/, (rule) => {
      rule.walkDecls(geometry, ({ prop }) => {
        differences.push(`${file} ${rule.selector} ${prop}`);
      });
    });
  }
  assert.deepEqual(
    differences,
    [],
    "Keep layout and typography shared across color schemes",
  );
});

// Composite translucent labels over the surrounding panel.
function over(tint: string, surface: string) {
  const fg = toRgba(tint);
  const bg = toRgba(surface);
  const mix = (key: "r" | "g" | "b") => Math.round(fg[key] * fg.a + bg[key] * (1 - fg.a));
  return `rgb(${mix("r")}, ${mix("g")}, ${mix("b")})`;
}

// Read the colors Mantine actually applies to the four quota levels.
function quotaFills() {
  const hard = { cpu: "100", memory: "100", storage: "100", pods: "100" };
  const used = { cpu: "25", memory: "70", storage: "85", pods: "100" };
  const quota = mapResourceQuota({ status: { hard, used } }, true);
  const panel = createElement(NamespaceCapacityPanel, { quotas: [quota] });
  const html = renderToStaticMarkup(createElement(MantineProvider, { theme }, panel));
  const fills = Array.from(
    html.matchAll(/--progress-section-color:([^;"]+)/g),
    (m) => m[1],
  );
  assert.equal(fills.length, 4);
  return fills;
}

for (const mode of ["light", "dark"] as const) {
  void test(`${mode} theme keeps text, tinted labels and controls legible`, () => {
    const variables = variablesFor(mode);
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
    for (const fill of [primary.background, primary.hover]) {
      check(primary.color, fill);
      check(primary.color, over(variables["--kmc-control-highlight"], color(fill)));
      check(primary.color, over(variables["--kmc-control-shade"], color(fill)));
    }
    for (const tone of ["violet", "mint", "peach"]) {
      const tint = over(
        variables[`--kmc-shortcut-${tone}`],
        color("var(--mantine-color-body)"),
      );
      check("var(--mantine-color-text)", tint);
      check("var(--mantine-color-accent-text)", tint);
    }
    check("var(--mantine-color-disabled-color)", "var(--mantine-color-disabled)");

    // Mantine Progress uses different tracks in each scheme.
    const track =
      mode === "light" ? "var(--mantine-color-gray-2)" : "var(--mantine-color-dark-4)";
    for (const fill of quotaFills()) check(fill, track, 3);

    const land = "var(--kmc-map-land)";
    check("var(--kmc-control-border)", land, 3);
    check("var(--mantine-color-dimmed)", land, 3);
    for (const name of Object.keys(resolved.colors)) {
      const ink = color(`var(--mantine-color-${name}-text)`);
      check(ink, land, 3);
      // Status badges tint the panel with 8% of their foreground color.
      check(ink, over(alpha(ink, 0.08), color("var(--mantine-color-body)")));
    }

    for (const surface of [
      "--kmc-bg",
      "--kmc-chrome",
      "--mantine-color-body",
      "--kmc-subtle",
      "--kmc-bg-glow",
      "--kmc-bg-sky",
      "--kmc-bg-start",
      "--kmc-bg-middle",
      "--kmc-bg-end",
      "--kmc-sidebar-start",
      "--kmc-sidebar-middle",
      "--kmc-sidebar-end",
      "--kmc-map-header-start",
      "--kmc-map-header-end",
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
