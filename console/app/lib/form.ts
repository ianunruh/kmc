function requireText(name: string, value: FormDataEntryValue): string {
  if (typeof value !== "string") {
    throw new Response(`Expected text for ${name}`, { status: 400 });
  }
  return value;
}

/** Apply defaults only to absent fields. An empty string is a submitted value. */
export function formText(form: FormData, name: string, fallback = ""): string {
  return requireText(name, form.get(name) ?? fallback);
}

export function formTexts(form: FormData, name: string): string[] {
  return form.getAll(name).map((value) => requireText(name, value));
}
