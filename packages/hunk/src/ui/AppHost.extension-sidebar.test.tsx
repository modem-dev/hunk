import { execSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { KeyEvent, type ParsedKey } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { removeTestDirectory } from "../../../../test/helpers/filesystem";
import { loadAppBootstrap as loadCoreAppBootstrap } from "../core/changeset/loaders";

import type { AppBootstrap } from "../app/types";
import { getBundledVcsCatalog } from "../app/vcsCatalog";
import { loadStartupExtensions } from "../extensions/startup";
import { TestAppHost as AppHost } from "../../../../test/helpers/app-host";

/** Specialize the core loader result with extension state assigned by these tests. */
function loadAppBootstrap(...args: Parameters<typeof loadCoreAppBootstrap>): Promise<AppBootstrap> {
  const [input, options] = args;
  return loadCoreAppBootstrap(input, {
    vcsCatalog: getBundledVcsCatalog(),
    ...options,
  }) as Promise<AppBootstrap>;
}

/**
 * Extension-contributed sidebar views, mounted through the real load path: a
 * fixture file on disk, dynamically imported, its `react` served by the host
 * runtime module shim. That import route is the point — hooks inside the
 * fixture only work if the component landed on the host's React instance.
 */

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await removeTestDirectory(dir);
  }
});

function createTempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** Build one key event to publish without allowing a render between input events. */
function createTestKeyEvent(fields: Partial<ParsedKey>): KeyEvent {
  return new KeyEvent({
    name: "",
    sequence: "",
    raw: "",
    ctrl: false,
    meta: false,
    option: false,
    shift: false,
    number: false,
    eventType: "press",
    source: "raw",
    ...fields,
  });
}

/** Create a Git checkout with two committed files carrying working-tree changes. */
function createTestRepo(prefix: string) {
  const repo = createTempDir(prefix);
  execSync("git init && git config user.email test@test && git config user.name test", {
    cwd: repo,
    stdio: "ignore",
  });
  writeFileSync(join(repo, "alpha.txt"), "one\n");
  writeFileSync(join(repo, "beta.txt"), "one\n");
  execSync("git add . && git commit -m init", { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "alpha.txt"), "one\ntwo\n");
  writeFileSync(join(repo, "beta.txt"), "one\ntwo\n");
  return repo;
}

