import { describe, expect, test } from "bun:test";
import { MouseButtons } from "@opentui/core/testing";
import { testRender } from "@opentui/react/test-utils";
import { act, useState, type ReactNode } from "react";
import { createTestDiffFile } from "../../../../../../test/helpers/diff-helpers";
import type {
  ExtensionPaneActions,
  ExtensionPaneKeybindings,
  ExtensionPaneProps,
  ExtensionReviewPresentationScope,
} from "../../../extension-api/types";
import { toReadOnlyFileViews } from "../../../extensions/events";
import type { RegisteredPane } from "../../../extensions/types";
import { createPaneAvailabilityAnswers } from "../../lib/paneAvailabilityAnswers";
import { resolveTheme } from "../../themes";
import { ExtensionPaneHost } from "./ExtensionPane";

/** One registration object, the way each extension load pass produces a fresh one. */
function registeredView(component: (props: ExtensionPaneProps) => ReactNode) {
  return {
    extensionId: "probe",
    pane: { id: "probe-view", placement: "left", width: { preferred: 34, min: 22 }, component },
  } as unknown as RegisteredPane;
}

const TEST_KEYBINDINGS: ExtensionPaneKeybindings = {
  matches: () => false,
  getKeys: () => [],
};

function createTestFiles() {
  return [
    createTestDiffFile({
      id: "alpha",
      path: "alpha.ts",
      before: "export const a = 1;\n",
      after: "export const a = 2;\n",
    }),
    createTestDiffFile({
      id: "beta",
      path: "beta.ts",
      before: "export const b = 1;\n",
      after: "export const b = 2;\n",
    }),
  ];
}

/** Mount one pane, run the body against the live render setup, and tear down. */
async function withPane(
  node: ReactNode,
  body: (setup: Awaited<ReturnType<typeof testRender>>) => Promise<void>,
) {
  const setup = await testRender(node, { width: 60, height: 20 });

  try {
    await act(async () => {
      await setup.renderOnce();
    });
    await body(setup);
  } finally {
    await act(async () => {
      setup.renderer.destroy();
    });
  }
}

describe("ExtensionPaneHost props", () => {
  test("passes the immutable delegated review descriptor to the component", async () => {
    const files = createTestFiles();
    const review = Object.freeze({
      kind: "change-request" as const,
      provider: "GitHub",
      title: "Metadata",
      id: "#1",
    });
    let received: ExtensionPaneProps["review"] | undefined;
    let receivedGeneration: string | null | undefined;
    await withPane(
      <ExtensionPaneHost
        registered={registeredView((props) => {
          received = props.review;
          receivedGeneration = props.reviewGeneration;
          return <text content="probe" />;
        })}
        review={review}
        reviewGeneration="generation-a"
        files={files}
        fileViews={toReadOnlyFileViews(files)}
        selectedFileId={null}
        selectedHunkIndex={null}
        theme={resolveTheme("github-dark-default", null)}
        width={30}
        height={10}
        placement="top"
        currentLine={null}
        keybindings={TEST_KEYBINDINGS}
        notify={() => {}}
        onSelectFile={() => {}}
        onSelectHunk={() => {}}
        onRevealLine={() => "line"}
      />,
      async () => {
        expect(received).toBe(review);
        expect(receivedGeneration).toBe("generation-a");
      },
    );
  });
});

