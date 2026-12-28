import {
  alpha,
  Checkbox,
  createTheme,
  darken,
  defaultVariantColorsResolver,
  Radio,
  Text,
  type CSSVariablesResolver,
  type MantineColorsTuple,
} from "@mantine/core";

const sans = '"Geist Variable", system-ui, -apple-system, "Segoe UI", sans-serif';

const accent: MantineColorsTuple = [
  "#f5f2ff",
  "#ede8ff",
  "#dcd4ff",
  "#c9bcff",
  "#b39dff",
  "#9575f5",
  "#6644cf",
  "#5837bb",
  "#4f31aa",
  "#3c2387",
];

const gray: MantineColorsTuple = [
  "#f7f7fa",
  "#eeeef4",
  "#e5e5ec",
  "#d8d8e2",
  "#bdbeca",
  "#818290",
  "#595b6b",
  "#414351",
  "#2b2d3b",
  "#1c1c29",
];

const dark: MantineColorsTuple = [
  "#f2f1f8",
  "#d0cfdf",
  "#acaec1",
  "#898ca1",
  "#474858",
  "#333440",
  "#282934",
  "#1d1e27",
  "#181921",
  "#111219",
];

const onPrimary = "var(--mantine-primary-color-contrast)";

export const theme = createTheme({
  primaryColor: "accent",
  primaryShade: { light: 6, dark: 4 },
  autoContrast: true,
  luminanceThreshold: 0.18,
  black: "#0d0d16",
  colors: { accent, gray, dark },
  fontFamily: sans,
  fontFamilyMonospace:
    '"Geist Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  // Resolve the label in CSS so violet and lilac fills can use opposite inks.
  variantColorResolver(input) {
    const resolved = defaultVariantColorsResolver(input);
    return input.variant === "filled" && input.color === input.theme.primaryColor
      ? { ...resolved, color: onPrimary }
      : resolved;
  },
  components: {
    Checkbox: Checkbox.extend({ defaultProps: { iconColor: onPrimary } }),
    Radio: Radio.extend({ defaultProps: { iconColor: onPrimary } }),
    Text: Text.extend({
      classNames: (_, { ff, size }) =>
        (ff === "monospace" || ff === "mono") && (size === "sm" || size === undefined)
          ? { root: "kmc-mono" }
          : {},
    }),
  },
  cursorType: "pointer",
  respectReducedMotion: true,
  defaultRadius: "md",
  radius: { xs: "0.125rem", sm: "0.1875rem", md: "0.3125rem", lg: "0.5rem" },
  headings: {
    fontFamily: sans,
    fontWeight: "650",
    sizes: {
      h2: { fontSize: "var(--kmc-title-size)", lineHeight: "1.25" },
      h3: { fontSize: "var(--kmc-title-size)", lineHeight: "1.25" },
    },
  },
});

export const consoleVariables: CSSVariablesResolver = ({ colors, white }) => {
  const { dark, gray, accent } = colors;
  const common = {
    "--mantine-color-anchor": "var(--mantine-color-accent-text)",
    "--mantine-color-error": "var(--mantine-color-red-text)",
    "--mantine-color-success": "var(--mantine-color-teal-text)",
    "--mantine-color-placeholder": "var(--mantine-color-dimmed)",
    "--mantine-color-disabled-color": "var(--mantine-color-dimmed)",
    "--mantine-color-default-border": "var(--kmc-control-border)",
  };
  const light: Record<string, string> = {
    ...common,
    "--kmc-bg": gray[0],
    "--kmc-chrome": white,
    "--kmc-subtle": gray[1],
    "--kmc-border": gray[3],
    "--kmc-secondary": gray[7],
    "--kmc-control-border": gray[5],
    "--mantine-color-text": gray[9],
    "--mantine-color-dimmed": gray[6],
  };
  const night: Record<string, string> = {
    ...common,
    "--kmc-bg": dark[9],
    "--kmc-chrome": dark[8],
    "--kmc-subtle": dark[6],
    "--kmc-border": "#383946",
    "--kmc-secondary": dark[1],
    "--kmc-control-border": dark[3],
    "--mantine-color-accent-filled-hover": accent[3],
  };

  // A vivid fill needs a separate, higher-contrast ink on pale surfaces.
  for (const [name, shades] of Object.entries(colors)) {
    const prefix = `--mantine-color-${name}`;
    const ink =
      name === "accent"
        ? accent[8]
        : name === "gray"
          ? gray[7]
          : darken(shades[9], name === "yellow" || name === "lime" ? 0.38 : 0.24);
    light[`${prefix}-text`] = ink;
    night[`${prefix}-text`] = name === "gray" || name === "dark" ? dark[1] : shades[3];
    for (const scheme of [light, night]) {
      const tint = scheme === light ? shades[6] : shades[4];
      scheme[`${prefix}-light`] = alpha(tint, 0.1);
      scheme[`${prefix}-light-hover`] = alpha(tint, 0.16);
      scheme[`${prefix}-light-color`] = `var(${prefix}-text)`;
      scheme[`${prefix}-outline`] = `var(${prefix}-text)`;
    }
  }
  return { variables: {}, light, dark: night };
};
