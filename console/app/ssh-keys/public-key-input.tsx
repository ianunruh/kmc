import { Button, FileButton, Stack, Textarea } from "@mantine/core";
import { useState } from "react";

export function PublicKeyInput({
  label,
  description,
  value,
  onChange,
  required,
}: {
  label: string;
  description?: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
}) {
  const [error, setError] = useState("");
  const update = (input: string, fromFile = false) => {
    // Reject private blocks locally before they can enter a form submission.
    const text = input.trim();
    if (
      /PRIVATE KEY|[\r\n]/i.test(text) ||
      (fromFile && !/^(ssh-|ecdsa-|sk-)[\w@.-]+\s+[A-Za-z0-9+/]+=*(?:\s|$)/.test(text))
    ) {
      setError("Choose the single public key line from the .pub file.");
      onChange("");
      return;
    }
    setError("");
    onChange(input);
  };
  return (
    <Stack gap={4} align="flex-start">
      <Textarea
        label={label}
        description={description}
        placeholder="ssh-ed25519 AAAA…"
        w="100%"
        minRows={2}
        value={value}
        autoComplete="off"
        spellCheck={false}
        required={required}
        error={error || undefined}
        onChange={(event) => update(event.currentTarget.value)}
      />
      <FileButton
        accept=".pub"
        onChange={(file) => {
          if (!file) return;
          onChange("");
          if (file.size > 16384) return setError("Choose a public key file under 16 KB.");
          void file
            .text()
            .then((text) => update(text.trim(), true))
            .catch(() => setError("Could not read the public key."));
        }}
      >
        {(props) => (
          <Button {...props} type="button" size="xs" variant="subtle">
            Choose .pub file
          </Button>
        )}
      </FileButton>
    </Stack>
  );
}