describe("ExtensionPaneHost availability", () => {
  test("holds the last accepted facts while the host moves a pane it is retiring", async () => {
    const files = createTestFiles();
    const fileViews = toReadOnlyFileViews(files);
    const seen: string[] = [];
    let setFrame!: (frame: { accepted: boolean; selectedFileId: string; width: number }) => void;
    const registered = registeredView((props) => {
      seen.push(`${props.selectedFileId}@${props.width}`);
      return <text content={`pane ${props.selectedFileId}`} />;
    });

    function Harness() {
      const [frame, updateFrame] = useState({
        accepted: false,
        selectedFileId: "beta",
        width: 30,
      });
      setFrame = updateFrame;
      return (
        <ExtensionPaneHost
          {...frame}
          registered={registered}
          files={files}
          fileViews={fileViews}
          selectedHunkIndex={0}
          theme={resolveTheme("github-dark-default", null)}
          height={10}
          placement="left"
          currentLine={null}
          keybindings={TEST_KEYBINDINGS}
          notify={() => {}}
          onSelectFile={() => {}}
          onSelectHunk={() => {}}
          onRevealLine={() => "line"}
        />
      );
    }

    await withPane(<Harness />, async () => {
      // Nothing has been accepted yet, so there is nothing the component may be shown.
      expect(seen).toEqual([]);

      await act(async () => setFrame({ accepted: true, selectedFileId: "alpha", width: 30 }));
      await act(async () => setFrame({ accepted: false, selectedFileId: "beta", width: 30 }));
      await act(async () => setFrame({ accepted: false, selectedFileId: "beta", width: 20 }));
      expect(seen).toEqual(["alpha@30", "alpha@20"]);

      await act(async () => setFrame({ accepted: true, selectedFileId: "beta", width: 20 }));
      expect(seen.at(-1)).toBe("beta@20");
    });
  });

  test("shows new facts once the pane accepts them, without its parent rendering again", async () => {
    const files = createTestFiles();
    const fileViews = toReadOnlyFileViews(files);
    const answers = createPaneAvailabilityAnswers();
    const rounds = [{}, {}, {}];
    const seen: string[] = [];
    let parentRenders = 0;
    let setFrame!: (frame: { round: number; selectedFileId: string }) => void;
    const registered = registeredView((props) => {
      seen.push(String(props.selectedFileId));
      return <text content={`pane ${props.selectedFileId}`} />;
    });
    registered.pane.available = () => true;
    answers.publish(rounds[0]!, new Set([registered]));

    function Harness() {
      const [frame, updateFrame] = useState({ round: 0, selectedFileId: "alpha" });
      setFrame = updateFrame;
      parentRenders += 1;
      return (
        <ExtensionPaneHost
          availabilityAnswers={answers}
          availabilityRound={rounds[frame.round]}
          registered={registered}
          files={files}
          fileViews={fileViews}
          selectedFileId={frame.selectedFileId}
          selectedHunkIndex={0}
          theme={resolveTheme("github-dark-default", null)}
          width={30}
          height={10}
          placement="left"
          currentLine={null}
          keybindings={TEST_KEYBINDINGS}
          notify={() => {}}
          onSelectFile={() => {}}
          onSelectHunk={() => {}}
          onRevealLine={() => "line"}
        />
      );
    }

    await withPane(<Harness />, async () => {
      expect(seen).toEqual(["alpha"]);

      await act(async () => setFrame({ round: 1, selectedFileId: "beta" }));
      expect(seen).toEqual(["alpha"]);

      const rendersBeforeAnswer = parentRenders;
      await act(async () => answers.publish(rounds[1]!, new Set([registered])));
      expect(seen).toEqual(["alpha", "beta"]);
      expect(parentRenders).toBe(rendersBeforeAnswer);

      // Turned down: the pane keeps the last file it accepted until the host retires it.
      await act(async () => setFrame({ round: 2, selectedFileId: "alpha" }));
      await act(async () => answers.publish(rounds[2]!, new Set()));
      expect(seen).toEqual(["alpha", "beta"]);
    });
  });
});

