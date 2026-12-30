import { describe, expect, test } from "bun:test";
import {
  createExtensionPaneKeybindings,
  formatKeyChord,
  resolveCommandKeys,
  type CommandKeyDefaults,
} from "./keymap";

const DEFAULTS: CommandKeyDefaults[] = [
  { id: "hunk.app.quit", defaultKeys: ["q"] },
  { id: "hunk.review.pageDown", defaultKeys: ["pagedown", "space", "f"] },
  { id: "hunk.review.nextHunk", defaultKeys: ["]"] },
  {
    id: "hunk.view.toggleFilesPane",
    aliases: ["hunk.view.toggleSidebar"],
    defaultKeys: ["s"],
  },
  {
    id: "hunk.view.layoutUnified",
    aliases: ["hunk.view.layoutStack"],
    defaultKeys: ["2"],
  },
  // A loaded extension's command, under that extension's own id.
  { id: "meta.toggle", defaultKeys: ["y"] },
];

/** Resolve against the shared defaults and return the chords per command. */
function resolve(userBindings: Record<string, string | readonly string[] | false>) {
  const { keys, issues } = resolveCommandKeys({ defaults: DEFAULTS, userBindings });
  return { keys, issues };
}

describe("resolveCommandKeys", () => {
  test("commands keep their defaults with no user config", () => {
    const { keys, issues } = resolveCommandKeys({ defaults: DEFAULTS });
    expect(issues).toEqual([]);
    expect(keys.get("hunk.review.pageDown")).toEqual(["pagedown", "space", "f"]);
    expect(keys.get("hunk.app.quit")).toEqual(["q"]);
  });

  test("a user entry replaces that command's defaults outright", () => {
    const { keys, issues } = resolve({ "hunk.review.pageDown": ["ctrl+d"] });
    expect(issues).toEqual([]);
    // Declarative, not additive: the shipped chords are gone.
    expect(keys.get("hunk.review.pageDown")).toEqual(["ctrl+d"]);
    expect(keys.get("hunk.app.quit")).toEqual(["q"]);
  });

  test("false unbinds a command", () => {
    expect(resolve({ "hunk.app.quit": false }).keys.get("hunk.app.quit")).toEqual([]);
    expect(resolve({ "hunk.app.quit": [] }).keys.get("hunk.app.quit")).toEqual([]);
  });

  test("a legacy alias remaps the canonical command and mirrors its resolved keys", () => {
    const { keys, issues } = resolve({ "hunk.view.toggleSidebar": "ctrl+b" });

    expect(issues).toEqual([]);
    expect(keys.get("hunk.view.toggleFilesPane")).toEqual(["ctrl+b"]);
    expect(keys.get("hunk.view.toggleSidebar")).toEqual(["ctrl+b"]);
  });

  test("the deprecated layout alias remaps the canonical unified command", () => {
    const { keys, issues } = resolve({ "hunk.view.layoutStack": "ctrl+2" });

    expect(issues).toEqual([]);
    expect(keys.get("hunk.view.layoutUnified")).toEqual(["ctrl+2"]);
    expect(keys.get("hunk.view.layoutStack")).toEqual(["ctrl+2"]);
  });

  test("the first config entry wins when an alias and canonical id both appear", () => {
    const { keys, issues } = resolve({
      "hunk.view.toggleSidebar": "ctrl+b",
      "hunk.view.toggleFilesPane": "f6",
    });

    expect(keys.get("hunk.view.toggleFilesPane")).toEqual(["ctrl+b"]);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.message).toContain('"hunk.view.toggleSidebar" already configures');
  });

  test("a user-bound chord is stripped from the command that held it by default", () => {
    const { keys, issues } = resolve({ "meta.toggle": ["f", "ctrl+y"] });
    expect(issues).toEqual([]);
    expect(keys.get("meta.toggle")).toEqual(["f", "ctrl+y"]);
    // Page-down loses only the claimed chord and keeps the rest.
    expect(keys.get("hunk.review.pageDown")).toEqual(["pagedown", "space"]);
  });

  test("claiming compares chords by meaning, not spelling", () => {
    const { keys } = resolveCommandKeys({
      defaults: [
        { id: "hunk.review.jumpToBottom", defaultKeys: ["G", "end"] },
        { id: "meta.toggle", defaultKeys: [] },
      ],
      userBindings: { "meta.toggle": "shift+g" },
    });

    expect(keys.get("hunk.review.jumpToBottom")).toEqual(["end"]);
  });

  test("return and enter are one key when claiming a chord", () => {
    const defaults = [
      { id: "hunk.history.openSelection", defaultKeys: ["enter"] },
      { id: "hunk.app.quit", defaultKeys: ["q"] },
    ];
    const claimed = resolveCommandKeys({
      defaults,
      userBindings: { "hunk.app.quit": "return" },
    });

    expect(claimed.keys.get("hunk.app.quit")).toEqual(["return"]);
    expect(claimed.keys.get("hunk.history.openSelection")).toEqual([]);

    const contested = resolveCommandKeys({
      defaults,
      userBindings: { "hunk.app.quit": "return", "hunk.history.openSelection": "enter" },
    });

    expect(contested.keys.get("hunk.history.openSelection")).toEqual([]);
    expect(contested.issues[0]?.message).toContain('already bound to "hunk.app.quit"');
  });

  test("two user entries claiming one chord warn, and the first wins", () => {
    const { keys, issues } = resolve({
      "hunk.app.quit": "ctrl+x",
      "meta.toggle": ["ctrl+x", "ctrl+y"],
    });

    expect(keys.get("hunk.app.quit")).toEqual(["ctrl+x"]);
    expect(keys.get("meta.toggle")).toEqual(["ctrl+y"]);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.commandId).toBe("meta.toggle");
    expect(issues[0]?.message).toContain('already bound to "hunk.app.quit"');
  });

  test("an unparsable chord is an issue and the entry's other chords survive", () => {
    const { keys, issues } = resolve({ "hunk.app.quit": ["ctlr+q", "ctrl+q"] });

    expect(keys.get("hunk.app.quit")).toEqual(["ctrl+q"]);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.message).toContain("not a usable key chord");
  });

  test("a malformed chord with an empty + segment does not claim another command's shortcut", () => {
    const { keys, issues } = resolve({ "hunk.app.quit": ["s+", "ctrl+q"] });

    expect(keys.get("hunk.app.quit")).toEqual(["ctrl+q"]);
    // "s+" must not be normalized into "s" and steal it from its default owner.
    expect(keys.get("hunk.view.toggleFilesPane")).toEqual(["s"]);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.message).toContain("not a usable key chord");
  });

  test("unknown ids are reported, softly when they look like extension commands", () => {
    const { keys, issues } = resolve({ "hunk.app.quti": "x", "ghost.command": "z" });

    // Nothing was bound, and no default lost a chord to a skipped entry.
    expect(keys.has("hunk.app.quti")).toBe(false);
    expect(keys.get("hunk.app.quit")).toEqual(["q"]);
    expect(issues.map((issue) => issue.commandId)).toEqual(["hunk.app.quti", "ghost.command"]);
    expect(issues[0]?.message).toContain('unknown command "hunk.app.quti"');
    expect(issues[1]?.message).toContain("the extension may not be loaded");
  });

  test("an id under a loaded extension is a typo, not an absent extension", () => {
    const { issues } = resolve({ "meta.togle": "z" });

    expect(issues).toHaveLength(1);
    expect(issues[0]?.message).toContain('unknown command "meta.togle"');
    expect(issues[0]?.message).not.toContain("may not be loaded");
  });

  test("an id under the vendor namespace is always a typo", () => {
    // `hunk` is a reserved extension id, so nothing on disk can be the missing
    // owner of a `hunk.` command — the built-in table here is the whole story.
    const { issues } = resolveCommandKeys({
      defaults: [{ id: "meta.toggle", defaultKeys: ["y"] }],
      userBindings: { "hunk.review.nextHnuk": "z" },
    });

    expect(issues).toHaveLength(1);
    expect(issues[0]?.message).toContain('unknown command "hunk.review.nextHnuk"');
    expect(issues[0]?.message).not.toContain("may not be loaded");
  });

  test("accepts known commands owned by another surface without claiming their chords", () => {
    const { keys, issues } = resolveCommandKeys({
      defaults: [{ id: "hunk.review.nextHunk", defaultKeys: ["]"] }],
      inactiveCommandNames: new Set(["hunk.history.nextCommit"]),
      userBindings: {
        "hunk.review.nextHunk": "ctrl+n",
        "hunk.history.nextCommit": "ctrl+n",
      },
    });

    expect(issues).toEqual([]);
    expect(keys.get("hunk.review.nextHunk")).toEqual(["ctrl+n"]);
    expect(keys.has("hunk.history.nextCommit")).toBe(false);
  });

  // Intent: a terminal surface recognizes a browser-page command without acting on it, so the
  // entry neither binds a key there nor takes one away from a command that surface runs.
  test("an inactive command's chord stays with the active command that holds it by default", () => {
    const { keys, issues } = resolveCommandKeys({
      defaults: [{ id: "hunk.view.toggleLineWrap", defaultKeys: ["w"] }],
      inactiveCommandNames: new Set(["hunk.web.toggleViewed"]),
      userBindings: { "hunk.web.toggleViewed": "w" },
    });

    expect(issues).toEqual([]);
    expect(keys.get("hunk.view.toggleLineWrap")).toEqual(["w"]);
    expect(keys.has("hunk.web.toggleViewed")).toBe(false);
  });

  test("reports an entry for a command whose shortcut is fixed, and applies the rest", () => {
    const { keys, issues } = resolveCommandKeys({
      defaults: [{ id: "hunk.review.nextHunk", defaultKeys: ["]"] }],
      fixedCommandNames: new Set(["hunk.web.commandPalette"]),
      userBindings: { "hunk.web.commandPalette": "]", "hunk.review.nextHunk": "n" },
    });

    expect(issues).toEqual([
      {
        commandId: "hunk.web.commandPalette",
        message:
          'Keybinding for "hunk.web.commandPalette" ignored • its shortcut is fixed and cannot be remapped',
      },
    ]);
    expect(keys.get("hunk.review.nextHunk")).toEqual(["n"]);
    expect(keys.has("hunk.web.commandPalette")).toBe(false);
  });

  test("duplicate ids in the command table keep the first entry's keys", () => {
    const { keys, issues } = resolveCommandKeys({
      defaults: [
        { id: "meta.toggle", defaultKeys: ["y"] },
        { id: "meta.toggle", defaultKeys: ["z"] },
      ],
    });

    expect(keys.get("meta.toggle")).toEqual(["y"]);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.commandId).toBe("meta.toggle");
    expect(issues[0]?.message).toContain("Duplicate command id");
  });

  test("extension command ids are remappable like built-ins", () => {
    const { keys, issues } = resolve({ "meta.toggle": "ctrl+alt+t" });
    expect(issues).toEqual([]);
    expect(keys.get("meta.toggle")).toEqual(["ctrl+alt+t"]);
  });
});

