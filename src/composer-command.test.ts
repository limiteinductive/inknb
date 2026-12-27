import { expect, test } from "vitest";
import { clearCommands, matchCommand } from "./composer-command";

test.each(["/clear", "\\clear"])("recognizes %s only as a standalone chat command", (name) => {
  expect(matchCommand("  " + name + "\n", clearCommands)).toEqual({ name, complete: true });
  for (const text of [name + " now", "Explain " + name, name + "ed", name + "\nmore"]) {
    expect(matchCommand(text, clearCommands)).toBeNull();
  }
  expect(matchCommand(name)).toBeNull();
});

test.each(["/cl", "\\cl"])("keeps the typed prefix when completing %s", (prefix) => {
  expect(matchCommand(prefix, clearCommands)).toEqual({ name: prefix + "ear", complete: false });
  expect(matchCommand(" ", clearCommands)).toBeNull();
});