describe("ExtensionPaneHost actions", () => {
  test("rerenders for generation and presentation-control changes but memoizes equivalent props", async () => {
    const files = createTestFiles();
    const fileViews = toReadOnlyFileViews(files);
    const theme = resolveTheme("github-dark-default", null);
    const presentationA = {
      setPresentationScope: () => true,
      clearPresentationScope: () => {},
    };
    const presentationB = {
      setPresentationScope: () => true,
      clearPresentationScope: () => {},
    };
    let setGeneration!: (generation: string) => void;
    let setPresentation!: (presentation: typeof presentationA) => void;
    let forceParentRender!: () => void;
    let renders = 0;
    const registered = registeredView(() => {
      renders += 1;
      return <text content="probe" />;
    });

    function Harness() {
      const [generation, updateGeneration] = useState("generation-a");
      const [presentation, updatePresentation] = useState(presentationA);
      const [, setRevision] = useState(0);
      setGeneration = updateGeneration;
      setPresentation = updatePresentation;
      forceParentRender = () => setRevision((revision) => revision + 1);
      return (
        <ExtensionPaneHost
          registered={registered}
          reviewGeneration={generation}
          files={files}
          fileViews={fileViews}
          selectedFileId={null}
          selectedHunkIndex={null}
          theme={theme}
          width={30}
          height={20}
          placement="left"
          currentLine={null}
          keybindings={TEST_KEYBINDINGS}
          notify={() => {}}
          onSelectFile={() => {}}
          onSelectHunk={() => {}}
          onRevealLine={() => "line"}
          presentation={presentation}
        />
      );
    }

    await withPane(<Harness />, async () => {
      expect(renders).toBe(1);
      await act(async () => forceParentRender());
      expect(renders).toBe(1);
      await act(async () => setGeneration("generation-b"));
      expect(renders).toBe(2);
      await act(async () => setPresentation(presentationB));
      expect(renders).toBe(3);
    });
  });

  test("calls the host's latest callbacks from a pane that had nothing to redraw", async () => {
    const files = createTestFiles();
    const fileViews = toReadOnlyFileViews(files);
    const selected: string[] = [];
    let views = 0;
    let actions!: ExtensionPaneProps["actions"];
    let setHostRender!: (render: string) => void;
    const registered = registeredView((props) => {
      views += 1;
      actions = props.actions;
      return <text content="pane" />;
    });
    const theme = resolveTheme("github-dark-default", null);

    function Harness() {
      const [hostRender, updateHostRender] = useState("first");
      setHostRender = updateHostRender;
      return (
        <ExtensionPaneHost
          registered={registered}
          files={files}
          fileViews={fileViews}
          selectedFileId="alpha"
          selectedHunkIndex={0}
          theme={theme}
          width={30}
          height={10}
          placement="left"
          currentLine={null}
          keybindings={TEST_KEYBINDINGS}
          notify={() => {}}
          onSelectFile={(fileId) => selected.push(`${hostRender} ${fileId}`)}
          onSelectHunk={() => {}}
          onRevealLine={() => "line"}
        />
      );
    }

    await withPane(<Harness />, async () => {
      await act(async () => setHostRender("second"));
      expect(views).toBe(1);
      actions.selectFile("beta");
      expect(selected).toEqual(["second beta"]);
    });
  });

  test("keeps action identity stable when presentation changes visible files", async () => {
    const allFiles = createTestFiles();
    const theme = resolveTheme("github-dark-default", null);
    let setVisibleFiles!: (files: typeof allFiles) => void;
    const actions: ExtensionPaneActions[] = [];
    let renders = 0;
    const registered = registeredView((props) => {
      renders += 1;
      actions.push(props.actions);
      return <text content="probe" />;
    });

    function Harness() {
      const [visibleFiles, setFiles] = useState(allFiles);
      setVisibleFiles = setFiles;
      return (
        <ExtensionPaneHost
          registered={registered}
          files={visibleFiles}
          fileViews={toReadOnlyFileViews(visibleFiles)}
          selectedFileId={visibleFiles[0]?.id ?? null}
          selectedHunkIndex={0}
          reviewGeneration="generation-a"
          theme={theme}
          width={30}
          height={20}
          placement="left"
          currentLine={null}
          keybindings={TEST_KEYBINDINGS}
          notify={() => {}}
          onSelectFile={() => {}}
          onSelectHunk={() => {}}
          onRevealLine={() => "line"}
        />
      );
    }

    await withPane(<Harness />, async () => {
      const firstActions = actions.at(-1);
      expect(renders).toBe(1);
      await act(async () => setVisibleFiles([allFiles[1]!]));
      expect(renders).toBe(2);
      expect(actions.at(-1)).toBe(firstActions);
    });
  });

  test("refuses garbage hunk indices and clamps the rest into the file's range", async () => {
    const files = createTestFiles();
    const theme = resolveTheme("github-dark-default", null);
    const notifications: string[] = [];
    const copied: string[] = [];
    const hunkSelections: Array<[string, number]> = [];
    const presentationScopes: ExtensionReviewPresentationScope[] = [];
    let presentationClears = 0;
    let actions: ExtensionPaneActions | undefined;
    await withPane(
      <ExtensionPaneHost
        registered={registeredView((props) => {
          actions = props.actions;
          return <text content="probe" />;
        })}
        files={files}
        fileViews={toReadOnlyFileViews(files)}
        selectedFileId={null}
        selectedHunkIndex={null}
        showTopChrome={true}
        theme={theme}
        width={30}
        height={100}
        placement="left"
        currentLine={null}
        keybindings={TEST_KEYBINDINGS}
        notify={(message) => notifications.push(message)}
        onCopyText={(text) => {
          copied.push(text);
          return true;
        }}
        onSelectFile={() => {}}
        onSelectHunk={(fileId, hunkIndex) => hunkSelections.push([fileId, hunkIndex])}
        onRevealLine={() => "line"}
        presentation={{
          setPresentationScope: (scope) => {
            presentationScopes.push(scope);
            return true;
          },
          clearPresentationScope: () => {
            presentationClears += 1;
          },
        }}
      />,
      async () => {
        if (!actions) {
          throw new Error("The probe view never received its actions.");
        }

        expect(actions.copyText("revision-a")).toBeTrue();
        expect(copied).toEqual(["revision-a"]);
        const scope: ExtensionReviewPresentationScope = {
          generation: "generation-a",
          files: [{ fileId: "alpha", hunkIndexes: [0] }],
        };
        expect(actions.setPresentationScope(scope)).toBeTrue();
        actions.clearPresentationScope();
        expect(presentationScopes).toEqual([scope]);
        expect(presentationClears).toBe(1);

        // Selection state, reveal scrolling, and selection_changed all carry
        // the index, so a non-finite value must be refused outright...
        actions.selectHunk("alpha", Number.NaN);
        actions.selectHunk("alpha", Number.POSITIVE_INFINITY);
        expect(hunkSelections).toEqual([]);
        expect(notifications.filter((line) => line.includes("invalid hunk index"))).toHaveLength(2);

        // ...an unknown file refused with a warning...
        actions.selectHunk("missing", 0);
        expect(hunkSelections).toEqual([]);
        expect(notifications.some((line) => line.includes('unknown file id "missing"'))).toBe(true);

        // ...and out-of-range indices clamped into the file's real hunk range.
        const maxHunkIndex = files[0]!.metadata.hunks.length - 1;
        actions.selectHunk("alpha", 99);
        actions.selectHunk("alpha", -5);
        actions.selectHunk("alpha", 0.75);
        expect(hunkSelections).toEqual([
          ["alpha", maxHunkIndex],
          ["alpha", 0],
          ["alpha", 0],
        ]);
      },
    );
  });
});

