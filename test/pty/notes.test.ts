import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createPtyHarness,
  dragMouse,
  lineIndexOf,
  moveMouse,
  pressKeyRepeat,
  revealAddNoteAffordance,
  revealAddNoteNear,
  revealAddNoteOnRow,
  sendMouseMove,
  sleep,
} from "./harness";

const harness = createPtyHarness();

/** Give PTY-backed startup and redraws enough headroom for slower CI machines. */
setDefaultTimeout(20_000);

afterEach(() => {
  harness.cleanup();
});

describe("PTY notes", () => {
  test("a working-tree refresh keeps the draft text and accepts more input", async () => {
    const fixture = harness.createGitRepoFixture([
      { path: "note.txt", before: "old content\n", after: "new content\n" },
    ]);
    const session = await harness.launchHunk({
      args: ["diff", "--watch"],
      cwd: fixture.dir,
      cols: 120,
      rows: 35,
    });
    try {
      await session.waitForText(/new content/);
      await harness.pressAndWaitForText(session, "c", /Draft note/);
      await session.type("Keep my draft");
      await session.waitForText(/Keep my draft/);
      writeFileSync(join(fixture.dir, "note.txt"), "new content\nwatched addition\n");
      await session.type(" after reload");
      await session.waitForText(/Keep my draft after reload/);
      const saved = await harness.pressAndWaitForText(session, ["ctrl", "s"], /Your note/);
      expect(saved).toContain("Keep my draft after reload");
      await session.waitForText(/watched addition/);
    } finally {
      session.close();
    }
  });

  test("the File menu copies the reviewer's saved notes", async () => {
    const fixture = harness.createGitRepoFixture([
      { path: "note.txt", before: "old content\n", after: "new content\n" },
    ]);
    const session = await harness.launchHunk({ args: ["diff"], cwd: fixture.dir });
    try {
      await session.waitForText(/new content/);
      await harness.pressAndWaitForText(session, "f10", /Copy all your notes/);
      await session.click(/Copy all your notes/);
      await session.waitForText(/You have no saved notes to copy/);

      await harness.pressAndWaitForText(session, "c", /Draft note/);
      await session.type("Explain this");
      await harness.pressAndWaitForText(session, ["ctrl", "s"], /Your note/);
      await harness.pressAndWaitForText(session, "f10", /Copy all your notes/);
      await session.click(/Copy all your notes/);
      await session.waitForText(/Copied your notes to clipboard/);
    } finally {
      session.close();
    }
  });

  test("a watch reload already in flight waits for a newly opened draft", async () => {
    const fixture = harness.createGitRepoFixture([
      { path: "note.txt", before: "old content\n", after: "new content\n" },
    ]);
    const gate = harness.createIsolatedConfigHome();
    const arm = join(gate, "arm");
    const started = join(gate, "started");
    const release = join(gate, "release");
    writeFileSync(
      join(gate, "git"),
      `#!/bin/sh
case " $* " in
*" diff --no-ext-diff "*)
if [ "\${GIT_OPTIONAL_LOCKS:-}" != 0 ] && [ -f "$HUNK_TEST_WATCH_GATE/arm" ]; then
  mv "$HUNK_TEST_WATCH_GATE/arm" "$HUNK_TEST_WATCH_GATE/started"
  for i in $(seq 1 300); do
    [ -f "$HUNK_TEST_WATCH_GATE/release" ] && break
    sleep 0.02
  done
fi
;;
esac
exec "$HUNK_TEST_REAL_GIT" "$@"
`,
      { mode: 0o755 },
    );
    const session = await harness.launchHunk({
      args: ["diff", "--watch", "--mode", "unified"],
      cwd: fixture.dir,
      cols: 120,
      rows: 30,
      env: {
        PATH: `${gate}:${process.env.PATH}`,
        HUNK_TEST_REAL_GIT: Bun.which("git") ?? "git",
        HUNK_TEST_WATCH_GATE: gate,
      },
    });
    try {
      await session.waitForText(/new content/);
      writeFileSync(arm, "");
      writeFileSync(join(fixture.dir, "note.txt"), "new content\nwatched addition\n");
      const deadline = Date.now() + 5_000;
      while (!existsSync(started) && Date.now() < deadline) await sleep(20);
      expect(existsSync(started)).toBe(true);

      await harness.pressAndWaitForText(session, "c", /Draft note/);
      await session.type("Keep my draft");
      await session.waitForText(/Keep my draft/);
      writeFileSync(release, "");
      session.resize({ cols: 120, rows: 28 });
      await sleep(500);
      const paused = await session.text({ immediate: true });
      expect(paused).toContain("Draft note");
      expect(paused).not.toContain("watched addition");

      await session.writeRaw(" before refresh\x13");
      const refreshed = await harness.waitForSnapshot(
        session,
        (text) =>
          text.includes("Keep my draft before refresh") && text.includes("watched addition"),
        5_000,
      );
      expect(refreshed).toContain("● Your note");
    } finally {
      writeFileSync(release, "");
      session.close();
    }
  });

  test("agent notes can be revealed and hidden in the live diff UI", async () => {
    const fixture = harness.createAgentFilePair();
    const session = await harness.launchHunk({
      args: [
        "diff",
        "--files",
        fixture.before,
        fixture.after,
        "--mode",
        "split",
        "--agent-context",
        fixture.agentContext,
      ],
      cols: 140,
      rows: 20,
    });

    try {
      const initial = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      expect(initial).not.toContain("Adds bonus export.");

      const withNotes = await harness.pressAndWaitForText(session, "a", /Adds bonus export\./, {
        timeout: 5_000,
      });

      expect(withNotes).toContain("Highlights the follow-up addition for review.");
      expect(withNotes).not.toContain("STML ACTIVE");

      const withoutNotes = await harness.pressAndWaitForSnapshot(
        session,
        "a",
        (text) => !text.includes("Adds bonus export."),
        5_000,
      );

      expect(withoutNotes).not.toContain("Adds bonus export.");
    } finally {
      session.close();
    }
  });

  for (const mode of ["split", "unified"] as const) {
    test(`{ and } mark the note they land on in ${mode} view`, async () => {
      const fixture = harness.createAgentNavigationRepoFixture();
      writeFileSync(
        fixture.agentContext,
        JSON.stringify({
          version: 1,
          files: [
            {
              path: "alpha.ts",
              annotations: [
                { newRange: [1, 1], summary: "First hunk note." },
                { newRange: [59, 59], summary: "Second hunk upper note." },
                { newRange: [60, 60], summary: "Second hunk lower note." },
              ],
            },
          ],
        }),
      );
      const session = await harness.launchHunk({
        args: ["diff", "--mode", mode, "--agent-context", fixture.agentContext, "--agent-notes"],
        cwd: fixture.dir,
        cols: 100,
        rows: 36,
      });

      /** Whether the only marked card is the one whose body holds this text. */
      const onlyMarks = (body: string) => (text: string) =>
        text.split("●").length === 2 && lineIndexOf(text, body) - lineIndexOf(text, "╭─ ●") === 2;

      try {
        const initial = await session.waitForText(/First hunk note\./, { timeout: 15_000 });
        expect(initial).not.toContain("●");

        const below = await harness.pressAndWaitForSnapshot(
          session,
          "}",
          onlyMarks("Second hunk upper note."),
          5_000,
        );
        // Its neighbour stays visible and unmarked, so the mark tells the two apart.
        expect(below).toContain("Second hunk lower note.");
        expect(below).toContain("● Agent note");

        await harness.pressAndWaitForSnapshot(session, "{", onlyMarks("First hunk note."), 5_000);

        // A reviewer's own note is marked the same way once a jump returns to it.
        await harness.pressAndWaitForSnapshot(session, ".", (text) => !text.includes("●"), 5_000);
        await harness.pressAndWaitForText(session, "c", /Draft note/);
        await session.type("Reviewer note.");
        await harness.pressAndWaitForText(session, ["ctrl", "s"], /● Your note/);
        await harness.pressAndWaitForSnapshot(
          session,
          "{",
          onlyMarks("Second hunk upper note."),
          5_000,
        );
        await harness.pressAndWaitForSnapshot(session, "}", onlyMarks("Reviewer note."), 5_000);

        // Leaving the note for a source line clears the mark.
        await harness.pressAndWaitForSnapshot(session, "]", (text) => !text.includes("●"), 5_000);
      } finally {
        session.close();
      }
    });
  }

  test("a note anchored to collapsed lines renders inside its owning hunk", async () => {
    const fixture = harness.createGapAnnotatedAgentFilePair();
    const session = await harness.launchHunk({
      args: [
        "diff",
        "--files",
        fixture.before,
        fixture.after,
        "--mode",
        "split",
        "--agent-context",
        fixture.agentContext,
      ],
      cols: 140,
      rows: 30,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });
      const withNotes = await harness.pressAndWaitForText(session, "a", /GAP NOTE/, {
        timeout: 5_000,
      });

      // Lines 6-7 are collapsed away, so the note hangs from the hunk that owns the gap:
      // it lands just below that hunk's first row, not at the top of the file.
      const noteIndex = lineIndexOf(withNotes, "GAP NOTE");
      expect(noteIndex).toBeGreaterThan(lineIndexOf(withNotes, "line8 = 8;"));
      expect(noteIndex).toBeLessThan(lineIndexOf(withNotes, "line9 = 9;"));
    } finally {
      session.close();
    }
  });

  test("experimental launches render STML note bodies", async () => {
    const fixture = harness.createAgentFilePair();
    const session = await harness.launchHunk({
      args: [
        "diff",
        "--files",
        fixture.before,
        fixture.after,
        "--mode",
        "split",
        "--agent-context",
        fixture.agentContext,
        "--experimental",
      ],
      cols: 140,
      rows: 20,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });
      const withMarkup = await harness.pressAndWaitForText(session, "a", /STML ACTIVE/, {
        timeout: 5_000,
      });

      expect(withMarkup).not.toContain("Highlights the follow-up addition for review.");
      expect(withMarkup).toContain("return suggested;");

      // The note's code takes the syntax theme's keyword color once highlighting arrives.
      let keywords = "";
      for (let attempt = 0; attempt < 200 && !keywords.includes("return"); attempt += 1) {
        await sleep(50);
        keywords = await session.text({ immediate: true, only: { foreground: "#ff7b72" } });
      }
      expect(keywords).toContain("return");
      expect(keywords).not.toContain("suggested");
      expect(await session.text({ immediate: true })).toBe(withMarkup);
    } finally {
      session.close();
    }
  });

  test("opening a draft keeps the active line fixed unless the composer needs more room", async () => {
    const fixture = harness.createScrollableFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "unified"],
      cols: 120,
      rows: 26,
    });

    try {
      await session.waitForText(/export const line01 = 1;/, { timeout: 15_000 });
      await harness.ensureKeyboardIsLive(session);
      await pressKeyRepeat(session, "down", 8);

      const beforePushedDraft = await session.text({ immediate: true });
      const firstActiveLine = "export const line09 = 9;";
      const followingLine = "export const line10 = 10;";
      const firstActiveRow = lineIndexOf(beforePushedDraft, firstActiveLine);
      const followingRowBefore = lineIndexOf(beforePushedDraft, followingLine);

      const pushedDraft = await harness.pressAndWaitForSnapshot(
        session,
        "c",
        (text) =>
          text.includes("Draft note - before.ts -> after.ts L9") && text.includes("Esc cancel"),
      );

      expect(firstActiveRow).toBeGreaterThan(0);
      expect(lineIndexOf(pushedDraft, firstActiveLine)).toBe(firstActiveRow);
      expect(lineIndexOf(pushedDraft, "Draft note")).toBe(firstActiveRow + 1);
      expect(lineIndexOf(pushedDraft, followingLine)).toBeGreaterThan(followingRowBefore);
      expect(pushedDraft).toContain("Ctrl+S save");
      expect(pushedDraft).toContain("Esc cancel");

      await harness.pressAndWaitForSnapshot(
        session,
        "escape",
        (text) => !text.includes("Draft note"),
        5_000,
      );
      await pressKeyRepeat(session, "down", 8);

      const beforeBottomDraft = await session.text({ immediate: true });
      const bottomActiveLine = "export const line17 = 17;";
      const bottomActiveRow = lineIndexOf(beforeBottomDraft, bottomActiveLine);
      expect(bottomActiveRow).toBeGreaterThan(0);

      const bottomDraft = await harness.pressAndWaitForSnapshot(
        session,
        "c",
        (text) => text.includes("Draft note") && text.includes("Esc cancel"),
      );

      const revealedActiveRow = lineIndexOf(bottomDraft, bottomActiveLine);
      expect(revealedActiveRow).toBeGreaterThan(0);
      expect(revealedActiveRow).toBeLessThan(bottomActiveRow);
      expect(lineIndexOf(bottomDraft, "Draft note")).toBe(revealedActiveRow + 1);
      expect(bottomDraft).toContain("Write a note");
      expect(bottomDraft).toContain("Ctrl+S save");
      expect(bottomDraft).toContain("Esc cancel");
    } finally {
      session.close();
    }
  });

  for (const mode of ["unified", "split"] as const) {
    test(`a draft on the last line reveals its full composer in ${mode} mode`, async () => {
      const fixture = harness.createScrollableFilePair();
      writeFileSync(fixture.before, "");
      writeFileSync(
        fixture.after,
        Array.from({ length: 64 }, (_, index) => `added line ${index + 1}\n`).join(""),
      );
      const session = await harness.launchHunk({
        args: ["diff", "--files", fixture.before, fixture.after, "--mode", mode],
        cols: 100,
        rows: 30,
      });

      try {
        await session.waitForText(/added line 1\b/, { timeout: 15_000 });
        await harness.ensureKeyboardIsLive(session);
        await pressKeyRepeat(session, "j", 63);
        const beforeDraft = await harness.waitForSnapshot(
          session,
          (text) => text.includes("added line 64"),
          5_000,
        );
        const targetRow = lineIndexOf(beforeDraft, "added line 64");
        expect(targetRow).toBeGreaterThan(0);

        const draft = await harness.pressAndWaitForText(session, "c", /Esc cancel/, {
          timeout: 5_000,
        });
        const revealedTargetRow = lineIndexOf(draft, "added line 64");
        expect(revealedTargetRow).toBeGreaterThan(0);
        expect(revealedTargetRow).toBeLessThan(targetRow);
        expect(lineIndexOf(draft, "Draft note")).toBe(revealedTargetRow + 1);
        expect(draft).toContain("Write a note");
        // At the end of the stream, the footer takes the old bottom row: no extra scrolling.
        expect(lineIndexOf(draft, "Ctrl+S save")).toBe(targetRow);
      } finally {
        session.close();
      }
    });
  }

  test("cursor-line-off drafts still reveal their default target and full composer", async () => {
    const fixture = harness.createScrollableFilePair();
    const session = await harness.launchHunk({
      args: [
        "diff",
        "--files",
        fixture.before,
        fixture.after,
        "--mode",
        "unified",
        "--cursor-line",
        "off",
      ],
      cols: 120,
      rows: 12,
    });

    try {
      await session.waitForText(/export const line01 = 1;/, { timeout: 15_000 });
      await harness.ensureKeyboardIsLive(session);
      const paged = await harness.pressAndWaitForSnapshot(
        session,
        "space",
        (text) => !text.includes("export const line01 = 1;"),
      );
      expect(paged).not.toContain("export const line01 = 1;");

      const draft = await harness.pressAndWaitForSnapshot(
        session,
        "c",
        (text) => text.includes("Draft note") && text.includes("Esc cancel"),
      );

      expect(draft).toContain("Draft note - before.ts -> after.ts R1");
      expect(draft).toContain("Esc cancel");
    } finally {
      session.close();
    }
  });

  test("user notes can be drafted and saved inline in a real PTY", async () => {
    const fixture = harness.createLongWrapFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 120,
      rows: 20,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      const freshDraft = await harness.pressAndWaitForText(session, "c", /Draft note/, {
        timeout: 5_000,
      });
      // The "c" that opened the note must not be inserted into the editor. A fresh, empty draft
      // shows its placeholder; if the opening keystroke leaked in, the editor would hold "c" and
      // the placeholder would be gone.
      expect(freshDraft).toContain("Write a note");
      const composerBorder = freshDraft
        .split("\n")
        .find((line) => line.includes("Ctrl+S save") && line.includes("Esc cancel"));
      expect(composerBorder?.trimStart().startsWith("╰")).toBe(true);
      expect(composerBorder?.trimEnd().endsWith("╯")).toBe(true);

      await session.type("Please cover this edge case.");

      const draftBeforeNewline = await session.waitForText(/Please cover this edge case\./, {
        timeout: 5_000,
      });
      const saveRowBeforeNewline = draftBeforeNewline
        .split("\n")
        .findIndex((line) => line.includes("Ctrl+S save") && line.includes("Esc cancel"));
      expect(saveRowBeforeNewline).toBeGreaterThanOrEqual(0);

      await session.type("\x0a");
      await harness.waitForSnapshot(
        session,
        (text) => {
          const saveRowAfterNewline = text
            .split("\n")
            .findIndex((line) => line.includes("Ctrl+S save") && line.includes("Esc cancel"));
          return (
            text.includes("Please cover this edge case.") &&
            saveRowAfterNewline > saveRowBeforeNewline
          );
        },
        5_000,
      );

      await session.type("Second line.");
      const savedNote = await harness.pressAndWaitForText(session, ["ctrl", "s"], /Your note/, {
        timeout: 5_000,
      });
      expect(savedNote).toContain("Please cover this edge case.");
      expect(savedNote).toContain("Second line.");
    } finally {
      session.close();
    }
  });

  for (const binding of ["ctrl+enter", false] as const) {
    test(`save-note binding ${binding} owns only its resolved chord in a real PTY`, async () => {
      const fixture = harness.createLongWrapFilePair();
      const configHome = harness.createIsolatedConfigHome();
      mkdirSync(join(configHome, "hunk"), { recursive: true });
      writeFileSync(
        join(configHome, "hunk", "config.toml"),
        `[keybindings]\n"hunk.review.saveNote" = ${JSON.stringify(binding)}\n`,
      );
      const session = await harness.launchHunk({
        args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
        cols: 120,
        rows: 20,
        env: { XDG_CONFIG_HOME: configHome },
      });

      try {
        await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });
        const draft = await harness.pressAndWaitForText(session, "c", /Draft note/);
        expect(draft).not.toContain("Ctrl+S save");
        expect(draft).toContain(binding ? "Ctrl+Enter save" : "save Esc cancel");
        await session.type("Keep the remapped draft.");
        await session.waitForText(/Keep the remapped draft\./);

        // Legacy C0 and CSI-u must both stop saving after remapping or unbinding.
        await session.type("\x13\x1b[115;5u");
        await sleep(150);
        const unsaved = await session.text({ immediate: true });
        expect(unsaved).toContain("Draft note");
        expect(unsaved).not.toContain("Your note");

        let saved: string;
        if (binding) {
          await session.type("\x1b[13;5u");
          saved = await session.waitForText(/Your note/);
        } else {
          saved = await harness.clickAndWaitForText(session, /save Esc cancel/, /Your note/);
        }
        expect(saved).toContain("Keep the remapped draft.");
        expect(saved).not.toContain("Draft note");

        // The same binding applies before the newly opened editor mounts.
        session.writeRaw("cMounting draft.\x13\x1b[115;5u");
        const mounting = await session.waitForText(/Mounting draft\./);
        expect(mounting).toContain("Draft note");
        if (binding) {
          await session.type("\x1b[13;5u");
        } else {
          await session.click(/save Esc cancel/);
        }
        const settled = await harness.waitForSnapshot(
          session,
          (text) => text.includes("Mounting draft.") && !text.includes("Draft note"),
        );
        expect(settled).toContain("Mounting draft.");
      } finally {
        session.close();
      }
    });
  }

  test("saved notes remain active and keyboard-navigable after live resizes without hover", async () => {
    const fixture = harness.createLongWrapFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "unified"],
      cols: 100,
      rows: 30,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });

      await harness.pressAndWaitForText(session, "c", /Draft note/, { timeout: 5_000 });
      await session.type("First keyboard note.");
      await harness.pressAndWaitForSnapshot(
        session,
        ["ctrl", "s"],
        (text) =>
          !text.includes("Draft note") &&
          text.includes("Your note") &&
          text.includes("First keyboard note."),
      );

      // The saved note stays selected, and `c` would stack the next note on its line. Step down
      // to the added row first so the two notes sit on different rows.
      await harness.pressAndWaitForSnapshot(
        session,
        "down",
        (text) => !text.includes("● Your note"),
        5_000,
      );
      await harness.pressAndWaitForText(session, "c", /Draft note/, { timeout: 5_000 });
      await session.type("Second keyboard note.");
      const savedActive = await harness.pressAndWaitForSnapshot(
        session,
        ["ctrl", "s"],
        (text) =>
          lineIndexOf(text, "Second keyboard note.") - lineIndexOf(text, "● Your note") === 2,
        5_000,
      );
      expect(savedActive).toContain("R reply");
      expect(savedActive).toContain("E edit");
      expect(savedActive).toContain("D delete");

      const noteBorderEnd = savedActive
        .split("\n")
        .find((line) => line.includes("● Your note"))!.length;
      for (const cols of [80, 120, 100]) {
        session.resize({ cols, rows: 30 });
        await harness.waitForSnapshot(session, (text) => {
          const border = text.split("\n").find((line) => line.includes("● Your note"));
          return border?.length === noteBorderEnd + cols - 100;
        });
      }

      await session.press("k");
      const firstActive = await harness.pressAndWaitForSnapshot(
        session,
        "k",
        (text) => {
          const markerRow = lineIndexOf(text, "● Your note");
          const firstBodyRow = lineIndexOf(text, "First keyboard note.");
          return markerRow >= 0 && firstBodyRow - markerRow === 2;
        },
        5_000,
      );
      expect(firstActive).toContain("R reply");
      expect(firstActive).toContain("E edit");
      expect(firstActive).toContain("D delete");

      await session.press("down");
      const secondActive = await harness.pressAndWaitForSnapshot(
        session,
        "down",
        (text) => {
          const markerRow = lineIndexOf(text, "● Your note");
          const secondBodyRow = lineIndexOf(text, "Second keyboard note.");
          return markerRow >= 0 && secondBodyRow - markerRow === 2;
        },
        5_000,
      );
      expect(secondActive).toContain("Second keyboard note.");

      await session.press("k");
      await harness.pressAndWaitForSnapshot(
        session,
        "k",
        (text) => {
          const markerRow = lineIndexOf(text, "● Your note");
          const firstBodyRow = lineIndexOf(text, "First keyboard note.");
          return markerRow >= 0 && firstBodyRow - markerRow === 2;
        },
        5_000,
      );
      await session.press("j");
      await session.press("j");
      await session.type("D");
      const deleted = await harness.waitForSnapshot(
        session,
        (text) => !text.includes("Second keyboard note."),
        5_000,
      );
      expect(deleted).toContain("First keyboard note.");
    } finally {
      session.close();
    }
  });

  test("deleting a reply selects its parent and an immediate step skips the deleted root", async () => {
    const fixture = harness.createMultiHunkFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "unified"],
      cols: 120,
      rows: 24,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });
      await harness.ensureKeyboardIsLive(session);
      await session.writeRaw("jjj");
      await harness.pressAndWaitForText(session, "c", /Draft note - .* R3/, {
        timeout: 5_000,
      });
      await session.type("Root review note.");
      await harness.pressAndWaitForSnapshot(
        session,
        ["ctrl", "s"],
        (text) => !text.includes("Draft note") && text.includes("● Your note"),
        5_000,
      );
      await harness.pressAndWaitForText(session, ["shift", "r"], /Reply -/, {
        timeout: 5_000,
      });
      await session.type("Reply to remove.");
      await harness.pressAndWaitForSnapshot(
        session,
        ["ctrl", "s"],
        (text) => lineIndexOf(text, "Reply to remove.") - lineIndexOf(text, "● Your note") === 2,
        5_000,
      );
      await session.writeRaw("D");
      await harness.waitForSnapshot(
        session,
        (text) =>
          !text.includes("Reply to remove.") &&
          lineIndexOf(text, "Root review note.") - lineIndexOf(text, "● Your note") === 2,
        5_000,
      );

      // Both keys arrive before the pane can remeasure the vanished note card.
      await session.writeRaw("Dj");
      await harness.waitForSnapshot(session, (text) => !text.includes("Root review note."), 5_000);
      await harness.pressAndWaitForText(session, "c", /Draft note - .* R4/, {
        timeout: 5_000,
      });
    } finally {
      session.close();
    }
  });

  test("next and previous note work when the current-line marker is off", async () => {
    // Note stepping ships unbound (`n` / `N` belong to content search); bind it
    // the documented way, which takes the chords back from search.
    const configHome = harness.createIsolatedConfigHome();
    mkdirSync(join(configHome, "hunk"), { recursive: true });
    writeFileSync(
      join(configHome, "hunk", "config.toml"),
      '[keybindings]\n"hunk.review.nextNote" = "n"\n"hunk.review.previousNote" = "N"\n',
    );
    const fixture = harness.createLongWrapFilePair();
    const session = await harness.launchHunk({
      args: [
        "diff",
        "--files",
        fixture.before,
        fixture.after,
        "--mode",
        "unified",
        "--cursor-line",
        "off",
      ],
      cols: 100,
      rows: 30,
      env: { XDG_CONFIG_HOME: configHome },
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });
      for (const body of ["First note-only stop.", "Second note-only stop."]) {
        await harness.pressAndWaitForText(session, "c", /Draft note/, { timeout: 5_000 });
        await session.type(body);
        await harness.pressAndWaitForSnapshot(
          session,
          ["ctrl", "s"],
          (text) =>
            !text.includes("Draft note") && text.includes("Your note") && text.includes(body),
        );
      }

      await session.type("N");
      await harness.waitForSnapshot(
        session,
        (text) =>
          lineIndexOf(text, "First note-only stop.") - lineIndexOf(text, "● Your note") === 2,
        5_000,
      );
      await harness.pressAndWaitForSnapshot(
        session,
        "n",
        (text) =>
          lineIndexOf(text, "Second note-only stop.") - lineIndexOf(text, "● Your note") === 2,
        5_000,
      );
      await session.type("N");
      await harness.waitForSnapshot(
        session,
        (text) =>
          lineIndexOf(text, "First note-only stop.") - lineIndexOf(text, "● Your note") === 2,
        5_000,
      );
    } finally {
      session.close();
    }
  });

  test("starting a note from a selected note card drafts on that note's line", async () => {
    const fixture = harness.createSpreadHunkFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "unified"],
      cols: 120,
      rows: 40,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });

      // Step the current line from the top of the hunk down to the added row R27.
      await session.waitIdle({ timeout: 500 });
      await pressKeyRepeat(session, "down", 13);
      await harness.pressAndWaitForText(session, "c", /Draft note - before\.ts -> after\.ts R27/, {
        timeout: 5_000,
      });
      await session.type("Saved on R27.");
      await harness.pressAndWaitForSnapshot(
        session,
        ["ctrl", "s"],
        (text) => !text.includes("Draft note") && text.includes("Saved on R27."),
        5_000,
      );

      // Move onto the saved note card, so it owns the selection instead of a code line.
      let selected = await session.text({ immediate: true });
      for (let step = 0; step < 5 && !selected.includes("● Your note"); step += 1) {
        await session.press("down");
        await session.waitIdle({ timeout: 50 });
        selected = await session.text({ immediate: true });
      }
      expect(selected).toContain("● Your note");

      const withDraft = await harness.pressAndWaitForText(session, "c", /Draft note/, {
        timeout: 5_000,
      });
      expect(withDraft).toMatch(/Draft note - before\.ts -> after\.ts R27/);
      expect(lineIndexOf(withDraft, "Draft note")).toBeGreaterThan(
        lineIndexOf(withDraft, "Saved on R27."),
      );
    } finally {
      session.close();
    }
  });

  test("saved notes can be edited and replied to through clickable threaded actions", async () => {
    const fixture = harness.createLongWrapFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "unified"],
      cols: 100,
      rows: 30,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });

      await harness.pressAndWaitForText(session, "c", /Draft note/, { timeout: 5_000 });
      await session.type("Root review note.");
      await session.waitForText(/Root review note\./, { timeout: 5_000 });
      const root = await harness.pressAndWaitForText(
        session,
        ["ctrl", "s"],
        /R reply E edit D delete/,
        { timeout: 5_000 },
      );
      expect(root).toMatch(/before\.ts -> after\.ts [LR]1/);

      const selectNoteByBody = async (body: string, assertHoverOnly = false) => {
        const snapshot = await session.waitForText(
          new RegExp(body.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
          {
            timeout: 5_000,
          },
        );
        const row = lineIndexOf(snapshot, body);
        const column = snapshot.split("\n")[row]!.indexOf(body) + 1;
        // Intermediate pointer positions need delivery, not an idle timer when nothing repaints.
        sendMouseMove(session, 0, 0);
        sendMouseMove(session, column, row - 2);
        const hovered = await harness.waitForSnapshot(session, (text) => /reply.*edit/.test(text));
        if (assertHoverOnly) {
          expect(hovered).not.toContain("● Your note");
        }
        await session.clickAt(column, row);
        return harness.waitForSnapshot(
          session,
          (text) => {
            const markerRow = lineIndexOf(text, "● Your note");
            return markerRow >= 0 && lineIndexOf(text, body) - markerRow === 2;
          },
          5_000,
        );
      };

      const hoveredRoot = await selectNoteByBody("Root review note.");
      const rootBottomBorder = hoveredRoot
        .split("\n")
        .find((line) => line.includes("R reply E edit D delete"));
      expect(rootBottomBorder?.trimStart().startsWith("╰")).toBe(true);
      expect(rootBottomBorder?.trimEnd().endsWith("╯")).toBe(true);

      const rootRowBeforeEdit = lineIndexOf(hoveredRoot, "Root review note.");
      const editing = await harness.clickAndWaitForText(session, /edit/, /Edit note/, {
        timeout: 5_000,
      });
      expect(editing).toContain("Root review note.");
      expect(lineIndexOf(editing, "Root review note.")).toBe(rootRowBeforeEdit);
      await session.type("Updated. ");
      await session.waitForText(/Updated\. Root review note\./, { timeout: 5_000 });
      sendMouseMove(session, 0, 0);
      const edited = await harness.pressAndWaitForSnapshot(
        session,
        ["ctrl", "s"],
        (text) => !text.includes("Edit note") && text.includes("Updated. Root review note."),
      );
      expect((edited.match(/Your note/g) ?? []).length).toBe(1);
      await session.press("j");

      const rootBeforeReply = await selectNoteByBody("Updated. Root review note.", true);
      const rootRowBeforeReply = lineIndexOf(rootBeforeReply, "Updated. Root review note.");
      await session.type("R");
      const replying = await session.waitForText(/╰─╭─ Reply -/, { timeout: 5_000 });
      expect(lineIndexOf(replying, "Updated. Root review note.")).toBe(rootRowBeforeReply);
      await session.type("First reply.");
      await session.waitForText(/First reply\./, { timeout: 5_000 });
      await session.type("\x13");
      const firstReply = await session.waitForText(/First reply\./, { timeout: 5_000 });
      expect(firstReply).toMatch(/╰─╭─ ● Your note/);

      await harness.pressAndWaitForSnapshot(
        session,
        "k",
        (text) => {
          const markerRow = lineIndexOf(text, "● Your note");
          return (
            markerRow >= 0 && lineIndexOf(text, "Updated. Root review note.") - markerRow === 2
          );
        },
        5_000,
      );
      await harness.pressAndWaitForSnapshot(
        session,
        "j",
        (text) => {
          const markerRow = lineIndexOf(text, "● Your note");
          return markerRow >= 0 && lineIndexOf(text, "First reply.") - markerRow === 2;
        },
        5_000,
      );
      await selectNoteByBody("First reply.");
      await harness.clickAndWaitForText(session, /R reply/, /╰─╭─ Reply -/, { timeout: 5_000 });
      await session.type("Nested reply.");
      await session.waitForText(/Nested reply\./, { timeout: 5_000 });
      await session.type("\x13");

      const nested = await session.waitForText(/Nested reply\./, { timeout: 5_000 });
      expect(nested).toMatch(/╰─╭─ ● Your note/);

      await selectNoteByBody("Updated. Root review note.");
      const siblingDraft = await harness.clickAndWaitForText(session, /R reply/, /╰─╭─ Reply -/, {
        timeout: 5_000,
      });
      expect(siblingDraft).toMatch(/├─╭─ Your note/);
      expect(siblingDraft).toMatch(/│ ╰─╭─ Your note/);
      await session.click(/Esc cancel/);
      await harness.waitForSnapshot(session, (text) => !text.includes("╭─ Reply -"), 5_000);

      await session.press("j");
      await harness.pressAndWaitForText(session, ["shift", "e"], /╭─ Edit note -/, {
        timeout: 5_000,
      });
      await session.click(/Esc cancel/);
      await harness.waitForSnapshot(session, (text) => !text.includes("╭─ Edit note -"), 5_000);
      await session.press("j");
      const keyboardReply = await harness.pressAndWaitForText(
        session,
        ["shift", "r"],
        /╭─ Reply -/,
        {
          timeout: 5_000,
        },
      );

      const threadedTitles = keyboardReply
        .split("\n")
        .filter((line) => line.includes("╭─ Your note"));
      expect(threadedTitles.length).toBeGreaterThanOrEqual(2);
      expect(threadedTitles[1]!.indexOf("╭")).toBeGreaterThan(threadedTitles[0]!.indexOf("╭"));

      await session.click(/Esc cancel/);
      await harness.waitForSnapshot(session, (text) => !text.includes("╭─ Reply -"), 5_000);
      await session.press("j");
      await session.press("j");
      await session.press("j");
      await selectNoteByBody("Nested reply.");
      await session.click(/delete/);
      const deletedLeaf = await harness.waitForSnapshot(
        session,
        (text) => !text.includes("Nested reply."),
        5_000,
      );
      expect(deletedLeaf).not.toContain("Nested reply.");
    } finally {
      session.close();
    }
  });

  test("mouse range across replacement sides opens and saves the exact multiline draft", async () => {
    const fixture = harness.createWideCharacterFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "unified"],
      cols: 110,
      rows: 22,
    });

    try {
      const initial = await session.waitForText(/export const plain = 'after';/, {
        timeout: 15_000,
      });
      const oldEndRow = lineIndexOf(initial, "export const plain = 'before';") - 1;
      const newStartRow = lineIndexOf(initial, "export const wide = '한국어';") - 1;
      expect(oldEndRow).toBeGreaterThan(0);
      expect(newStartRow).toBe(oldEndRow + 1);

      await dragMouse(session, 12, oldEndRow, 24, newStartRow);
      await session.waitForText(/c Comment\s+y Copy\s+Esc Clear/, { timeout: 5_000 });
      const draft = await harness.pressAndWaitForText(session, "c", /Draft note/, {
        timeout: 5_000,
      });
      expect(draft).toContain("L2 → R1");

      await session.type("Mixed replacement feedback.");
      const saved = await harness.pressAndWaitForText(session, ["ctrl", "s"], /Your note/, {
        timeout: 5_000,
      });
      expect(saved).toContain("L2 → R1");
      expect(saved).toContain("Mixed replacement feedback.");
    } finally {
      session.close();
    }
  });

  test("CJK draft notes wrap instead of scrolling out of view in a real PTY", async () => {
    const fixture = harness.createLongWrapFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 120,
      rows: 24,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      await harness.pressAndWaitForText(session, "c", /Draft note/, { timeout: 5_000 });

      // 48 characters, 86 cells: past the wrap point of any reasonable
      // composer width, and long enough that a code-unit row estimate would
      // keep the composer at one row.
      const body =
        "这个包主要是为了在普通的chatmodel外面包一层,把工具调用的编号统一转换后再返回给调用方使用";
      await session.type(body);

      // Typing and composer reflow can paint in separate frames; observe both wrapped ends.
      const draft = await harness.waitForSnapshot(
        session,
        (text) => text.includes(body.slice(0, 10)) && text.includes(body.slice(-6)),
      );
      expect(draft).toContain(body.slice(0, 10));
      expect(draft).toContain(body.slice(-6));

      const savedNote = await harness.pressAndWaitForText(session, ["ctrl", "s"], /Your note/, {
        timeout: 5_000,
      });
      expect(savedNote).toContain(body.slice(0, 10));
      expect(savedNote).toContain(body.slice(-6));
    } finally {
      session.close();
    }
  });

  test("rapid Ctrl+S presses save a draft note exactly once", async () => {
    const fixture = harness.createLongWrapFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 120,
      rows: 24,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });

      await harness.pressAndWaitForText(session, "c", /Draft note/, { timeout: 5_000 });
      await session.type("Save exactly one note.");
      await session.waitForText(/Save exactly one note\./, { timeout: 5_000 });

      // Send both Ctrl+S bytes in one PTY write so the second save request runs
      // before the draft-clearing state update commits.
      session.writeRaw("\x13\x13");
      await session.waitIdle();

      const saved = await session.waitForText(/Your note/, { timeout: 5_000 });
      expect(saved).toContain("Save exactly one note.");

      // A duplicated save renders numbered "Your note 1/2" cards; a single save must not.
      await sleep(250);
      const settled = await session.text({ immediate: true });
      expect(settled).not.toContain("Your note 1/");
      expect((settled.match(/Your note/g) ?? []).length).toBe(1);
    } finally {
      session.close();
    }
  });

  test("late textarea events after a fast save do not crash the review", async () => {
    const fixture = harness.createLongWrapFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 120,
      rows: 24,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });

      await harness.pressAndWaitForText(session, "c", /Draft note/, { timeout: 5_000 });
      await session.type("Fast sav");
      await session.waitForText(/Fast sav/, { timeout: 5_000 });

      // Keep the final edits and save in one PTY write so queued textarea events can
      // arrive after the semantic draft has already been consumed.
      session.writeRaw("e.\x13");
      await session.waitIdle();

      const saved = await harness.waitForSnapshot(
        session,
        (text) => !text.includes("Draft note") && text.includes("Your note"),
      );
      expect(saved).toContain("Fast save.");
      await sleep(250);
      expect(await session.text({ immediate: true })).not.toContain("Console (Focused)");
    } finally {
      session.close();
    }
  });

  test("add-note affordance appears only after mouse movement in a real PTY", async () => {
    const fixture = harness.createScrollableFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 120,
      rows: 12,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      await moveMouse(session, 8, 5);
      await session.waitForText(/\[\+\]/, { timeout: 5_000 });

      await session.scrollDown(2);
      const afterWheel = await harness.waitForSnapshot(
        session,
        (text) => !text.includes("[+]"),
        5_000,
      );
      expect(afterWheel).not.toContain("[+]");

      await sleep(250);
      const afterWheelIdle = await session.text({ immediate: true });
      expect(afterWheelIdle).not.toContain("[+]");

      await moveMouse(session, 9, 5);
      await session.waitForText(/\[\+\]/, { timeout: 5_000 });

      const afterKeyboard = await harness.pressAndWaitForSnapshot(
        session,
        "down",
        (text) => !text.includes("[+]"),
        5_000,
      );
      expect(afterKeyboard).not.toContain("[+]");

      await sleep(250);
      const afterKeyboardIdle = await session.text({ immediate: true });
      expect(afterKeyboardIdle).not.toContain("[+]");
    } finally {
      session.close();
    }
  });

  test("a single Escape cancels a freshly opened empty draft note", async () => {
    const fixture = harness.createMultiHunkFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 120,
      rows: 20,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      // Open an empty draft via the keyboard and immediately cancel it. The very first Escape must
      // close it — a regression once required two presses because the focus area had not yet
      // settled to the note when the first Escape arrived.
      await harness.pressAndWaitForText(session, "c", /Draft note/, { timeout: 5_000 });

      const cancelled = await harness.pressAndWaitForSnapshot(
        session,
        "escape",
        (text) => !text.includes("Draft note"),
        5_000,
      );

      expect(cancelled).not.toContain("Draft note");
    } finally {
      session.close();
    }
  });

  test("clicked add-note drafts can cancel and save with keyboard shortcuts", async () => {
    const fixture = harness.createLongWrapFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 120,
      rows: 20,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      await revealAddNoteAffordance(session, 8, [4, 5]);
      await harness.clickAndWaitForText(session, /\[\+\]/, /Draft note/, { timeout: 5_000 });
      await session.type("Cancel this shortcut draft.");
      await session.type("\x1b");
      const cancelled = await harness.waitForSnapshot(
        session,
        (text) => !text.includes("Draft note") && !text.includes("Cancel this shortcut draft."),
        5_000,
      );

      expect(cancelled).not.toContain("Your note");

      await revealAddNoteAffordance(session, 8, [4, 5]);
      await harness.clickAndWaitForText(session, /\[\+\]/, /Draft note/, { timeout: 5_000 });
      await session.type("Save this shortcut draft.");
      const saved = await harness.pressAndWaitForText(session, ["ctrl", "s"], /Your note/, {
        timeout: 5_000,
      });

      expect(saved).toContain("Save this shortcut draft.");
    } finally {
      session.close();
    }
  });

  test("clicking unified-mode add-note affordances can save draft notes", async () => {
    const fixture = harness.createLongWrapFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "unified"],
      cols: 100,
      rows: 20,
    });

    try {
      const initial = await session.waitForText(/this is a very long/, {
        timeout: 15_000,
      });
      const targetRow = lineIndexOf(initial, "this is a very long");
      expect(targetRow).toBeGreaterThan(0);

      await revealAddNoteNear(session, targetRow);
      await harness.clickAndWaitForText(session, /\[\+\]/, /Draft note/, { timeout: 5_000 });
      await session.type("Save this unified draft.");
      const saved = await harness.pressAndWaitForText(session, ["ctrl", "s"], /Your note/, {
        timeout: 5_000,
      });

      expect(saved).toContain("Save this unified draft.");
    } finally {
      session.close();
    }
  });

  test("clicking deletion-only add-note affordances can save draft notes", async () => {
    const fixture = harness.createDeletionOnlyFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 120,
      rows: 16,
    });

    try {
      const initial = await session.waitForText(/removeMe/, {
        timeout: 15_000,
      });
      const targetRow = lineIndexOf(initial, "removeMe");
      expect(targetRow).toBeGreaterThan(0);

      await revealAddNoteNear(session, targetRow);
      await harness.clickAndWaitForText(session, /\[\+\]/, /Draft note/, { timeout: 5_000 });
      await session.type("Save this deletion draft.");
      const saved = await harness.pressAndWaitForText(session, ["ctrl", "s"], /Your note/, {
        timeout: 5_000,
      });

      expect(saved).toContain("Save this deletion draft.");
    } finally {
      session.close();
    }
  });

  test("clicking context-row add-note affordances can save draft notes", async () => {
    const fixture = harness.createDeletionOnlyFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 120,
      rows: 16,
    });

    try {
      const initial = await session.waitForText(/keep = true/, {
        timeout: 15_000,
      });
      const targetRow = lineIndexOf(initial, "keep = true");
      expect(targetRow).toBeGreaterThan(0);

      // Put the keyboard cursor on the deletion, then click the separate context row. Opening the
      // clicked draft must preserve the clicked row rather than the old keyboard-cursor anchor.
      await session.press("down");
      const beforeDraft = await session.text({ immediate: true });
      const clickedRowBefore = lineIndexOf(beforeDraft, "keep = true");
      await revealAddNoteOnRow(session, clickedRowBefore);
      await harness.clickAndWaitForText(session, /\[\+\]/, /Draft note/, { timeout: 5_000 });
      await sleep(100);
      const withDraft = await session.text({ immediate: true });
      expect(lineIndexOf(withDraft, "keep = true")).toBe(clickedRowBefore);
      expect(lineIndexOf(withDraft, "Draft note")).toBeGreaterThan(clickedRowBefore);

      await session.type("Save this context draft.");
      const saved = await harness.pressAndWaitForText(session, ["ctrl", "s"], /Your note/, {
        timeout: 5_000,
      });

      expect(saved).toContain("Save this context draft.");
    } finally {
      session.close();
    }
  });

  test("draft note focus blocks app shortcuts until cancelled", async () => {
    const fixture = harness.createMultiHunkFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 104,
      rows: 12,
    });

    try {
      const initial = await session.waitForText(/line1 = 100/, {
        timeout: 15_000,
      });
      expect(initial).not.toContain("line60 = 6000");

      await harness.pressAndWaitForText(session, "c", /Draft note/, { timeout: 5_000 });
      await session.type("Keep focus here");
      const whileFocused = await harness.pressAndWaitForSnapshot(
        session,
        "]",
        (text) => text.includes("Keep focus here]") && !text.includes("line60 = 6000"),
        5_000,
      );
      expect(whileFocused).toContain("Draft note");

      // Cancel from the focused editor so the tight viewport can keep the target line fixed even
      // when the form's action row is intentionally below the visible bounds.
      await harness.pressAndWaitForSnapshot(
        session,
        "escape",
        (text) => !text.includes("Draft note"),
        5_000,
      );
      const afterCancel = await harness.pressAndWaitForSnapshot(
        session,
        "]",
        (text) => text.includes("line60 = 6000"),
        5_000,
      );

      expect(afterCancel).not.toContain("Keep focus here]");
    } finally {
      session.close();
    }
  });

  test("draft note focus blocks pager shortcuts until cancelled", async () => {
    const fixture = harness.createPagerPatchFixture();
    const session = await harness.launchHunk({
      args: ["patch", fixture.patchFile, "--pager"],
      cols: 120,
      rows: 20,
    });

    try {
      const initial = await session.waitForText(/before_01/, { timeout: 15_000 });
      const targetRow = lineIndexOf(initial, "before_01");
      const sidebarRow = /\bM scroll\.ts\s+\+40 -40/;

      expect(targetRow).toBeGreaterThan(0);
      expect(initial).not.toMatch(sidebarRow);

      await revealAddNoteNear(session, targetRow);
      await harness.clickAndWaitForText(session, /\[\+\]/, /Draft note/, { timeout: 5_000 });
      await session.type("sidebar-trigger text");
      const whileFocused = await harness.waitForSnapshot(
        session,
        (text) => text.includes("Draft note") && text.includes("sidebar-trigger text"),
        5_000,
      );

      expect(whileFocused).not.toMatch(sidebarRow);

      await session.click(/Esc cancel/);
      await harness.waitForSnapshot(session, (text) => !text.includes("Draft note"), 5_000);
      const afterCancel = await harness.pressAndWaitForSnapshot(
        session,
        "s",
        (text) => sidebarRow.test(text),
        5_000,
      );

      expect(afterCancel).toMatch(sidebarRow);
    } finally {
      session.close();
    }
  });

  test("multiple add-note drafts can be saved on one hunk", async () => {
    const fixture = harness.createDeletionOnlyFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 120,
      rows: 20,
    });

    try {
      const initial = await session.waitForText(/keep = true/, {
        timeout: 15_000,
      });
      const contextRow = lineIndexOf(initial, "keep = true");
      expect(contextRow).toBeGreaterThan(0);

      await revealAddNoteOnRow(session, contextRow);
      await harness.clickAndWaitForText(session, /\[\+\]/, /Draft note/, { timeout: 5_000 });
      await session.type("First note on the context row.");
      await session.press(["ctrl", "s"]);
      const firstSaved = await session.waitForText(/First note on the context row\./, {
        timeout: 5_000,
      });
      const deletionRow = lineIndexOf(firstSaved, "removeMe");
      expect(deletionRow).toBeGreaterThan(0);

      await revealAddNoteNear(session, deletionRow);
      await harness.clickAndWaitForText(session, /\[\+\]/, /Draft note/, { timeout: 5_000 });
      await session.type("Second note on the deletion row.");
      await session.press(["ctrl", "s"]);
      const secondSaved = await session.waitForText(/Second note on the deletion row\./, {
        timeout: 5_000,
      });

      expect(secondSaved).toContain("First note on the context row.");
    } finally {
      session.close();
    }
  });

  test("keystrokes that arrive with the draft-opening key land in the note", async () => {
    const fixture = harness.createScrollableFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "unified"],
      cols: 120,
      rows: 26,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });
      await harness.ensureKeyboardIsLive(session);
      await session.press("down");

      // One PTY write: the draft-opening key and the body arrive as a single
      // chunk, so the characters are routed before the editor can mount.
      session.writeRaw("cbeta");
      const snapshot = await session.waitForText("beta");

      expect(snapshot).toContain("Draft note");
      expect(snapshot).toContain("beta");
    } finally {
      session.close();
    }
  });

  test("input held for a mounting draft survives an immediate save", async () => {
    const fixture = harness.createScrollableFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "unified"],
      cols: 120,
      rows: 26,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });
      await harness.ensureKeyboardIsLive(session);
      await session.press("down");

      session.writeRaw("cbeta\u0013");
      const snapshot = await harness.waitForSnapshot(
        session,
        (text) => text.includes("beta") && !text.includes("Draft note"),
      );

      expect(snapshot).not.toContain("Draft note");
      expect(snapshot).toContain("beta");
    } finally {
      session.close();
    }
  });

  test("a command key in the same chunk as the draft key keeps the note focused", async () => {
    const fixture = harness.createScrollableFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "unified"],
      cols: 120,
      rows: 26,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });
      await harness.ensureKeyboardIsLive(session);
      await session.press("down");
      await session.waitIdle({ timeout: 500 });

      // 's' is a global command (toggle sidebar). In the same chunk as the draft
      // key it must not run, and it must not leave the draft open without the
      // keyboard: that state swallows every later keystroke and cannot be left
      // with Escape.
      session.writeRaw("cs");
      await session.waitForText("Draft note");
      session.writeRaw("check");
      await session.waitForText("scheck");
      const saved = await harness.pressAndWaitForSnapshot(
        session,
        ["ctrl", "s"],
        (text) => text.includes("scheck") && !text.includes("Draft note"),
      );
      expect(saved).not.toContain("Draft note");
      expect(saved).toContain("scheck");
    } finally {
      session.close();
    }
  });

  test("mouse-opened drafts retain typing from the same input chunk", async () => {
    const fixture = harness.createDeletionOnlyFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "unified"],
      cols: 120,
      rows: 26,
    });
    try {
      await session.waitForText("keep = true");
      await harness.ensureKeyboardIsLive(session);
      const initial = await session.text({ immediate: true });
      await revealAddNoteOnRow(session, lineIndexOf(initial, "keep = true"));
      const rows = session
        .getTerminalData()
        .lines.map((line) => line.spans.map((span) => span.text).join(""));
      const y = rows.findIndex((row) => row.includes("[+]"));
      expect(y).toBeGreaterThanOrEqual(0);
      const x = rows[y]!.indexOf("[+]") + 1;
      // Mouse down, mouse up, and typing share one write with no mount delay.
      session.writeRaw(`\u001b[<0;${x + 1};${y + 1}M\u001b[<0;${x + 1};${y + 1}msmouse`);
      const draft = await session.waitForText("smouse");
      expect(draft).toContain("Draft note");
      await harness.pressAndWaitForSnapshot(
        session,
        ["ctrl", "s"],
        (text) => text.includes("smouse") && !text.includes("Draft note"),
      );
    } finally {
      session.close();
    }
  });

  test("cancelling a mounting draft discards its buffered text", async () => {
    const fixture = harness.createScrollableFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "unified"],
      cols: 120,
      rows: 26,
    });
    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/);
      await harness.ensureKeyboardIsLive(session);
      await session.press("down");
      // CSI-u Escape avoids ambiguity with legacy Alt-prefixed typing.
      session.writeRaw("cdiscarded\u001b[27u");
      await session.waitIdle({ timeout: 500 });
      session.writeRaw("ckept\u0013");
      const saved = await harness.waitForSnapshot(
        session,
        (text) => text.includes("kept") && !text.includes("Draft note"),
      );
      expect(saved).not.toContain("discarded");
    } finally {
      session.close();
    }
  });

  test("clicking diff add-note affordances can cancel and save draft notes", async () => {
    const fixture = harness.createLongWrapFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 120,
      rows: 20,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      await revealAddNoteAffordance(session, 8, [4, 5]);
      await harness.clickAndWaitForText(session, /\[\+\]/, /Draft note/, { timeout: 5_000 });
      await session.type("Cancel this draft.");
      await session.click(/Esc cancel/);
      const cancelled = await harness.waitForSnapshot(
        session,
        (text) => !text.includes("Draft note") && !text.includes("Cancel this draft."),
        5_000,
      );

      expect(cancelled).not.toContain("Your note");

      await revealAddNoteAffordance(session, 8, [4, 5]);
      await harness.clickAndWaitForText(session, /\[\+\]/, /Draft note/, { timeout: 5_000 });
      await session.type("Save this clicked draft.");
      const saved = await harness.clickAndWaitForText(session, /Ctrl\+S save/, /Your note/, {
        timeout: 5_000,
      });

      expect(saved).toContain("Save this clicked draft.");
    } finally {
      session.close();
    }
  });
});
