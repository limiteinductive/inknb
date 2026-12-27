export const clearCommands = ["/clear", "\\clear"] as const;

export function matchCommand(text: string, names?: readonly string[]) {
  const input = text.trim();
  if (!input || !names) return null;
  if (names.includes(input)) return { name: input, complete: true };
  const name = names.find((candidate) => candidate.startsWith(input));
  return name ? { name, complete: false } : null;
}