describe("ExtensionPaneHost activation", () => {
  test("activates once through nested content without consuming its primary press", async () => {
    const files = createTestFiles();
    const theme = resolveTheme("github-dark-default", null);
    let activations = 0;
    const surfaceActivations: string[] = [];
    let childPresses = 0;
    const registered = registeredView(() => (
      <scrollbox width="100%" height="100%" scrollY={true} focused={false}>
        <box
          style={{ width: "100%", height: 30 }}
          onMouseDown={() => {
            childPresses += 1;
          }}
        >
          <text content="nested target" />
        </box>
      </scrollbox>
    ));
    registered.pane.onActivate = () => {
      activations += 1;
    };

    await withPane(
      <ExtensionPaneHost
        registered={registered}
        files={files}
        fileViews={toReadOnlyFileViews(files)}
        selectedFileId={null}
        selectedHunkIndex={null}
        showTopChrome={true}
        theme={theme}
        width={30}
        height={20}
        placement="left"
        currentLine={null}
        keybindings={TEST_KEYBINDINGS}
        notify={() => {}}
        onSelectFile={() => {}}
        onSelectHunk={() => {}}
        onRevealLine={() => "line"}
        onActivateSurface={(key) => surfaceActivations.push(key)}
      />,
      async (setup) => {
        await act(async () => setup.mockMouse.click(2, 0, MouseButtons.LEFT));
        expect(activations).toBe(1);
        expect(surfaceActivations).toEqual(["probe:probe-view"]);
        expect(childPresses).toBe(1);

        await act(async () => setup.mockMouse.click(2, 0, MouseButtons.RIGHT));
        expect(activations).toBe(1);
        expect(surfaceActivations).toEqual(["probe:probe-view"]);
        expect(childPresses).toBe(2);
      },
    );
  });

  test("contains synchronous and asynchronous activation failures", async () => {
    const files = createTestFiles();
    const theme = resolveTheme("github-dark-default", null);
    const notifications: string[] = [];
    const failures = [new Error("sync exploded"), new Error("async exploded")];
    const registered = registeredView(() => <text content="activate" />);
    registered.pane.onActivate = () => {
      const failure = failures.shift();
      if (!failure) return;
      if (failure.message.startsWith("async")) return Promise.reject(failure) as unknown as void;
      throw failure;
    };

    await withPane(
      <ExtensionPaneHost
        registered={registered}
        files={files}
        fileViews={toReadOnlyFileViews(files)}
        selectedFileId={null}
        selectedHunkIndex={null}
        showTopChrome={true}
        theme={theme}
        width={30}
        height={20}
        placement="left"
        currentLine={null}
        keybindings={TEST_KEYBINDINGS}
        notify={(message) => notifications.push(message)}
        onSelectFile={() => {}}
        onSelectHunk={() => {}}
        onRevealLine={() => "line"}
      />,
      async (setup) => {
        await act(async () => setup.mockMouse.click(1, 0, MouseButtons.LEFT));
        await act(async () => setup.mockMouse.click(1, 0, MouseButtons.LEFT));
        await Promise.resolve();

        expect(notifications).toHaveLength(2);
        expect(notifications[0]).toContain('pane "probe-view" activation failed • sync exploded');
        expect(notifications[1]).toContain('pane "probe-view" activation failed • async exploded');
      },
    );
  });
});