function readProbeLog(logPath: string) {
  try {
    return readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

async function flush(setup: Awaited<ReturnType<typeof testRender>>) {
  await act(async () => {
    await setup.renderOnce();
    await Bun.sleep(0);
    await setup.renderOnce();
  });
}

/** Render frames until a condition holds, and fail loudly when it never does. */
async function flushUntil(
  setup: Awaited<ReturnType<typeof testRender>>,
  predicate: () => boolean,
  description: string,
  timeoutMs = 4_000,
) {
  const deadline = Date.now() + timeoutMs;

  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for ${description}.`);
    }

    await flush(setup);
    await act(async () => {
      await Bun.sleep(20);
    });
  }
}

/** Launch a bootstrap whose extensions come from one `--extension` fixture path. */
async function launchWithExtension(
  repo: string,
  extPath: string,
  mode: "split" | "unified" = "unified",
): Promise<AppBootstrap> {
  const bootstrap = await loadAppBootstrap(
    { kind: "vcs", staged: false, options: { mode, extensionPaths: [extPath] } },
    { cwd: repo },
  );
  bootstrap.extensions = await loadStartupExtensions({
    extensions: { enabled: true, paths: [], repoPaths: [], extensionConfigs: {} },
    cwd: repo,
    cliExtensionPaths: [extPath],
  });
  expect(bootstrap.extensions.issues).toEqual([]);
  return bootstrap;
}

/** Mount one AppHost at a sidebar-wide size, run the body, and tear down. */
async function withAppHost(
  bootstrap: AppBootstrap,
  body: (setup: Awaited<ReturnType<typeof testRender>>) => Promise<void>,
  width = 240,
) {
  // Sidebars need the 240-column default; edge-specific tests may request a narrower viewport.
  const setup = await testRender(<AppHost bootstrap={bootstrap} />, { width, height: 30 });

  try {
    await flush(setup);
    await body(setup);
  } finally {
    await act(async () => {
      setup.renderer.destroy();
    });
  }
}

describe("extension sidebar views", () => {
  test("a command key opens an extra sidebar beside the built-in one", async () => {
    const repo = createTestRepo("hunk-ext-sidebar-");
    // Outside the repo, so the fixture and its log never join the review as
    // untracked files and the visible file count stays the two changed files.
    const extDir = createTempDir("hunk-ext-sidebar-ext-");
    const logPath = join(extDir, "probe.log");
    const extPath = join(extDir, "ext.ts");
    // `useState`/`useEffect` prove the fixture's `react` is the host instance:
    // hooks on a second React copy would throw an invalid-hook-call error. The
    // view opens through a registered command's key rather than by default —
    // the whole point of the command system — and its effect drives
    // `selectFile`, which comes back through the ordinary `selection_changed`
    // event.
    writeFileSync(
      extPath,
      `import { appendFileSync } from "node:fs";\n` +
        `import { createElement, useEffect, useState } from "react";\n` +
        `export default function (hunk) {\n` +
        `  hunk.on("selection_changed", (payload) => {\n` +
        `    appendFileSync(${JSON.stringify(logPath)}, "selection " + payload.fileId + "\\n");\n` +
        `  });\n` +
        `  hunk.registerSidebarView({\n` +
        `    id: "probe",\n` +
        `    title: "Probe",\n` +
        `    component: (props) => {\n` +
        `      const [mounted] = useState(true);\n` +
        `      const target = props.files[1];\n` +
        `      useEffect(() => {\n` +
        `        if (target) {\n` +
        `          appendFileSync(${JSON.stringify(logPath)}, "target " + target.id + "\\n");\n` +
        `          props.actions.selectFile(target.id);\n` +
        `        }\n` +
        `      }, [target && target.id]);\n` +
        `      return createElement("text", {\n` +
        `        content: "EXTSIDEBAR files=" + props.files.length + " mounted=" + mounted,\n` +
        `        style: { fg: props.theme.text, bg: props.theme.panel },\n` +
        `      });\n` +
        `    },\n` +
        `  });\n` +
        `  hunk.registerCommand({ id: "toggle-probe", title: "Toggle probe", key: "X" }, (ctx) => {\n` +
        `    ctx.sidebars.toggle("probe");\n` +
        `  });\n` +
        `}\n`,
    );

    const bootstrap = await launchWithExtension(repo, extPath);
    await withAppHost(bootstrap, async (setup) => {
      // Before the command fires, only the built-in file navigation is open.
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("alpha.txt"),
        "the built-in sidebar to render",
      );
      expect(setup.captureCharFrame()).not.toContain("EXTSIDEBAR");

      await act(async () => {
        await setup.mockInput.typeText("X");
      });
      await flushUntil(
        setup,
        () => {
          const frame = setup.captureCharFrame();
          return frame.includes("EXTSIDEBAR files=2 mounted=true") && frame.includes("alpha.txt");
        },
        "the command to open the extension sidebar beside the built-in one",
      );

      // The effect-driven action lands as a real selection change: the id the
      // component targeted is the id the lifecycle event reports.
      await flushUntil(
        setup,
        () => {
          const log = readProbeLog(logPath);
          const target = log.find((line) => line.startsWith("target "))?.slice("target ".length);
          return target !== undefined && log.includes(`selection ${target}`);
        },
        "the sidebar action to drive selection_changed",
      );

      // The same key closes it again.
      await act(async () => {
        await setup.mockInput.typeText("X");
      });
      await flushUntil(
        setup,
        () => !setup.captureCharFrame().includes("EXTSIDEBAR"),
        "the command to close the extension sidebar",
      );
    });
  });

  test("a pane with available stays active until it is rejected or closed", async () => {
    const repo = createTestRepo("hunk-ext-active-pane-");
    // Untracked files follow the two tracked ones, so `]` visits accepted, accepted, rejected.
    writeFileSync(join(repo, "gamma.txt"), "one\n");
    const extPath = join(createTempDir("hunk-ext-active-pane-ext-"), "ext.ts");
    writeFileSync(
      extPath,
      `import { createElement } from "react";\n` +
        `const pathOf = ({ files, selectedFileId }) => files.find((file) => file.id === selectedFileId)?.path;\n` +
        `export default function (hunk) {\n` +
        `  hunk.registerPane({\n` +
        `    id: "active",\n` +
        `    placement: "right",\n` +
        `    width: { preferred: 24, min: 12 },\n` +
        `    defaultOpen: true,\n` +
        `    available: (context) => pathOf(context) !== "gamma.txt",\n` +
        `    component: (props) => createElement("text", {}, "ACTIVE " + pathOf(props)),\n` +
        `  });\n` +
        `  hunk.registerCommand({ id: "toggle-active", title: "Toggle", key: "X" }, (ctx) => {\n` +
        `    ctx.panes.toggle("active");\n` +
        `  });\n` +
        `}\n`,
    );

    await withAppHost(await launchWithExtension(repo, extPath), async (setup) => {
      const paneText = (path: string) => `ACTIVE ${path}`;
      /** Find the pane's text on screen, or null while the pane is hidden. */
      const locatePane = () => {
        const rows = setup.captureCharFrame().split("\n");
        const y = rows.findIndex((row) => row.includes("ACTIVE "));
        return y < 0 ? null : { x: rows[y]!.indexOf("ACTIVE "), y, row: rows[y]! };
      };
      /** Read the divider glyph immediately left of the pane. */
      const dividerGlyph = () => {
        const pane = locatePane();
        return pane?.row[pane.x - 1];
      };
      const showsPane = (path: string) => locatePane()?.row.includes(paneText(path)) ?? false;
      const press = (key: string) => act(async () => setup.mockInput.typeText(key));
      const activate = async () => {
        const pane = locatePane()!;
        await act(async () => setup.mockMouse.click(pane.x + 5, pane.y));
        await flushUntil(setup, () => dividerGlyph() === "┃", "the pressed pane to become active");
      };

      await flushUntil(setup, () => showsPane("alpha.txt"), "the pane beside the first file");
      expect(dividerGlyph()).toBe("│");
      await activate();

      await press("]");
      await flushUntil(setup, () => showsPane("beta.txt"), "the pane to follow the selection");
      expect(dividerGlyph()).toBe("┃");

      await press("]");
      await flushUntil(setup, () => locatePane() === null, "the rejected pane to step aside");
      await press("[");
      await flushUntil(setup, () => showsPane("beta.txt"), "the pane to return");
      expect(dividerGlyph()).toBe("│");

      await activate();
      await press("X");
      await flushUntil(setup, () => locatePane() === null, "the pane to close");
      await press("X");
      await flushUntil(setup, () => showsPane("beta.txt"), "the pane to reopen");
      expect(dividerGlyph()).toBe("│");
    });
  });

  test("injects the user's resolved command bindings into a sidebar view", async () => {
    const repo = createTestRepo("hunk-ext-sidebar-keybindings-");
    const extPath = join(createTempDir("hunk-ext-sidebar-keybindings-ext-"), "ext.ts");
    writeFileSync(
      extPath,
      `import { createElement } from "react";\n` +
        `export default function (hunk) {\n` +
        `  hunk.registerSidebarView({\n` +
        `    id: "keys",\n` +
        `    defaultOpen: true,\n` +
        `    component: (props) => createElement("box", { style: { flexDirection: "column" } },\n` +
        `      createElement("text", {\n` +
        `        content: "EXTKEYS " + props.keybindings.getKeys("hunk.review.nextFile").join(",") +\n` +
        `          " matched=" + props.keybindings.matches({ name: "n", ctrl: true }, "hunk.review.nextFile"),\n` +
        `      }),\n` +
        `      createElement("text", {\n` +
        `        content: "BLOCKED " + (props.keybindings.getKeys("ext.blocked").join(",") || "none"),\n` +
        `      }),\n` +
        `    ),\n` +
        `  });\n` +
        `  hunk.registerCommand({ id: "blocked", title: "Blocked", key: "s" }, () => {});\n` +
        `}\n`,
    );

    const bootstrap = await launchWithExtension(repo, extPath);
    bootstrap.keybindings = { "hunk.review.nextFile": "ctrl+n" };
    await withAppHost(bootstrap, async (setup) => {
      await flushUntil(
        setup,
        () => {
          const frame = setup.captureCharFrame();
          return frame.includes("EXTKEYS ctrl+n matched=true") && frame.includes("BLOCKED none");
        },
        "the sidebar to receive the remapped command manager",
      );
    });
  });

  test("a legacy sidebar view can mutate its own files array", async () => {
    const repo = createTestRepo("hunk-ext-sidebar-legacy-files-");
    const extPath = join(createTempDir("hunk-ext-sidebar-legacy-files-ext-"), "ext.ts");
    // The deprecated contract declares `files` as a mutable array, so a legacy
    // view may sort or extend it in place. That must neither throw nor leak
    // into the readonly projection modern panes receive.
    writeFileSync(
      extPath,
      `import { createElement } from "react";\n` +
        `export default function (hunk) {\n` +
        `  hunk.registerSidebarView({\n` +
        `    id: "legacy",\n` +
        `    defaultOpen: true,\n` +
        `    component: (props) => {\n` +
        `      const files = props.files;\n` +
        `      files.sort((a, b) => b.path.localeCompare(a.path));\n` +
        `      files.push(files[0]);\n` +
        `      return createElement("text", {\n` +
        `        content: "LEGACY n=" + files.length + " " + files[0].path,\n` +
        `      });\n` +
        `    },\n` +
        `  });\n` +
        `  hunk.registerPane({\n` +
        `    id: "modern",\n` +
        `    placement: "right",\n` +
        `    defaultOpen: true,\n` +
        `    component: (props) => createElement("text", {\n` +
        `      content: "MODERN " + Object.isFrozen(props.files) + " n=" + props.files.length +\n` +
        `        " " + props.files[0].path,\n` +
        `    }),\n` +
        `  });\n` +
        `}\n`,
    );

    const bootstrap = await launchWithExtension(repo, extPath);
    await withAppHost(bootstrap, async (setup) => {
      await flushUntil(
        setup,
        () => {
          const frame = setup.captureCharFrame();
          return (
            frame.includes("LEGACY n=3 beta.txt") && frame.includes("MODERN true n=2 alpha.txt")
          );
        },
        "the legacy sidebar to mutate a copy while the modern pane keeps the host projection",
      );
    });
  });

  test("a command handler sees the current review selection", async () => {
    const repo = createTestRepo("hunk-ext-selection-");
    // Outside the repo, so the fixture and its log never join the review as
    // untracked files and shift the selection this test drives.
    const extDir = createTempDir("hunk-ext-selection-ext-");
    const logPath = join(extDir, "probe.log");
    const extPath = join(extDir, "ext.ts");
    // The handler reads only `ctx.selection` — no `selection_changed` handler
    // shadowing the selection into module state, which is the whole point.
    writeFileSync(
      extPath,
      `import { appendFileSync } from "node:fs";\n` +
        `export default function (hunk) {\n` +
        `  hunk.registerCommand({ id: "probe", title: "Probe selection", key: "X" }, (ctx) => {\n` +
        `    const file = ctx.selection.file;\n` +
        `    const line = ctx.selection.currentLine;\n` +
        `    appendFileSync(\n` +
        `      ${JSON.stringify(logPath)},\n` +
        `      "selection " + (file ? file.path : "none") + "#" + ctx.selection.hunkIndex +\n` +
        `        " line=" + (line ? line.side + ":" + line.line : "none") +\n` +
        `        " frozen=" + Object.isFrozen(file) + "/" + Object.isFrozen(line) + "\\n",\n` +
        `    );\n` +
        `  });\n` +
        `  hunk.registerCommand({ id: "delayed", title: "Probe delayed selection", key: "x" }, async (ctx) => {\n` +
        `    const line = ctx.selection.currentLine;\n` +
        `    await Bun.sleep(100);\n` +
        `    appendFileSync(${JSON.stringify(logPath)}, "delayed " + (line ? line.side + ":" + line.line : "none") + "\\n");\n` +
        `  });\n` +
        `}\n`,
    );

    const bootstrap = await launchWithExtension(repo, extPath);
    await withAppHost(bootstrap, async (setup) => {
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("alpha.txt"),
        "the built-in sidebar to render",
      );

      // The review opens on the first file's first hunk, and the handler sees
      // exactly that without having tracked anything itself.
      await act(async () => {
        await setup.mockInput.typeText("X");
      });
      await flushUntil(
        setup,
        () => readProbeLog(logPath).some((line) => line.startsWith("selection alpha.txt#0 line=")),
        "the command to report the startup selection",
      );
      const initialSelection = readProbeLog(logPath).find((line) =>
        line.startsWith("selection alpha.txt#0 line="),
      );
      expect(initialSelection).toMatch(/line=new:1 frozen=true\/true$/);

      // These events share one input flush. The line move updates the review
      // controller's ref before React renders, so the following command must
      // still observe line 2 instead of the previous rendered line.
      await act(async () => {
        setup.renderer.keyInput.emit("keypress", createTestKeyEvent({ name: "x", sequence: "x" }));
        setup.renderer.keyInput.emit("keypress", createTestKeyEvent({ name: "j", sequence: "j" }));
        setup.renderer.keyInput.emit("keypress", createTestKeyEvent({ name: "X", sequence: "X" }));
      });
      await flushUntil(
        setup,
        () =>
          readProbeLog(logPath).filter((line) => line.startsWith("selection alpha.txt#0")).length >=
          2,
        "the command to report the moved current line",
      );
      const alphaSelections = readProbeLog(logPath).filter((line) =>
        line.startsWith("selection alpha.txt#0"),
      );
      expect(alphaSelections[1]).toBe("selection alpha.txt#0 line=new:2 frozen=true/true");
      await flushUntil(
        setup,
        () => readProbeLog(logPath).includes("delayed new:1"),
        "the delayed handler to retain its invocation-time current line",
      );

      // Crossing into beta updates both the cursor and semantic selection in
      // one input flush. The command must receive them as one coherent address.
      await act(async () => {
        setup.renderer.keyInput.emit("keypress", createTestKeyEvent({ name: "j", sequence: "j" }));
        setup.renderer.keyInput.emit("keypress", createTestKeyEvent({ name: "X", sequence: "X" }));
      });
      await flushUntil(
        setup,
        () =>
          readProbeLog(logPath).some((line) =>
            /^selection beta\.txt#0 line=new:1 frozen=true\/true$/.test(line),
          ),
        "the command to report the current line and selection after crossing files",
      );
    });
  });

  test("a command handler snapshots complete saved notes from the shared review store", async () => {
    const repo = createTestRepo("hunk-ext-review-snapshot-");
    const extDir = createTempDir("hunk-ext-review-snapshot-ext-");
    const snapshotPath = join(extDir, "snapshot.json");
    const extPath = join(extDir, "ext.ts");
    writeFileSync(
      extPath,
      `import { writeFileSync } from "node:fs";\n` +
        `export default function (hunk) {\n` +
        `  hunk.registerCommand({ id: "snapshot", title: "Snapshot review", key: "X" }, (ctx) => {\n` +
        `    const snapshot = ctx.review.snapshot();\n` +
        `    writeFileSync(${JSON.stringify(snapshotPath)}, JSON.stringify(snapshot));\n` +
        `  });\n` +
        `}\n`,
    );

    const bootstrap = await launchWithExtension(repo, extPath);
    await withAppHost(bootstrap, async (setup) => {
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("alpha.txt"),
        "the review to render before authoring a note",
      );

      await act(async () => {
        await setup.mockInput.typeText("c");
      });
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("Draft note"),
        "the note editor to open",
      );
      await act(async () => {
        await setup.mockInput.typeText("Export this saved note.");
        await setup.mockInput.pressKeys(["\u001b[115;5u"]);
      });
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("Your note"),
        "the user note to save",
      );

      await act(async () => {
        await setup.mockInput.typeText("X");
      });
      await flushUntil(setup, () => existsSync(snapshotPath), "the extension snapshot to write");

      const snapshot = JSON.parse(readFileSync(snapshotPath, "utf8")) as {
        generation: string;
        stateRevision: number;
        files: Array<{ fileKey: string; runtimeId: string; path: string }>;
        notes: Array<{
          source: string;
          fileKey: string;
          summary: string;
          anchor: { preferred?: { side: string; line: number } };
        }>;
      };
      expect(snapshot.generation).toMatch(/^generation:p.+:\d+$/);
      expect(snapshot.stateRevision).toBeGreaterThan(0);
      expect(snapshot.files.map((file) => file.path)).toEqual(["alpha.txt", "beta.txt"]);
      expect(snapshot.files.every((file) => file.fileKey !== file.runtimeId)).toBe(true);
      expect(snapshot.notes).toHaveLength(1);
      expect(snapshot.notes[0]).toMatchObject({
        source: "user",
        fileKey: snapshot.files[0]!.fileKey,
        summary: "Export this saved note.",
        anchor: { preferred: { side: "new", line: 1 } },
      });
    });
  });

  test("a command handler reports no current line when the marker is off", async () => {
    const repo = createTestRepo("hunk-ext-selection-line-off-");
    const extDir = createTempDir("hunk-ext-selection-line-off-ext-");
    const logPath = join(extDir, "probe.log");
    const extPath = join(extDir, "ext.ts");
    writeFileSync(
      extPath,
      `import { appendFileSync } from "node:fs";\n` +
        `export default function (hunk) {\n` +
        `  hunk.registerCommand({ id: "probe", title: "Probe selection", key: "X" }, (ctx) => {\n` +
        `    appendFileSync(${JSON.stringify(logPath)}, String(ctx.selection.currentLine === null) + "\\n");\n` +
        `  });\n` +
        `}\n`,
    );

    const bootstrap = await launchWithExtension(repo, extPath);
    bootstrap.initialCursorLine = "off";
    await withAppHost(bootstrap, async (setup) => {
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("alpha.txt"),
        "the review to render with its current-line marker disabled",
      );
      await act(async () => {
        await setup.mockInput.typeText("X");
      });
      await flushUntil(
        setup,
        () => readProbeLog(logPath).includes("true"),
        "the command to receive a null current line",
      );
    });
  });

  test("files and extension panes toggle independently", async () => {
    const repo = createTestRepo("hunk-ext-sidebar-reveal-");
    const extPath = join(createTempDir("hunk-ext-sidebar-reveal-ext-"), "ext.ts");
    writeFileSync(
      extPath,
      `import { createElement } from "react";\n` +
        `export default function (hunk) {\n` +
        `  hunk.registerSidebarView({\n` +
        `    id: "probe",\n` +
        `    component: () => createElement("text", { content: "EXTSIDEBAR" }),\n` +
        `  });\n` +
        `  hunk.registerCommand({ id: "open-probe", title: "Open probe", key: "X" }, (ctx) => {\n` +
        `    ctx.sidebars.open("probe");\n` +
        `  });\n` +
        `}\n`,
    );

    const bootstrap = await launchWithExtension(repo, extPath);
    await withAppHost(bootstrap, async (setup) => {
      // The sidebar file rows carry the "M <name>" status prefix; the diff
      // pane's own headers do not, so the prefix marks the area's visibility.
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("M alpha.txt"),
        "the built-in sidebar to render",
      );

      await act(async () => {
        await setup.mockInput.typeText("s");
      });
      await flushUntil(
        setup,
        () => !setup.captureCharFrame().includes("M alpha.txt"),
        "the s key to hide the sidebar area",
      );

      // Opening an extension pane reveals only that pane; `s` closed the files
      // pane rather than hiding one shared area around both pane states.
      await act(async () => {
        await setup.mockInput.typeText("X");
      });
      await flushUntil(
        setup,
        () => {
          const frame = setup.captureCharFrame();
          return frame.includes("EXTSIDEBAR") && !frame.includes("M alpha.txt");
        },
        "the command to open only the extension pane",
      );

      await act(async () => {
        await setup.mockInput.typeText("s");
      });
      await flushUntil(
        setup,
        () => {
          const frame = setup.captureCharFrame();
          return frame.includes("EXTSIDEBAR") && frame.includes("M alpha.txt");
        },
        "the s key to reopen files without closing the extension pane",
      );

      await act(async () => {
        await setup.mockInput.typeText("s");
      });
      await flushUntil(
        setup,
        () => {
          const frame = setup.captureCharFrame();
          return frame.includes("EXTSIDEBAR") && !frame.includes("M alpha.txt");
        },
        "the s key to close files without closing the extension pane",
      );
    });
  });

  test("the Extensions menu lists a registered command and runs it", async () => {
    const repo = createTestRepo("hunk-ext-sidebar-menu-");
    const extPath = join(createTempDir("hunk-ext-sidebar-menu-ext-"), "ext.ts");
    // The command ships without a key on purpose: the menu is the only way to
    // reach it, which is exactly the mouse/keyboard parity the menu restores.
    writeFileSync(
      extPath,
      `import { createElement } from "react";\n` +
        `export default function (hunk) {\n` +
        `  hunk.registerSidebarView({\n` +
        `    id: "probe",\n` +
        `    component: () => createElement("text", { content: "EXTSIDEBAR" }),\n` +
        `  });\n` +
        `  hunk.registerCommand({ id: "open-probe", title: "Open the probe pane" }, (ctx) => {\n` +
        `    ctx.sidebars.open("probe");\n` +
        `  });\n` +
        `}\n`,
    );

    const bootstrap = await launchWithExtension(repo, extPath);
    await withAppHost(bootstrap, async (setup) => {
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("alpha.txt"),
        "the built-in sidebar to render",
      );
      expect(setup.captureCharFrame()).toContain("Extensions");

      // F10 opens the File menu; four steps right lands on Extensions, which
      // only exists because the extension registered a command.
      await act(async () => {
        await setup.mockInput.pressKey("F10");
      });
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("Toggle files/filter focus"),
        "the menu bar to open",
      );

      for (let step = 0; step < 4; step += 1) {
        await act(async () => {
          await setup.mockInput.pressArrow("right");
        });
        await flush(setup);
      }
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("Open the probe pane"),
        "the Extensions menu to list the registered command",
      );

      await act(async () => {
        await setup.mockInput.pressEnter();
      });
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("EXTSIDEBAR"),
        "the menu entry to run the extension's handler",
      );
    });
  });

  test("a replacesDefault view stands in for the built-in file navigation", async () => {
    const repo = createTestRepo("hunk-ext-sidebar-replace-");
    const extPath = join(createTempDir("hunk-ext-sidebar-replace-ext-"), "ext.ts");
    writeFileSync(
      extPath,
      `import { createElement } from "react";\n` +
        `export default function (hunk) {\n` +
        `  hunk.registerSidebarView({\n` +
        `    id: "replacement",\n` +
        `    replacesDefault: true,\n` +
        `    component: () => createElement("text", { content: "REPLACEMENT SIDEBAR" }),\n` +
        `  });\n` +
        `}\n`,
    );

    const bootstrap = await launchWithExtension(repo, extPath);
    await withAppHost(bootstrap, async (setup) => {
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("REPLACEMENT SIDEBAR"),
        "the replacement sidebar to render by default",
      );
    });
  });

  test("one registered pane owns the named files slot", async () => {
    const repo = createTestRepo("hunk-ext-sidebar-replacement-owner-");
    const extPath = join(createTempDir("hunk-ext-sidebar-replacement-owner-ext-"), "ext.ts");
    writeFileSync(
      extPath,
      `import { createElement } from "react";\n` +
        `export default function (hunk) {\n` +
        `  hunk.registerPane({\n` +
        `    id: "first-files",\n` +
        `    replaces: "hunk:files",\n` +
        `    component: () => createElement("text", { content: "FIRST FILES PANE" }),\n` +
        `  });\n` +
        `  hunk.registerPane({\n` +
        `    id: "second-files",\n` +
        `    replaces: "hunk:files",\n` +
        `    component: () => createElement("text", { content: "SECOND FILES PANE" }),\n` +
        `  });\n` +
        `}\n`,
    );

    const bootstrap = await launchWithExtension(repo, extPath);
    await withAppHost(bootstrap, async (setup) => {
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("FIRST FILES PANE"),
        "the first registered files replacement to own the slot",
      );
      expect(setup.captureCharFrame()).not.toContain("SECOND FILES PANE");

      await act(async () => {
        await setup.mockInput.typeText("s");
      });
      await flushUntil(
        setup,
        () => !setup.captureCharFrame().includes("FIRST FILES PANE"),
        "the files command to close the slot owner",
      );
      expect(setup.captureCharFrame()).not.toContain("SECOND FILES PANE");

      await act(async () => {
        await setup.mockInput.typeText("s");
      });
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("FIRST FILES PANE"),
        "the files command to reopen the same named slot owner",
      );
      expect(setup.captureCharFrame()).not.toContain("SECOND FILES PANE");
    });
  });

  test("the View menu reflects the files slot instead of an independent side pane", async () => {
    const repo = createTestRepo("hunk-ext-sidebar-menu-slot-");
    const extPath = join(createTempDir("hunk-ext-sidebar-menu-slot-ext-"), "ext.ts");
    writeFileSync(
      extPath,
      `import { createElement } from "react";\n` +
        `export default function (hunk) {\n` +
        `  hunk.registerPane({\n` +
        `    id: "files-owner",\n` +
        `    replaces: "hunk:files",\n` +
        `    component: () => createElement("text", { content: "FILES SLOT OWNER" }),\n` +
        `  });\n` +
        `  hunk.registerPane({\n` +
        `    id: "independent",\n` +
        `    placement: "right",\n` +
        `    defaultOpen: true,\n` +
        `    component: () => createElement("text", { content: "INDEPENDENT PANE" }),\n` +
        `  });\n` +
        `}\n`,
    );

    const bootstrap = await launchWithExtension(repo, extPath);
    await withAppHost(bootstrap, async (setup) => {
      await flushUntil(
        setup,
        () => {
          const frame = setup.captureCharFrame();
          return frame.includes("FILES SLOT OWNER") && frame.includes("INDEPENDENT PANE");
        },
        "both side panes to render",
      );

      await act(async () => {
        await setup.mockInput.typeText("s");
      });
      await flushUntil(
        setup,
        () => {
          const frame = setup.captureCharFrame();
          return !frame.includes("FILES SLOT OWNER") && frame.includes("INDEPENDENT PANE");
        },
        "the files slot to close without hiding the independent pane",
      );

      await act(async () => {
        await setup.mockInput.pressKey("F10");
      });
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("Toggle files/filter focus"),
        "the File menu to open",
      );
      await act(async () => {
        await setup.mockInput.pressArrow("right");
      });
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("Files pane"),
        "the View menu to open",
      );

      expect(setup.captureCharFrame()).toContain("[ ] Files pane");
      expect(setup.captureCharFrame()).not.toContain("[x] Files pane");
    });
  });

  test("the files command toggles a bottom-edge replacement at medium width", async () => {
    const repo = createTestRepo("hunk-ext-bottom-files-slot-");
    const extPath = join(createTempDir("hunk-ext-bottom-files-slot-ext-"), "ext.ts");
    writeFileSync(
      extPath,
      `import { createElement } from "react";\n` +
        `export default function (hunk) {\n` +
        `  hunk.registerPane({\n` +
        `    id: "bottom-files",\n` +
        `    placement: "bottom",\n` +
        `    height: { preferred: 1, min: 1, max: 1 },\n` +
        `    replaces: "hunk:files",\n` +
        `    component: () => createElement("text", { content: "BOTTOM FILES SLOT" }),\n` +
        `  });\n` +
        `}\n`,
    );

    const bootstrap = await launchWithExtension(repo, extPath);
    await withAppHost(
      bootstrap,
      async (setup) => {
        await flushUntil(
          setup,
          () => setup.captureCharFrame().includes("BOTTOM FILES SLOT"),
          "the bottom-edge files replacement to render",
        );

        await act(async () => {
          await setup.mockInput.typeText("s");
        });
        await flushUntil(
          setup,
          () => !setup.captureCharFrame().includes("BOTTOM FILES SLOT"),
          "the files command to close the bottom-edge replacement",
        );

        await act(async () => {
          await setup.mockInput.typeText("s");
        });
        await flushUntil(
          setup,
          () => setup.captureCharFrame().includes("BOTTOM FILES SLOT"),
          "the files command to reopen the bottom-edge replacement",
        );
      },
      180,
    );
  });

  test("closes a crashing extra view and restores the built-in sidebar", async () => {
    const repo = createTestRepo("hunk-ext-sidebar-broken-");
    const extPath = join(createTempDir("hunk-ext-sidebar-broken-ext-"), "ext.ts");
    writeFileSync(
      extPath,
      `export default function (hunk) {\n` +
        `  hunk.registerSidebarView({\n` +
        `    id: "broken",\n` +
        `    replacesDefault: true,\n` +
        `    component: () => {\n` +
        `      throw new Error("sidebar exploded");\n` +
        `    },\n` +
        `  });\n` +
        `}\n`,
    );

    const bootstrap = await launchWithExtension(repo, extPath);
    await withAppHost(bootstrap, async (setup) => {
      // The failure surfaces as a toast naming the extension; the crashed pane
      // closes and the built-in file navigation reopens in its place.
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("failed rendering"),
        "the render failure toast to appear",
      );
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("M alpha.txt"),
        "the built-in sidebar to reopen after the crash",
      );

      await act(async () => {
        await setup.mockInput.typeText("s");
      });
      await flushUntil(
        setup,
        () => !setup.captureCharFrame().includes("M alpha.txt"),
        "the s key to close the visible built-in fallback",
      );

      await act(async () => {
        await setup.mockInput.typeText("s");
      });
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("M alpha.txt"),
        "the s key to reopen the built-in fallback",
      );
    });
  });

  test("the files toggle closes a built-in fallback injected after availability failure", async () => {
    const repo = createTestRepo("hunk-ext-sidebar-availability-failure-");
    const extPath = join(createTempDir("hunk-ext-sidebar-availability-failure-ext-"), "ext.ts");
    writeFileSync(
      extPath,
      `import { createElement } from "react";\n` +
        `export default function (hunk) {\n` +
        `  hunk.registerPane({\n` +
        `    id: "broken-files",\n` +
        `    placement: "left",\n` +
        `    replaces: "hunk:files",\n` +
        `    available: () => { throw new Error("availability exploded"); },\n` +
        `    component: () => createElement("text", { content: "BROKEN FILES" }),\n` +
        `  });\n` +
        `}\n`,
    );

    const bootstrap = await launchWithExtension(repo, extPath);
    await withAppHost(bootstrap, async (setup) => {
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("availability failed"),
        "the availability failure warning to appear",
      );
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("M alpha.txt"),
        "the built-in files fallback to appear",
      );

      await act(async () => {
        await setup.mockInput.typeText("s");
      });
      await flushUntil(
        setup,
        () => !setup.captureCharFrame().includes("M alpha.txt"),
        "the files toggle to close the injected fallback",
      );

      await act(async () => {
        await setup.mockInput.typeText("s");
      });
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("M alpha.txt"),
        "the files toggle to reopen the built-in files pane",
      );
    });
  });

  test("reevaluates pane availability when filtering changes visible files", async () => {
    const repo = createTestRepo("hunk-ext-pane-availability-");
    const extPath = join(createTempDir("hunk-ext-pane-availability-ext-"), "ext.ts");
    writeFileSync(
      extPath,
      `import { createElement } from "react";\n` +
        `export default function (hunk) {\n` +
        `  hunk.registerPane({\n` +
        `    id: "two-files",\n` +
        `    placement: "bottom",\n` +
        `    height: { preferred: 1, min: 1, max: 1 },\n` +
        `    defaultOpen: true,\n` +
        `    available: ({ files }) => files.length === 2,\n` +
        `    component: () => createElement("text", { content: "TWO FILE PANE" }),\n` +
        `  });\n` +
        `}\n`,
    );

    const bootstrap = await launchWithExtension(repo, extPath);
    await withAppHost(bootstrap, async (setup) => {
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("TWO FILE PANE"),
        "the pane to be available for both visible files",
      );

      await act(async () => {
        await setup.mockInput.pressTab();
      });
      await flush(setup);
      await act(async () => {
        await setup.mockInput.typeText("alpha");
      });
      await flushUntil(
        setup,
        () => !setup.captureCharFrame().includes("TWO FILE PANE"),
        "the pane availability policy to observe the filtered file list",
      );
    });
  });

  test("moving the current line leaves a pane that does not show it alone", async () => {
    const repo = createTestRepo("hunk-ext-pane-still-");
    const extDir = createTempDir("hunk-ext-pane-still-ext-");
    const logPath = join(extDir, "probe.log");
    const extPath = join(extDir, "ext.ts");
    writeFileSync(
      extPath,
      `import { appendFileSync } from "node:fs";\n` +
        `import { createElement } from "react";\n` +
        `const log = (line) => appendFileSync(${JSON.stringify(logPath)}, line + "\\n");\n` +
        `export default function (hunk) {\n` +
        `  hunk.registerPane({\n` +
        `    id: "still",\n` +
        `    placement: "right",\n` +
        `    width: { preferred: 24, min: 12 },\n` +
        `    defaultOpen: true,\n` +
        `    component: ({ files, selectedFileId }) => {\n` +
        `      const path = files.find((file) => file.id === selectedFileId)?.path;\n` +
        `      log("still " + path);\n` +
        `      return createElement("text", {}, "STILL " + path);\n` +
        `    },\n` +
        `  });\n` +
        `  hunk.registerCommand({ id: "line", title: "Log the current line", key: "X" }, (ctx) => {\n` +
        `    log("line " + ctx.selection.currentLine?.line);\n` +
        `  });\n` +
        `}\n`,
    );

    await withAppHost(await launchWithExtension(repo, extPath), async (setup) => {
      const shows = (text: string) => () => setup.captureCharFrame().includes(text);
      await flushUntil(setup, shows("STILL alpha.txt"), "the pane beside the first file");
      /** Press one key and wait for the command that reports where the current line is. */
      const pressThenLogLine = async (key: string, line: string) => {
        await act(async () => {
          await setup.mockInput.typeText(key);
        });
        await flush(setup);
        await act(async () => {
          await setup.mockInput.typeText("X");
        });
        await flushUntil(setup, () => readProbeLog(logPath).at(-1) === line, `"${line}"`);
      };
      const paneRenders = () =>
        readProbeLog(logPath).filter((entry) => entry.startsWith("still")).length;

      await pressThenLogLine("k", "line 1");
      const rendersBefore = paneRenders();
      await pressThenLogLine("j", "line 2");
      expect(paneRenders()).toBe(rendersBefore);

      await act(async () => {
        await setup.mockInput.typeText("]");
      });
      await flushUntil(setup, shows("STILL beta.txt"), "the pane to follow the selection");
    });
  });

  test("a pane that turns a file down returns with the next file it accepts", async () => {
    const repo = createTestRepo("hunk-ext-pane-guard-");
    const extDir = createTempDir("hunk-ext-pane-guard-ext-");
    const logPath = join(extDir, "probe.log");
    const extPath = join(extDir, "ext.ts");
    // The component leans on its own `available`, so a render for the file it turned down throws.
    writeFileSync(
      extPath,
      `import { appendFileSync } from "node:fs";\n` +
        `import { createElement } from "react";\n` +
        `const pathOf = ({ files, selectedFileId }) => files.find((file) => file.id === selectedFileId)?.path;\n` +
        `export default function (hunk) {\n` +
        `  hunk.registerPane({\n` +
        `    id: "guarded",\n` +
        `    placement: "right",\n` +
        `    width: { preferred: 24, min: 12 },\n` +
        `    defaultOpen: true,\n` +
        `    available: (context) => pathOf(context) === "alpha.txt",\n` +
        `    component: (props) => {\n` +
        `      const path = pathOf(props);\n` +
        `      appendFileSync(${JSON.stringify(logPath)}, path + "\\n");\n` +
        `      if (path !== "alpha.txt") throw new Error("rendered for " + path);\n` +
        `      return createElement("text", {}, "GUARDED " + path);\n` +
        `    },\n` +
        `  });\n` +
        `}\n`,
    );

    await withAppHost(await launchWithExtension(repo, extPath), async (setup) => {
      const showsPane = () => setup.captureCharFrame().includes("GUARDED alpha.txt");
      await flushUntil(setup, showsPane, "the pane beside the file it accepts");
      await act(async () => {
        await setup.mockInput.typeText("]");
      });
      await flushUntil(setup, () => !showsPane(), "the pane to step aside");
      await act(async () => {
        await setup.mockInput.typeText("[");
      });
      await flushUntil(setup, showsPane, "the pane to come back");
      expect(new Set(readProbeLog(logPath))).toEqual(new Set(["alpha.txt"]));
    });
  });

  test("a pane that needs a selected file steps aside while a filter hides it", async () => {
    const repo = createTestRepo("hunk-ext-pane-filter-");
    const extPath = join(createTempDir("hunk-ext-pane-filter-ext-"), "ext.ts");
    writeFileSync(
      extPath,
      `import { createElement } from "react";\n` +
        `export default function (hunk) {\n` +
        `  hunk.registerPane({\n` +
        `    id: "selected-file",\n` +
        `    placement: "right",\n` +
        `    width: { preferred: 24, min: 12 },\n` +
        `    defaultOpen: true,\n` +
        `    available: ({ selectedFileId }) => selectedFileId !== null,\n` +
        `    component: ({ files, selectedFileId }) => {\n` +
        `      const file = files.find((candidate) => candidate.id === selectedFileId);\n` +
        `      return createElement("text", {}, "SELECTED " + file.path);\n` +
        `    },\n` +
        `  });\n` +
        `}\n`,
    );

    await withAppHost(await launchWithExtension(repo, extPath), async (setup) => {
      const showsPane = () => setup.captureCharFrame().includes("SELECTED alpha.txt");
      await flushUntil(setup, showsPane, "the pane beside the selected file");
      await act(async () => {
        await setup.mockInput.pressTab();
      });
      await flush(setup);
      await act(async () => {
        await setup.mockInput.typeText("beta");
      });
      await flushUntil(setup, () => !showsPane(), "the pane to step aside for the filter");
      for (let frame = 0; frame < 5; frame += 1) await flush(setup);
      expect(setup.captureCharFrame()).not.toContain("failed rendering");
    });
  });

  test("a current-line pane never renders for a file while its fresh paint is pending", async () => {
    const repo = createTestRepo("hunk-ext-line-guard-");
    const extDir = createTempDir("hunk-ext-line-guard-ext-");
    const logPath = join(extDir, "probe.log");
    const extPath = join(extDir, "ext.ts");
    // Hunk keeps this pane mounted until the new line is painted, before it can ask `available`.
    writeFileSync(
      extPath,
      `import { appendFileSync } from "node:fs";\n` +
        `import { createElement } from "react";\n` +
        `const pathOf = ({ files, selectedFileId }) => files.find((file) => file.id === selectedFileId)?.path;\n` +
        `export default function (hunk) {\n` +
        `  hunk.registerPane({\n` +
        `    id: "guarded-line",\n` +
        `    placement: "bottom",\n` +
        `    height: { preferred: 3, min: 3 },\n` +
        `    defaultOpen: true,\n` +
        `    currentLine: true,\n` +
        `    available: (context) => context.currentLine !== null && pathOf(context) === "alpha.txt",\n` +
        `    component: (props) => {\n` +
        `      const seen = pathOf(props) + ":" + (props.currentLine ? "painted" : "unpainted");\n` +
        `      appendFileSync(${JSON.stringify(logPath)}, seen + "\\n");\n` +
        `      return createElement("text", {}, "GUARDED " + pathOf(props) + ":" + props.currentLine.line);\n` +
        `    },\n` +
        `  });\n` +
        `}\n`,
    );

    // Current-line paint exists only in the split layout.
    await withAppHost(await launchWithExtension(repo, extPath, "split"), async (setup) => {
      const showsPane = () => setup.captureCharFrame().includes("GUARDED alpha.txt:");
      await flushUntil(setup, showsPane, "the pane beside the file it accepts");
      await act(async () => {
        await setup.mockInput.typeText("]");
      });
      await flushUntil(setup, () => !showsPane(), "the pane to step aside");
      await act(async () => {
        await setup.mockInput.typeText("[");
      });
      await flushUntil(setup, showsPane, "the pane to come back");
      expect(new Set(readProbeLog(logPath))).toEqual(new Set(["alpha.txt:painted"]));
    });
  });

  test("a pane that throws for a file it accepts stays closed", async () => {
    const repo = createTestRepo("hunk-ext-pane-throws-");
    const extPath = join(createTempDir("hunk-ext-pane-throws-ext-"), "ext.ts");
    writeFileSync(
      extPath,
      `import { createElement } from "react";\n` +
        `const pathOf = ({ files, selectedFileId }) => files.find((file) => file.id === selectedFileId)?.path;\n` +
        `export default function (hunk) {\n` +
        `  hunk.registerPane({\n` +
        `    id: "throws",\n` +
        `    placement: "right",\n` +
        `    width: { preferred: 24, min: 12 },\n` +
        `    defaultOpen: true,\n` +
        `    available: (context) => pathOf(context) !== undefined,\n` +
        `    component: (props) => {\n` +
        `      const path = pathOf(props);\n` +
        `      if (path !== "alpha.txt") throw new Error("cannot show " + path);\n` +
        `      return createElement("text", {}, "THROWS " + path);\n` +
        `    },\n` +
        `  });\n` +
        `}\n`,
    );

    await withAppHost(await launchWithExtension(repo, extPath), async (setup) => {
      const showsPane = () => setup.captureCharFrame().includes("THROWS alpha.txt");
      await flushUntil(setup, showsPane, "the pane before it throws");
      await act(async () => {
        await setup.mockInput.typeText("]");
      });
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("failed rendering • cannot show beta.txt"),
        "the render failure toast to appear",
      );
      await act(async () => {
        await setup.mockInput.typeText("[");
      });
      for (let frame = 0; frame < 5; frame += 1) await flush(setup);
      expect(showsPane()).toBeFalse();
    });
  });

  test("the documented scrollbox ref contract follows the selection from a fixture sidebar", async () => {
    // Enough changed files that the fixture pane's list overflows its viewport:
    // the last row is only visible if `scrollChildIntoView` actually scrolled.
    const repo = createTempDir("hunk-ext-sidebar-scroll-");
    execSync("git init && git config user.email test@test && git config user.name test", {
      cwd: repo,
      stdio: "ignore",
    });
    const fileCount = 30;
    const names = Array.from(
      { length: fileCount },
      (_, index) => `file-${String(index).padStart(2, "0")}.txt`,
    );
    for (const name of names) {
      writeFileSync(join(repo, name), "one\n");
    }
    execSync("git add . && git commit -m init", { cwd: repo, stdio: "ignore" });
    for (const name of names) {
      writeFileSync(join(repo, name), "one\ntwo\n");
    }

    const extDir = createTempDir("hunk-ext-sidebar-scroll-ext-");
    const logPath = join(extDir, "probe.log");
    // A TSX fixture running the exact recipe docs/extensions.md publishes: a
    // ref on the scrollbox, `id` props on the rows, an effect calling
    // `scrollChildIntoView` when the selection moves, and the documented
    // event subscriptions reporting `scrollTop`/`viewport.height` — the whole
    // committed ref surface, exercised from extension code.
    const extPath = join(extDir, "ext.tsx");
    writeFileSync(
      extPath,
      `import { appendFileSync } from "node:fs";\n` +
        `import { useEffect, useRef } from "react";\n` +
        `import type { ScrollBoxRenderable } from "@opentui/core";\n` +
        `import type { ExtensionSidebarViewProps, HunkExtensionAPI } from "hunkdiff/extension";\n` +
        `\n` +
        `function RefList({ files, selectedFileId, theme }: ExtensionSidebarViewProps) {\n` +
        `  const scrollRef = useRef<ScrollBoxRenderable | null>(null);\n` +
        `\n` +
        `  useEffect(() => {\n` +
        `    const scrollBox = scrollRef.current;\n` +
        `    if (!scrollBox) {\n` +
        `      return;\n` +
        `    }\n` +
        `    const report = () => {\n` +
        `      const top = scrollBox.scrollTop ?? 0;\n` +
        `      const height = scrollBox.viewport.height ?? 0;\n` +
        `      appendFileSync(${JSON.stringify(logPath)}, "geom " + top + " " + height + "\\n");\n` +
        `    };\n` +
        `    scrollBox.verticalScrollBar.on("change", report);\n` +
        `    scrollBox.viewport.on("layout-changed", report);\n` +
        `    scrollBox.viewport.on("resized", report);\n` +
        `    return () => {\n` +
        `      scrollBox.verticalScrollBar.off("change", report);\n` +
        `      scrollBox.viewport.off("layout-changed", report);\n` +
        `      scrollBox.viewport.off("resized", report);\n` +
        `    };\n` +
        `  }, []);\n` +
        `\n` +
        `  useEffect(() => {\n` +
        `    if (selectedFileId !== null) {\n` +
        `      scrollRef.current?.scrollChildIntoView("probe-" + selectedFileId);\n` +
        `    }\n` +
        `  }, [selectedFileId]);\n` +
        `\n` +
        `  return (\n` +
        `    <scrollbox ref={scrollRef} width="100%" height="100%" scrollY={true} focused={false}>\n` +
        `      {files.map((file) => (\n` +
        `        <box key={file.id} id={"probe-" + file.id} style={{ width: "100%", height: 1 }}>\n` +
        `          <text\n` +
        `            content={"ref:" + file.path}\n` +
        `            style={{ fg: file.id === selectedFileId ? theme.accent : theme.text }}\n` +
        `          />\n` +
        `        </box>\n` +
        `      ))}\n` +
        `    </scrollbox>\n` +
        `  );\n` +
        `}\n` +
        `\n` +
        `export default function (hunk: HunkExtensionAPI) {\n` +
        `  hunk.registerSidebarView({\n` +
        `    id: "reflist",\n` +
        `    title: "Ref list",\n` +
        `    placement: "right",\n` +
        `    defaultOpen: true,\n` +
        `    component: RefList,\n` +
        `  });\n` +
        `}\n`,
    );

    const bootstrap = await launchWithExtension(repo, extPath);
    await withAppHost(bootstrap, async (setup) => {
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes("ref:file-00.txt"),
        "the fixture pane to render its first row",
      );
      // The tail of the list starts outside the pane's viewport.
      expect(setup.captureCharFrame()).not.toContain(`ref:file-${fileCount - 1}`);

      // Walk the selection to the last file, one keypress per frame — the
      // review coalesces navigation within a frame, so a single burst would
      // move one file. Each step re-runs the fixture's follow effect, and the
      // final row can only be on screen if `scrollChildIntoView` scrolled.
      for (let step = 0; step < fileCount - 1; step += 1) {
        await act(async () => {
          await setup.mockInput.typeText(".");
        });
        await flush(setup);
      }
      await flushUntil(
        setup,
        () => setup.captureCharFrame().includes(`ref:file-${fileCount - 1}`),
        "the fixture pane to follow the selection to the last row",
      );

      // The documented event subscriptions delivered real geometry: layout
      // events reported a nonzero viewport height once the pane laid out, and
      // the scrollbar change event reported a nonzero scrollTop once
      // `scrollChildIntoView` moved the pane — both read through the ref, from
      // extension code, exactly as the guide's bullets promise.
      const geometry = readProbeLog(logPath)
        .filter((line) => line.startsWith("geom "))
        .map((line) => {
          const [, top, height] = line.split(" ");
          return { top: Number(top), height: Number(height) };
        });
      expect(geometry.length).toBeGreaterThan(0);
      expect(Math.max(0, ...geometry.map((entry) => entry.height))).toBeGreaterThan(0);
      expect(Math.max(0, ...geometry.map((entry) => entry.top))).toBeGreaterThan(0);
    });
  });
});
