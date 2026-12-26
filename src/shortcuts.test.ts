import { expect, test, vi } from "vitest";
import { defaultPreferences } from "./domain";
import { ShortcutResolver } from "./shortcuts";

function press(code: string, key: string, modifiers: Partial<KeyboardEvent> = {}): string | null {
  let command: string | null = null;
  new ShortcutResolver().handle(
    {
      code,
      key,
      ctrlKey: false,
      altKey: false,
      metaKey: true,
      shiftKey: false,
      repeat: false,
      defaultPrevented: false,
      isComposing: false,
      target: null,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      ...modifiers,
    } as unknown as KeyboardEvent,
    defaultPreferences,
    "application",
    (identity) => {
      command = identity;
    },
  );
  return command;
}

test("follows the typed letter on a rearranged keyboard", () => {
  vi.stubGlobal("Element", class {});
  vi.stubGlobal("navigator", { platform: "MacIntel" });
  expect(press("KeyN", "k")).toBe("project-search");
  expect(press("KeyJ", "n")).toBe("new");
  expect(press("KeyR", "p")).toBe("project-search");
  expect(press("KeyR", "P", { shiftKey: true })).toBe("commands");
  expect(press("KeyP", ";")).toBeNull();
  expect(press("KeyR", "π", { altKey: true })).toBe("preview");
  vi.unstubAllGlobals();
});

test("keeps physical positions for letters outside the Latin alphabet", () => {
  vi.stubGlobal("Element", class {});
  vi.stubGlobal("navigator", { platform: "MacIntel" });
  expect(press("KeyK", "л")).toBe("project-search");
  expect(press("BracketLeft", "х")).toBe("back");
  vi.unstubAllGlobals();
});
