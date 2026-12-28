import {
  SegmentedControl,
  Tooltip,
  VisuallyHidden,
  useMantineColorScheme,
  type MantineColorScheme,
} from "@mantine/core";
import { useMounted } from "@mantine/hooks";
import { IconDeviceDesktop, IconMoon, IconSun } from "@tabler/icons-react";

const options = [
  { value: "light", label: "Light", icon: IconSun },
  { value: "dark", label: "Dark", icon: IconMoon },
  { value: "auto", label: "System", icon: IconDeviceDesktop },
] as const;

export function ThemeSelector() {
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  // Leave the options unselected until we know the stored browser preference.
  const mounted = useMounted();
  return (
    <SegmentedControl<MantineColorScheme | "">
      aria-label="Theme"
      className="kmc-theme-selector"
      value={mounted ? colorScheme : ""}
      onChange={(value) => {
        if (value) setColorScheme(value);
      }}
      withItemsBorders={false}
      transitionDuration={0}
      data={options.map(({ value, label, icon: Icon }) => ({
        value,
        label: (
          <Tooltip label={value === "auto" ? "Use system theme" : `${label} theme`}>
            <span>
              <Icon size={16} stroke={1.8} aria-hidden />
              <VisuallyHidden>{label}</VisuallyHidden>
            </span>
          </Tooltip>
        ),
      }))}
    />
  );
}