describe("ExtensionPaneHost failure recovery", () => {
  test("the bundled files pane has a renderer-independent safe fallback", async () => {
    const files = createTestFiles();
    const theme = resolveTheme("github-dark-default", null);
    const notifications: string[] = [];
    const registered: RegisteredPane = {
      extensionId: "hunk",
      pane: {
        id: "files",
        placement: "left",
        width: { preferred: 34, min: 22 },
        component: () => {
          throw new Error("files exploded");
        },
      },
    };

    await withPane(
      <ExtensionPaneHost
        registered={registered}
        files={files}
        fileViews={toReadOnlyFileViews(files)}
        selectedFileId={null}
        selectedHunkIndex={null}
        showTopChrome={true}
        theme={theme}
        width={30}
        height={20}
        placement="left"
        currentLine={null}
        keybindings={TEST_KEYBINDINGS}
        notify={(message) => notifications.push(message)}
        onSelectFile={() => {}}
        onSelectHunk={() => {}}
        onRevealLine={() => "line"}
      />,
      async (setup) => {
        expect(setup.captureCharFrame()).toContain("Files pane unavailable");
        expect(notifications.some((line) => line.includes("failed rendering"))).toBe(true);
        expect(notifications.some((line) => line.includes("using the built-in files pane"))).toBe(
          false,
        );
      },
    );
  });

  test("a fresh registration clears the failed boundary under unchanged ids", async () => {
    const files = createTestFiles();
    const theme = resolveTheme("github-dark-default", null);
    const notifications: string[] = [];
    const broken = registeredView(() => {
      throw new Error("sidebar exploded");
    });
    // Same extension and view ids, new object — exactly what reloading a fixed
    // extension produces, and what the id-keyed remount above cannot detect.
    const fixed = registeredView(() => <text content="FIXED VIEW" />);

    let swapRegistered: ((next: RegisteredPane) => void) | undefined;
    function Harness() {
      const [registered, setRegistered] = useState(broken);
      swapRegistered = setRegistered;
      return (
        <ExtensionPaneHost
          registered={registered}
          files={files}
          fileViews={toReadOnlyFileViews(files)}
          selectedFileId={null}
          selectedHunkIndex={null}
          showTopChrome={true}
          theme={theme}
          width={30}
          height={100}
          placement="left"
          currentLine={null}
          keybindings={TEST_KEYBINDINGS}
          notify={(message) => notifications.push(message)}
          onSelectFile={() => {}}
          onSelectHunk={() => {}}
          onRevealLine={() => "line"}
        />
      );
    }

    await withPane(<Harness />, async (setup) => {
      // The broken view fell back to the built-in sidebar and warned once.
      expect(setup.captureCharFrame()).toContain("alpha.ts");
      expect(notifications.some((line) => line.includes("failed rendering"))).toBe(true);
      expect(notifications.some((line) => line.includes("using the built-in files pane"))).toBe(
        true,
      );

      await act(async () => {
        swapRegistered?.(fixed);
      });
      await act(async () => {
        await setup.renderOnce();
        await Bun.sleep(20);
        await setup.renderOnce();
      });

      // The reloaded registration rendered instead of staying pinned to the
      // fallback for the rest of the session.
      expect(setup.captureCharFrame()).toContain("FIXED VIEW");
    });
  });
});
