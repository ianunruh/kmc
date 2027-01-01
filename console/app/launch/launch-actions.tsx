import { Button, Group } from "@mantine/core";
import { IconPlus } from "@tabler/icons-react";
import { devBoxCreatePath } from "~/lib/format";
import { ScopedLink as Link } from "~/shell/scope";

export function LaunchActions() {
  return (
    <Group gap="xs" className="home-create">
      <Button component={Link} to="/vms/create" leftSection={<IconPlus size={16} />}>
        Launch VM
      </Button>
      <Button
        component={Link}
        to={devBoxCreatePath()}
        variant="default"
        leftSection={<IconPlus size={16} />}
      >
        Create Dev Box
      </Button>
    </Group>
  );
}