describe("extension pane keybindings", () => {
  test("matches resolved commands and exposes their effective chords", () => {
    const { keys } = resolve({ "hunk.review.nextHunk": "ctrl+n", "hunk.app.quit": false });
    const keybindings = createExtensionPaneKeybindings(keys);

    expect(keybindings.getKeys("hunk.review.nextHunk")).toEqual(["ctrl+n"]);
    expect(keybindings.matches({ name: "n", ctrl: true }, "hunk.review.nextHunk")).toBe(true);
    // The manager follows user remaps, so the shipped bracket chord is gone.
    expect(keybindings.matches({ sequence: "]" }, "hunk.review.nextHunk")).toBe(false);
    expect(keybindings.getKeys("hunk.app.quit")).toEqual([]);
    expect(keybindings.matches({ name: "q" }, "hunk.app.quit")).toBe(false);
    expect(keybindings.getKeys("hunk.view.toggleSidebar")).toEqual(["s"]);
    expect(keybindings.matches({ name: "s" }, "hunk.view.toggleSidebar")).toBe(true);
  });

  test("treats unknown command ids as unbound", () => {
    const { keys } = resolveCommandKeys({ defaults: DEFAULTS });
    const keybindings = createExtensionPaneKeybindings(keys);

    expect(keybindings.getKeys("missing.command")).toEqual([]);
    expect(keybindings.matches({ name: "q" }, "missing.command")).toBe(false);
  });
});

describe("formatKeyChord", () => {
  test("renders chords the way keyboards label them", () => {
    expect(formatKeyChord("q")).toBe("q");
    expect(formatKeyChord("G")).toBe("G");
    expect(formatKeyChord("ctrl+m")).toBe("Ctrl+M");
    expect(formatKeyChord("pageup")).toBe("PageUp");
    expect(formatKeyChord("shift+space")).toBe("Shift+Space");
    expect(formatKeyChord("f10")).toBe("F10");
    expect(formatKeyChord("alt+left")).toBe("Alt+Left");
    expect(formatKeyChord("{")).toBe("{");
  });

  test("an unparsable chord is shown as written", () => {
    expect(formatKeyChord("ctlr+s")).toBe("ctlr+s");
  });
});
