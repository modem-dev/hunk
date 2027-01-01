import { afterAll, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, useState } from "react";
import { STML_MAX_HIGHLIGHTED_CODE_BLOCKS } from "../../../core/review/stml";
import {
  AgentInlineNote,
  measureAgentInlineNoteHeight,
} from "../../components/panes/AgentInlineNote";
import { disposeHighlightWorker } from "../../diff/worker";
import { loadDocumentHighlight } from "../../syntax/documentHighlightService";
import { resolveTheme, type AppTheme } from "../../themes";
import { layoutStml, type StmlLine } from "./layout";
import { useStmlCodeHighlights } from "./useStmlCodeHighlights";

const DARK = resolveTheme("github-dark-default", null);
const LIGHT = resolveTheme("github-light-default", null);

type Load = typeof loadDocumentHighlight;

/** Render the hook with replaceable lines and theme over an injected loader. */
async function renderTestHook(initial: { lines: StmlLine[]; theme: AppTheme }, load: Load) {
  let size = 0;
  let setProps!: (props: typeof initial) => void;

  /** Mounts the hook and records how many blocks have results. */
  function Harness() {
    const [props, updateProps] = useState(initial);
    setProps = updateProps;
    size = useStmlCodeHighlights(props.lines, props.theme, load).size;
    return null;
  }

  const setup = await testRender(<Harness />, { width: 20, height: 4 });
  /** Let effects, promises, and the short retry delay settle. */
  const settle = (delay = 10) =>
    act(async () => {
      await setup.renderOnce();
      await Bun.sleep(delay);
    });
  await settle();
  return { settle, setup, size: () => size, setProps };
}

afterAll(() => {
  disposeHighlightWorker();
});

describe("useStmlCodeHighlights", () => {
  test("requests a hostile note's blocks one at a time and never more than the limit", async () => {
    let active = 0;
    let mostActive = 0;
    let calls = 0;
    const { lines } = layoutStml(
      Array.from({ length: 300 }, (_, index) => `<code lang="l${index}">x</code>`).join(""),
      20,
    );
    const hook = await renderTestHook({ lines, theme: DARK }, async () => {
      calls += 1;
      active += 1;
      mostActive = Math.max(mostActive, active);
      await Promise.resolve();
      active -= 1;
      return { status: "fallback", reason: "unsupported-language", retryable: false };
    });

    try {
      await hook.settle(30);
      expect(calls).toBe(STML_MAX_HIGHLIGHTED_CODE_BLOCKS);
      expect(mostActive).toBe(1);
    } finally {
      await act(async () => hook.setup.renderer.destroy());
    }
  });

  test("keeps results across a resize, restarts on a theme change, and aborts on unmount", async () => {
    const markup = '<code lang="ts">let a = 1</code>';
    const signals: AbortSignal[] = [];
    let block = false;
    const hook = await renderTestHook(
      { lines: layoutStml(markup, 30).lines, theme: DARK },
      (input) => {
        signals.push(input.signal!);
        return block
          ? new Promise((_, reject) =>
              input.signal!.addEventListener("abort", () => reject(new Error("aborted"))),
            )
          : loadDocumentHighlight(input);
      },
    );
    for (let tries = 0; tries < 200 && hook.size() === 0; tries += 1) await hook.settle();
    expect(hook.size()).toBe(1);

    await act(async () => hook.setProps({ lines: layoutStml(markup, 12).lines, theme: DARK }));
    expect(hook.size()).toBe(1);
    expect(signals).toHaveLength(1);

    block = true;
    await act(async () => hook.setProps({ lines: layoutStml(markup, 12).lines, theme: LIGHT }));
    expect(hook.size()).toBe(0);
    expect(signals).toHaveLength(2);

    await act(async () => hook.setup.renderer.destroy());
    expect(signals[1]!.aborted).toBe(true);
  });

  test("retries one transient failure", async () => {
    let calls = 0;
    const hook = await renderTestHook(
      { lines: layoutStml('<code lang="ts">let b = 2</code>', 30).lines, theme: DARK },
      async (input) => {
        calls += 1;
        return calls === 1
          ? { status: "fallback", reason: "busy", retryable: true }
          : loadDocumentHighlight(input);
      },
    );

    try {
      for (let tries = 0; tries < 200 && hook.size() === 0; tries += 1) await hook.settle();
      expect(calls).toBe(2);
      expect(hook.size()).toBe(1);
    } finally {
      await act(async () => hook.setup.renderer.destroy());
    }
  });
});

describe("AgentInlineNote code highlighting", () => {
  test("recolors a mounted note's code without moving a character", async () => {
    const annotation = {
      newRange: [2, 2] as [number, number],
      summary: "fallback",
      markup: '<code title="suggestion" lang="ts">\nconst answer: number = 42;\n</code>',
    };
    const height = measureAgentInlineNoteHeight({
      annotation,
      anchorSide: "new",
      layout: "unified",
      width: 60,
    });
    let setTheme!: (theme: AppTheme) => void;

    /** Mounts one card whose theme the test can switch. */
    function Harness() {
      const [theme, updateTheme] = useState(DARK);
      setTheme = updateTheme;
      return (
        <AgentInlineNote
          annotation={annotation}
          anchorSide="new"
          layout="unified"
          theme={theme}
          width={60}
        />
      );
    }

    const setup = await testRender(<Harness />, { width: 64, height: height + 2 });
    /** Read the color of the drawn span that starts with the keyword, once it stands alone. */
    const keywordColor = () =>
      setup
        .captureSpans()
        .lines.flatMap((line) => line.spans)
        .find((span) => span.text.trim() === "const")
        ?.fg.toInts();
    /** Render until the keyword is drawn in one color, and return the last color seen. */
    const waitForKeyword = async (color: string) => {
      for (let tries = 0; tries < 300 && keywordColor()?.join() !== color; tries += 1) {
        await act(async () => {
          await Bun.sleep(10);
          await setup.renderOnce();
        });
      }
      return keywordColor();
    };

    try {
      await act(async () => {
        await setup.renderOnce();
      });
      const plainFrame = setup.captureCharFrame();
      expect(plainFrame).toContain("const answer: number = 42;");

      expect(await waitForKeyword("255,123,114,255")).toEqual([255, 123, 114, 255]);
      expect(setup.captureCharFrame()).toBe(plainFrame);

      await act(async () => {
        setTheme(LIGHT);
        await setup.renderOnce();
      });
      expect(await waitForKeyword("207,34,46,255")).toEqual([207, 34, 46, 255]);
      expect(setup.captureCharFrame()).toBe(plainFrame);
    } finally {
      await act(async () => setup.renderer.destroy());
    }
  });
});
