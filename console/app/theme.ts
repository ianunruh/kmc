import {
  alpha,
  createTheme,
  Text,
  type CSSVariablesResolver,
  type MantineColorsTuple,
} from "@mantine/core";

const sans = '"Geist Variable", system-ui, -apple-system, "Segoe UI", sans-serif';

const accent: MantineColorsTuple = [
  "#f0efff",
  "#e3e0ff",
  "#d4cfff",
  "#c7c0ff",
  "#b7afff",
  "#aaa0ff",
  "#a194ff",
  "#9485fa",
  "#7161dc",
  "#5245ad",
];

const dark: MantineColorsTuple = [
  "#eeeff6",
  "#c1c4d3",
  "#9da2b6",
  "#878da3",
  "#393c4b",
  "#292c39",
  "#20222e",
  "#191b25",
  "#141620",
  "#101119",
];

export const theme = createTheme({
  primaryColor: "accent",
  primaryShade: 6,
  autoContrast: true,
  luminanceThreshold: 0.18,
  colors: { accent, dark },
  fontFamily: sans,
  fontFamilyMonospace:
    '"Geist Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  components: {
    Text: Text.extend({
      classNames: (_, { ff, size }) =>
        (ff === "monospace" || ff === "mono") && (size === "sm" || size === undefined)
          ? { root: "kmc-mono" }
          : {},
    }),
  },
  cursorType: "pointer",
  defaultRadius: "md",
  radius: { sm: "0.375rem", md: "0.5rem", lg: "0.75rem" },
  headings: {
    fontFamily: sans,
    fontWeight: "650",
    sizes: {
      h2: { fontSize: "var(--kmc-title-size)", lineHeight: "1.25" },
      h3: { fontSize: "var(--kmc-title-size)", lineHeight: "1.25" },
    },
  },
});

// Give light buttons, badges, and alerts a tint of their semantic color on dark panels.
export const consoleVariables: CSSVariablesResolver = ({ colors }) => {
  const dark: Record<string, string> = {};
  for (const [name, shades] of Object.entries(colors)) {
    const prefix = `--mantine-color-${name}-light`;
    dark[prefix] = alpha(shades[4], 0.12);
    dark[`${prefix}-hover`] = alpha(shades[4], 0.19);
    dark[`${prefix}-color`] = shades[3];
  }
  return { variables: {}, light: {}, dark };
};
