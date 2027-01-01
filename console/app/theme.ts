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

const sans = '"IBM Plex Sans Variable", system-ui, -apple-system, "Segoe UI", sans-serif';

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
      classNames: (_, { ff }) =>
        ff === "monospace" || ff === "mono" ? { root: "kmc-mono" } : {},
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

export const consoleVariables: CSSVariablesResolver = ({ colors }) => {
  const { dark, accent } = colors;
  const common = {
    "--mantine-color-anchor": "var(--mantine-color-accent-text)",
    "--mantine-color-error": "var(--mantine-color-red-text)",
    "--mantine-color-success": "var(--mantine-color-teal-text)",
    "--mantine-color-placeholder": "var(--mantine-color-dimmed)",
    "--mantine-color-disabled-color": "var(--mantine-color-dimmed)",
    "--mantine-color-default-border": "var(--kmc-control-border)",
  };
  // Pair light and dark colors here. Component CSS owns geometry and gradient stops.
  const surfaces = {
    "--kmc-bg": ["#f0f0fb", dark[9]],
    "--kmc-bg-glow": ["#ded7ff", "#201d34"],
    "--kmc-bg-sky": ["#dfeefa", "#172334"],
    "--kmc-bg-start": ["#f4f4ff", "#151621"],
    "--kmc-bg-middle": ["#eeeefb", dark[9]],
    "--kmc-bg-end": ["#e4e4f8", "#161624"],
    "--kmc-chrome": ["#fcfbff", dark[8]],
    "--kmc-chrome-border": ["#cbc8e4", "var(--kmc-border)"],
    "--kmc-sidebar-start": ["#eeebff", "#201f30"],
    "--kmc-sidebar-middle": ["#e8e6fa", dark[8]],
    "--kmc-sidebar-end": ["#dfdef3", "#171722"],
    "--kmc-subtle": ["#eeecfa", dark[6]],
    "--kmc-border": ["#d4d1e8", "#383946"],
    "--kmc-secondary": ["#423c61", dark[1]],
    "--kmc-control-border": ["#7e7896", dark[3]],

    "--kmc-header-shadow": ["0 2px 8px #2b16670a", "none"],
    "--kmc-panel-shadow": [
      "inset 0 1px 0 #fff, 0 2px 3px #2b166710, 0 8px 20px -7px #39237720",
      "none",
    ],
    "--kmc-nav-active-bg": ["var(--kmc-panel)", "var(--kmc-accent-soft)"],
    "--kmc-nav-active-shadow": [
      "inset 3px 0 #7150e5, 0 0 0 1px #d7cff4, 0 2px 4px #31266c13",
      "inset 3px 0 var(--kmc-signal)",
    ],
    "--kmc-control-highlight": ["#ffffff20", "#ffffff17"],
    "--kmc-control-shade": ["#0e042610", "#0e04260a"],
    "--kmc-button-shadow": [
      "inset 0 1px 0 #ffffff45, inset 0 -1px 0 #00000030, 0 2px 4px #3c1b9d26",
      "inset 0 1px 0 #ffffff30, inset 0 -1px 0 #00000024",
    ],
    "--kmc-segment-shadow": ["var(--kmc-button-shadow)", "none"],

    "--kmc-shortcut-dot": ["#c9c0ea", "var(--kmc-border)"],
    "--kmc-shortcut-violet": ["#ede7ff", "#b39dff1a"],
    "--kmc-shortcut-mint": ["#e2f8f3", "#49cdb619"],
    "--kmc-shortcut-peach": ["#fff0df", "#ffab7517"],
    "--kmc-shortcut-filter": ["drop-shadow(0 5px 3px #28136014)", "none"],
    "--kmc-map-header-start": ["#eeeaff", "#29263d"],
    "--kmc-map-header-end": ["#faf9ff", "#1e1f29"],
    "--kmc-map-dot": ["#c6c4e4", "#b39dff33"],
    "--kmc-map-land": ["#dfdef9", "var(--kmc-subtle)"],
    "--kmc-map-outline": ["#9d96c9", dark[3]],
  } satisfies Record<string, [light: string, dark: string]>;

  const light: Record<string, string> = {
    ...common,
    "--mantine-color-text": "#222039",
    "--mantine-color-bright": "#1d153b",
    "--mantine-color-dimmed": "#605c7b",
    "--mantine-color-accent-filled": "#623bd5",
    "--mantine-color-gray-1": "var(--kmc-subtle)",
    "--mantine-color-gray-7": "var(--kmc-secondary)",
  };
  const night: Record<string, string> = {
    ...common,
    "--mantine-color-accent-filled-hover": accent[3],
  };
  for (const [key, [dayValue, nightValue]] of Object.entries(surfaces)) {
    light[key] = dayValue;
    night[key] = nightValue;
  }

  // A vivid fill needs a separate, higher-contrast ink on pale surfaces.
  for (const [name, shades] of Object.entries(colors)) {
    const prefix = `--mantine-color-${name}`;
    const ink =
      name === "accent"
        ? "#5030b6"
        : name === "gray"
          ? light["--kmc-secondary"]
          : darken(shades[9], name === "yellow" || name === "lime" ? 0.38 : 0.27);
    light[`${prefix}-text`] = ink;
    night[`${prefix}-text`] = name === "gray" || name === "dark" ? dark[1] : shades[3];
    for (const scheme of [light, night]) {
      const tint = scheme[`${prefix}-filled`] ?? shades[scheme === light ? 6 : 4];
      scheme[`${prefix}-light`] = alpha(tint, 0.1);
      scheme[`${prefix}-light-hover`] = alpha(tint, 0.16);
      scheme[`${prefix}-light-color`] = `var(${prefix}-text)`;
      scheme[`${prefix}-outline`] = `var(${prefix}-text)`;
    }
  }
  return { variables: {}, light, dark: night };
};
