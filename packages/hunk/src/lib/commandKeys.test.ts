import { describe, expect, test } from "bun:test";
import { KeyEvent, parseKeypress } from "@opentui/core";
import { matchesKeyChord, parseKeyChord, toKeyChordList } from "./commandKeys";
import { synthesizeKeyEvent } from "../ui/lib/syntheticKeyEvent";

/**
 * The internal-only pieces of chord handling.
 *
 * The grammar itself is published as `hunkdiff/extension` and covered by
 * `packages/hunk/src/extension-api/keys.test.ts`; what lives here is what only Hunk needs.
 */

function parsed(chord: string) {
  const result = parseKeyChord(chord);
  if ("error" in result) {
    throw new Error(result.error);
  }

  return result;
}

/** Decode a real terminal sequence or fail the test when OpenTUI rejects it. */
function decodedKey(sequence: string, useKittyKeyboard: boolean) {
  const key = parseKeypress(sequence, { useKittyKeyboard });
  if (!key) {
    throw new Error(`Could not decode terminal key ${JSON.stringify(sequence)}`);
  }

  return key;
}

describe("terminal modifier protocols", () => {
  test("matches alt in legacy, explicit ANSI, and Kitty encodings", () => {
    const alt = parsed("alt+n");

    expect(matchesKeyChord(alt, decodedKey("\u001bn", false))).toBe(true);
    expect(matchesKeyChord(alt, decodedKey("\u001b[27;3;110~", false))).toBe(true);
    expect(matchesKeyChord(alt, decodedKey("\u001b[110;3u", true))).toBe(true);
  });

  test("distinguishes Kitty meta from Kitty alt", () => {
    const kittyAlt = decodedKey("\u001b[110;3u", true);
    const kittyMeta = decodedKey("\u001b[110;33u", true);

    expect(matchesKeyChord(parsed("alt+n"), kittyMeta)).toBe(false);
    expect(matchesKeyChord(parsed("meta+n"), kittyAlt)).toBe(false);
    expect(matchesKeyChord(parsed("meta+n"), kittyMeta)).toBe(true);
  });

  test("treats Kitty super as Command and never as the unmodified key", () => {
    const kittyCommand = decodedKey("\u001b[110;9u", true);

    expect(matchesKeyChord(parsed("cmd+n"), kittyCommand)).toBe(true);
    expect(matchesKeyChord(parsed("n"), kittyCommand)).toBe(false);
    expect(matchesKeyChord(parsed("alt+n"), kittyCommand)).toBe(false);
  });

  test("matches every ctrl+letter byte that no named key also sends", () => {
    // Backspace, Tab, and Enter share their bytes with ctrl+h, ctrl+i, and ctrl+m.
    for (const letter of "abcdefgjklnopqrstuvwxyz") {
      const event = decodedKey(String.fromCharCode(letter.charCodeAt(0) - 0x60), false);
      expect({ letter, matches: matchesKeyChord(parsed(`ctrl+${letter}`), event) }).toEqual({
        letter,
        matches: true,
      });
    }

    const lineFeed = decodedKey("\n", false);
    expect(matchesKeyChord(parsed("j"), lineFeed)).toBe(false);
    expect(matchesKeyChord(parsed("enter"), lineFeed)).toBe(false);
  });
});

describe("synthesizeKeyEvent", () => {
  test("round-trips through the matcher for every chord form", () => {
    for (const chord of ["y", "G", "ctrl+shift+m", "f10", "{", "alt+left", ".", "space"]) {
      expect(matchesKeyChord(parsed(chord), synthesizeKeyEvent(parsed(chord)))).toBe(true);
    }
  });

  test("returns a complete key event", () => {
    const event = synthesizeKeyEvent(parsed("ctrl+r"));

    expect(event).toBeInstanceOf(KeyEvent);
    expect({ eventType: event.eventType, source: event.source }).toEqual({
      eventType: "press",
      source: "raw",
    });
    event.preventDefault();
    event.stopPropagation();
    expect({
      defaultPrevented: event.defaultPrevented,
      propagationStopped: event.propagationStopped,
    }).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
    });
  });
});

describe("toKeyChordList", () => {
  test("widens both declared binding forms into one list", () => {
    expect(toKeyChordList(undefined)).toEqual([]);
    expect(toKeyChordList("y")).toEqual(["y"]);
    expect(toKeyChordList(["y", "ctrl+g"])).toEqual(["y", "ctrl+g"]);
  });
});

describe("keypad navigation keys", () => {
  test("numpad PageUp/PageDown decoded by OpenTUI match pageup/pagedown chords", () => {
    // Kitty keyboard protocol reports numpad PageUp/PageDown as their own keys (57421/57422).
    const pageUp = parseKeypress("\x1b[57421u", { useKittyKeyboard: true });
    const pageDown = parseKeypress("\x1b[57422u", { useKittyKeyboard: true });
    expect(pageUp?.name).toBe("kppageup");
    expect(pageDown?.name).toBe("kppagedown");

    expect(matchesKeyChord(parsed("pageup"), new KeyEvent(pageUp!))).toBe(true);
    expect(matchesKeyChord(parsed("pagedown"), new KeyEvent(pageDown!))).toBe(true);
    expect(matchesKeyChord(parsed("pageup"), new KeyEvent(pageDown!))).toBe(false);
  });

  test("every keypad navigation key OpenTUI decodes matches its main-block chord", () => {
    // Kitty functional-key codes for the keypad navigation cluster, and the
    // main-block key each one is an alias of in OpenTUI's own key handling.
    const keypadKeys: Array<[code: number, decoded: string, chord: string]> = [
      [57417, "kpleft", "left"],
      [57418, "kpright", "right"],
      [57419, "kpup", "up"],
      [57420, "kpdown", "down"],
      [57421, "kppageup", "pageup"],
      [57422, "kppagedown", "pagedown"],
      [57423, "kphome", "home"],
      [57424, "kpend", "end"],
      [57425, "kpinsert", "insert"],
      [57426, "kpdelete", "delete"],
    ];

    for (const [code, decoded, chord] of keypadKeys) {
      const event = parseKeypress(`\x1b[${code}u`, { useKittyKeyboard: true });
      expect(event?.name).toBe(decoded);
      expect({ decoded, matches: matchesKeyChord(parsed(chord), new KeyEvent(event!)) }).toEqual({
        decoded,
        matches: true,
      });
    }
  });

  test("keypad aliases keep modifier matching exact", () => {
    const shiftPageDown = parseKeypress("\x1b[57422;2u", { useKittyKeyboard: true });
    expect(matchesKeyChord(parsed("pagedown"), new KeyEvent(shiftPageDown!))).toBe(false);
  });
});
