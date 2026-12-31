import {
  ActionIcon,
  isMantineColorScheme,
  Menu,
  useMantineColorScheme,
} from "@mantine/core";
import { IconCheck, IconDeviceDesktop, IconMoon, IconSun } from "@tabler/icons-react";

const options = [
  { value: "light", label: "Light", icon: IconSun },
  { value: "dark", label: "Dark", icon: IconMoon },
  { value: "auto", label: "System", icon: IconDeviceDesktop },
] as const;

export function ThemeSelector() {
  const { colorScheme, setColorScheme } = useMantineColorScheme();

  return (
    <Menu
      position="bottom-end"
      shadow="md"
      width={180}
      checkIcon={<IconCheck size={15} />}
    >
      <Menu.Target>
        <ActionIcon
          className="kmc-theme-selector"
          aria-label="Choose theme"
          title="Choose theme"
          variant="default"
          size={32}
        >
          <IconSun className="mantine-dark-hidden" size={18} stroke={1.8} aria-hidden />
          <IconMoon className="mantine-light-hidden" size={18} stroke={1.8} aria-hidden />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>Theme</Menu.Label>
        <Menu.RadioGroup
          value={colorScheme}
          onChange={(value) => {
            if (isMantineColorScheme(value)) setColorScheme(value);
          }}
        >
          {options.map(({ value, label, icon: Icon }) => (
            <Menu.RadioItem
              key={value}
              value={value}
              closeMenuOnClick
              rightSection={<Icon size={16} stroke={1.8} aria-hidden />}
            >
              {label}
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      </Menu.Dropdown>
    </Menu>
  );
}
