import { describe, expect, test } from "bun:test";
import { TextareaRenderable } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { testRender } from "@opentui/react/test-utils";
import { act, useState } from "react";
import { THEMES } from "../../../core/theme/appTheme";
import { storedNoteToUserNote } from "../../lib/reviewNoteMapping";
import { createTestDiffFile } from "../../../../../../test/helpers/diff-helpers";
import { capturedTestColorToHex } from "../../../../../../test/helpers/test-color-helpers";
import { resolveTheme } from "../../themes";
import {
  AgentInlineNote,
  draftVisualLineCount,
  measureAgentInlineNoteHeight,
  shortReviewNoteAge,
} from "./AgentInlineNote";

const theme = resolveTheme("github-dark-default", null);

describe("shortReviewNoteAge", () => {
  const now = Date.parse("2026-08-30T12:00:00.000Z");

  test("formats compact minute, hour, day, week, and year labels", () => {
    expect(shortReviewNoteAge("2026-08-30T11:59:45.000Z", now)).toBe("now");
    expect(shortReviewNoteAge("2026-08-30T11:18:00.000Z", now)).toBe("42m");
    expect(shortReviewNoteAge("2026-08-30T10:00:00.000Z", now)).toBe("2h");
    expect(shortReviewNoteAge("2026-08-28T12:00:00.000Z", now)).toBe("2d");
    expect(shortReviewNoteAge("2026-08-09T12:00:00.000Z", now)).toBe("3w");
    expect(shortReviewNoteAge("2025-08-30T12:00:00.000Z", now)).toBe("1y");
  });
});

test("AgentInlineNote connects a ranged card to the external annotation rail", async () => {
  const setup = await testRender(
    <AgentInlineNote
      annotation={{ source: "user", newRange: [2, 4], summary: "Connected range" }}
      anchorSide="new"
      layout="unified"
      rangeGuideConnection="terminate"
      theme={theme}
      width={60}
    />,
    { width: 61, height: 5 },
  );

  try {
    await act(async () => {
      await setup.renderOnce();
    });
    const top = setup.captureCharFrame().split("\n")[0] ?? "";

    expect(top).toContain("┬");
    expect(top[60]).toBe("┘");
  } finally {
    await act(async () => {
      setup.renderer.destroy();
    });
  }
});

test("AgentInlineNote persistently identifies the active note and resolved action keys", async () => {
  const setup = await testRender(
    <AgentInlineNote
      annotation={{ source: "user", newRange: [2, 2], summary: "Keyboard target" }}
      active={true}
      actionKeyLabels={{ delete: "D", edit: "Alt+E", reply: "R" }}
      actions={{ onDelete: () => {}, onEdit: () => {}, onReply: () => {} }}
      anchorSide="new"
      layout="unified"
      theme={theme}
      width={60}
    />,
    { width: 61, height: 5 },
  );

  try {
    await act(async () => {
      await setup.renderOnce();
    });
    const frame = setup.captureCharFrame();

    expect(frame).toContain("●");
    expect(frame).toContain("R reply");
    expect(frame).toContain("Alt+E edit");
    expect(frame).toContain("D delete");
  } finally {
    await act(async () => {
      setup.renderer.destroy();
    });
  }
});

test("every built-in theme draws a marked note border differently from its neighbours", () => {
  for (const { id } of THEMES) {
    const candidate = resolveTheme(id, null);
    expect(candidate.noteTitleText.toLowerCase(), id).not.toBe(candidate.noteBorder.toLowerCase());
  }
});

test.each(["github-dark-default", "github-light-default"])(
  "AgentInlineNote marks a revealed note in %s without advertising actions or changing height",
  async (themeId) => {
    const noteTheme = resolveTheme(themeId, null);

    /** Capture one card's frame and border color at the narrowest supported card width. */
    async function captureTestCard(revealed: boolean) {
      const setup = await testRender(
        <AgentInlineNote
          annotation={{ newRange: [2, 2], summary: "Jump target" }}
          actions={{ onDelete: () => {} }}
          anchorSide="new"
          layout="unified"
          revealed={revealed}
          theme={noteTheme}
          width={24}
        />,
        { width: 25, height: 6 },
      );
      try {
        await act(async () => {
          await setup.renderOnce();
        });
        const corner = setup
          .captureSpans()
          .lines[0]?.spans.find((span) => span.text.includes("╭─"));
        return {
          borderColor: capturedTestColorToHex(corner?.fg)?.toLowerCase(),
          rows: setup.captureCharFrame().split("\n"),
        };
      } finally {
        await act(async () => {
          setup.renderer.destroy();
        });
      }
    }

    const plain = await captureTestCard(false);
    const revealed = await captureTestCard(true);

    expect(plain.borderColor).toBe(noteTheme.noteBorder.toLowerCase());
    expect(plain.rows[0]).not.toContain("●");
    expect(revealed.borderColor).toBe(noteTheme.noteTitleText.toLowerCase());
    expect(revealed.borderColor).not.toBe(plain.borderColor);
    expect(revealed.rows[0]).toContain("╭─ ● ");
    // Everything under the title, including the bottom border's position, is unchanged.
    expect(revealed.rows.slice(1)).toEqual(plain.rows.slice(1));
  },
);

test.each([
  ["threaded", { noteId: "note", depth: 0 }, () => {}, "src/review/a-long-path.ts", 1234],
  ["unthreaded", undefined, undefined, "a.ts", 42],
] as const)(
  "AgentInlineNote keeps the line range of a marked %s note at the minimum card width",
  async (_kind, thread, onClose, path, line) => {
    const file = createTestDiffFile({ after: "b\n", before: "a\n", id: "note-file", path });

    /** Capture one card's title row at the narrowest supported card width. */
    async function captureTestTitle(marks: { active?: boolean; revealed?: boolean }) {
      const setup = await testRender(
        <AgentInlineNote
          annotation={{ newRange: [line, line], summary: "Jump target" }}
          anchorSide="new"
          file={file}
          layout="unified"
          onClose={onClose}
          theme={theme}
          thread={thread}
          width={28}
          {...marks}
        />,
        { width: 29, height: 6 },
      );
      try {
        await act(async () => {
          await setup.renderOnce();
        });
        return setup.captureCharFrame().split("\n")[0] ?? "";
      } finally {
        await act(async () => {
          setup.renderer.destroy();
        });
      }
    }

    const plain = await captureTestTitle({});
    expect(plain).toContain(` R${line} `);

    for (const marks of [{ revealed: true }, { active: true }]) {
      const marked = await captureTestTitle(marks);
      expect(marked).toContain("╭─ ● ");
      expect(marked).toContain(` R${line} `);
      expect(marked.trimEnd()).toHaveLength(plain.trimEnd().length);
    }
  },
);

test("AgentInlineNote keeps hover actions pointer-only and activates when clicked", async () => {
  function HoverHarness() {
    const [active, setActive] = useState(false);
    return (
      <AgentInlineNote
        annotation={{ source: "user", newRange: [2, 2], summary: "Hover target" }}
        active={active}
        actionKeyLabels={active ? { delete: "D", edit: "E", reply: "R" } : undefined}
        actions={{ onDelete: () => {}, onEdit: () => {}, onReply: () => {} }}
        onActivate={() => setActive(true)}
        anchorSide="new"
        layout="unified"
        theme={theme}
        width={60}
      />
    );
  }

  const setup = await testRender(<HoverHarness />, { width: 61, height: 5 });

  try {
    await act(async () => setup.renderOnce());
    expect(setup.captureCharFrame()).not.toContain("●");

    await act(async () => {
      await setup.mockMouse.moveTo(20, 0);
    });
    await act(async () => {
      await Bun.sleep(0);
      await setup.renderOnce();
    });
    const hoveredFrame = setup.captureCharFrame();
    expect(hoveredFrame).not.toContain("●");
    expect(hoveredFrame).toContain("reply edit delete");
    expect(hoveredFrame).not.toContain("R reply");

    await act(async () => {
      await setup.mockMouse.click(20, 2);
    });
    await act(async () => {
      await Bun.sleep(0);
      await setup.renderOnce();
    });
    const clickedFrame = setup.captureCharFrame();
    expect(clickedFrame).toContain("●");
    expect(clickedFrame).toContain("R reply E edit D delete");
  } finally {
    await act(async () => setup.renderer.destroy());
  }
});

test("AgentInlineNote fits long remapped action keys inside a narrow active card", async () => {
  const setup = await testRender(
    <AgentInlineNote
      annotation={{ source: "user", newRange: [2, 2], summary: "Narrow target" }}
      active={true}
      actionKeyLabels={{
        delete: "Ctrl+Alt+Shift+D",
        edit: "Ctrl+Alt+Shift+E",
        reply: "Ctrl+Alt+Shift+R",
      }}
      actions={{ onDelete: () => {}, onEdit: () => {}, onReply: () => {} }}
      anchorSide="new"
      layout="unified"
      theme={theme}
      width={28}
    />,
    { width: 29, height: 5 },
  );

  try {
    await act(async () => {
      await setup.renderOnce();
    });
    const actionRow = setup
      .captureCharFrame()
      .split("\n")
      .find((line) => line.includes("ft+R"));

    expect(actionRow).toContain("ft+R");
    expect(actionRow).toContain("ft+E");
    expect(actionRow).toContain("ft+D");
    expect(actionRow?.trimEnd().endsWith("╯")).toBe(true);
  } finally {
    await act(async () => {
      setup.renderer.destroy();
    });
  }
});

test("AgentInlineNote continues an aggregate rail through the card", async () => {
  const setup = await testRender(
    <AgentInlineNote
      annotation={{ source: "user", newRange: [2, 4], summary: "Continuing range" }}
      anchorSide="new"
      layout="unified"
      rangeGuideConnection="continue"
      theme={theme}
      width={60}
    />,
    { width: 61, height: 5 },
  );

  try {
    await act(async () => {
      await setup.renderOnce();
    });
    const lines = setup.captureCharFrame().split("\n");

    expect(lines[0]?.[60]).toBe("┤");
    expect(lines.slice(1, 4).every((line) => line[60] === "│")).toBe(true);
  } finally {
    await act(async () => {
      setup.renderer.destroy();
    });
  }
});

/** Return every distinct background painted on the captured row that contains `text`. */
function backgroundsOnRowContaining(setup: Awaited<ReturnType<typeof testRender>>, text: string) {
  const row = setup.captureSpans().lines.find((line) =>
    line.spans
      .map((span) => span.text)
      .join("")
      .includes(text),
  );
  expect(row).toBeDefined();
  return new Set(row?.spans.map((span) => capturedTestColorToHex(span.bg)));
}

describe("AgentInlineNote note surface colors", () => {
  const noteTheme = { ...theme, noteBackground: "#102030", noteTitleBackground: "#405060" };

  test("paints a saved card with noteBackground and its title with noteTitleBackground", async () => {
    const setup = await testRender(
      <AgentInlineNote
        annotation={{ source: "user", newRange: [2, 2], summary: "Saved body" }}
        anchorSide="new"
        layout="unified"
        theme={noteTheme}
        width={60}
      />,
      { width: 61, height: 5 },
    );

    try {
      await flush(setup);

      expect(backgroundsOnRowContaining(setup, "Saved body")).toEqual(
        new Set([noteTheme.panel, "#102030"]),
      );
      expect(backgroundsOnRowContaining(setup, "╭─")).toEqual(
        new Set([noteTheme.panel, "#102030", "#405060"]),
      );
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test.each([undefined, "Draft body"])(
    "leaves the pane beside a split card its own color (draft: %s)",
    async (draftBody) => {
      const setup = await testRender(
        <AgentInlineNote
          annotation={
            draftBody === undefined
              ? { source: "user", newRange: [2, 2], summary: "Saved body" }
              : draftAnnotation(draftBody)
          }
          anchorSide="new"
          layout="split"
          theme={noteTheme}
          width={120}
          draft={
            draftBody === undefined
              ? undefined
              : {
                  body: draftBody,
                  focused: true,
                  onInput: () => {},
                  onCancel: () => {},
                  onSave: () => {},
                }
          }
        />,
        { width: 121, height: 8 },
      );

      try {
        await flush(setup);

        const card = setup
          .captureSpans()
          .lines.filter((line) => /[╭│╰]/.test(line.spans.map((span) => span.text).join("")));
        expect(card.length).toBeGreaterThanOrEqual(3);
        for (const line of card) {
          expect(capturedTestColorToHex(line.spans[0]!.bg)).toBe(noteTheme.panel);
        }
      } finally {
        await act(async () => {
          setup.renderer.destroy();
        });
      }
    },
  );

  test("paints a draft card with noteBackground, including the composer", async () => {
    const body = "Draft body";
    const setup = await testRender(
      <AgentInlineNote
        annotation={draftAnnotation(body)}
        anchorSide="new"
        layout="unified"
        theme={noteTheme}
        width={60}
        draft={{
          body,
          focused: true,
          onInput: () => {},
          onCancel: () => {},
          onSave: () => {},
        }}
      />,
      { width: 61, height: 8 },
    );

    try {
      await flush(setup);

      expect(backgroundsOnRowContaining(setup, body)).toEqual(
        new Set([noteTheme.panel, "#102030"]),
      );
      expect(backgroundsOnRowContaining(setup, "╭─")).toEqual(
        new Set([noteTheme.panel, "#102030", "#405060"]),
      );
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });
});

describe("draftVisualLineCount", () => {
  const cases: Array<[string, string, number, number]> = [
    // [label, text, width, expected rows]
    ["empty text", "", 10, 1],
    ["short ASCII fits", "hello", 10, 1],
    ["ASCII exact fit", "aaaaaaaaaa", 10, 1],
    ["ASCII one cell over", "aaaaaaaaaaa", 10, 2],
    ["long unbroken ASCII", "a".repeat(50), 10, 5],
    ["word slack packs by cells", "aaaaaa aaaaaa aaaaaa", 10, 2],
    ["trailing space counts", "aaaaaaaaaa ", 10, 2],
    ["spaces only", "   ", 10, 1],
    ["CJK exact fit", "阿斯蒂芬加", 10, 1],
    ["CJK one cluster over", "阿斯蒂芬加快", 10, 2],
    ["long unbroken CJK", "阿".repeat(25), 10, 5],
    ["wide clusters cannot straddle an odd width", "阿".repeat(25), 25, 3],
    ["CJK punctuation", "你好,世界。你好!", 10, 2],
    ["combining marks stay attached", "e\u0301".repeat(8), 10, 1],
    ["combining mark at the boundary", "a".repeat(10) + "e\u0301", 10, 2],
    ["ZWJ emoji cluster", "👨‍👩‍👧".repeat(6), 10, 2],
    ["mixed ASCII and CJK", "ab阿cd", 10, 1],
    ["emoji run", "🎉".repeat(8), 10, 2],
    ["mixed emoji", "ab🎉cd🎉ef", 6, 2],
    ["realistic CJK prose", "这个包主要是为了在普通的chatmodel外面包一层?", 20, 3],
    ["hard newline", "aaa\nbbb", 10, 2],
    ["trailing newline", "aaa\n", 10, 2],
    ["empty middle line", "aaa\n\nbbb", 10, 3],
    ["newline plus wrap", "aaaaaaaaaaa\nbbb", 10, 3],
    ["tab is two cells", "a\tb", 3, 2],
    ["tab fits wider box", "a\tb", 4, 1],
    ["tab after content", "aaaaaaaa\taa", 10, 2],
    ["emoji flag with combining mark", "HEAD-" + "🇺🇸\u0301".repeat(10) + "-TAIL", 24, 2],
    ["bare heart emoji", "❤".repeat(13), 24, 2],
    ["width clamps to one", "ab", 0, 2],
  ];

  for (const [label, text, width, expected] of cases) {
    test(label, () => {
      expect(draftVisualLineCount(text, width)).toBe(expected);
    });
  }
});

describe("draftVisualLineCount editor parity", () => {
  const parityTexts = [
    "",
    "hello world",
    "a".repeat(10),
    "a".repeat(50),
    "hello world this is a longer line with spaces to wrap properly ok",
    "aaaaaa aaaaaa aaaaaa",
    "阿斯蒂芬加",
    "阿斯蒂芬加快",
    "阿".repeat(25),
    "你好,世界。你好!",
    "这个包主要是为了在普通的chatmodel外面包一层?",
    "ab阿cd🎉ef",
    "🎉".repeat(8),
    "e\u0301".repeat(12),
    "a".repeat(10) + "e\u0301",
    "👨‍👩‍👧".repeat(6),
    "HEAD-" + "🇺🇸\u0301".repeat(10) + "-TAIL",
    "❤".repeat(13),
    "a  b   c",
    "aaaaaaaaaa ",
    "aaa\nbbb",
    "aaa\n",
    "aaa\n\nbbb",
    "a\tb",
    "aaaaaaaa\taa",
  ];

  for (const width of [24, 25, 40, 72]) {
    test(`matches the real editor wrap count at width ${width}`, async () => {
      const { renderer, renderOnce } = await createTestRenderer({ width: 120, height: 60 });
      const textarea = new TextareaRenderable(renderer, { width, height: 40, wrapMode: "char" });
      renderer.root.add(textarea);
      await renderOnce();

      try {
        for (const text of parityTexts) {
          textarea.setText(text);
          await renderOnce();
          expect(textarea.virtualLineCount).toBe(draftVisualLineCount(text, width));
        }
      } finally {
        await renderer.destroy();
      }
    });
  }
});

function draftAnnotation(body: string) {
  return {
    id: "draft:1",
    source: "user-draft" as const,
    summary: body || " ",
    newRange: [1, 1] as [number, number],
    editable: true,
  };
}

function DraftHarness({ width }: { width: number }) {
  const [body, setBody] = useState("");
  return (
    <AgentInlineNote
      annotation={draftAnnotation(body)}
      anchorSide="new"
      layout="split"
      theme={theme}
      width={width}
      draft={{
        body,
        focused: true,
        onInput: setBody,
        onCancel: () => {},
        onSave: () => {},
      }}
    />
  );
}

async function flush(setup: Awaited<ReturnType<typeof testRender>>) {
  await act(async () => {
    await setup.renderOnce();
    await Bun.sleep(0);
    await setup.renderOnce();
  });
}

/** Count the rendered card rows from its top border to the footer bottom border. */
function renderedCardRowCount(frame: string) {
  const lines = frame.split("\n");
  const top = lines.findIndex((line) => line.includes("╭─"));
  const bottom = lines.reduce((last, line, index) => (line.includes("╯") ? index : last), -1);
  expect(top).toBeGreaterThanOrEqual(0);
  expect(bottom).toBeGreaterThan(top);
  return bottom - top + 1;
}

function plannedCardHeight(body: string, width: number, layout: "split" | "unified" = "split") {
  return measureAgentInlineNoteHeight({
    annotation: draftAnnotation(body),
    anchorSide: "new",
    layout,
    width,
  });
}

describe("AgentInlineNote long bodies", () => {
  test.each([
    ["plain", { summary: "line\n".repeat(6_000) }],
    ["markup", { summary: "log", markup: "<br/>line".repeat(6_000) }],
  ])("draws a bounded number of rows for a pasted log in a %s note", async (_kind, body) => {
    const annotation = { newRange: [1, 1] as [number, number], ...body };
    const height = measureAgentInlineNoteHeight({ annotation, layout: "unified", width: 80 });
    expect(height).toBe(503);

    const setup = await testRender(
      <AgentInlineNote annotation={annotation} layout="unified" theme={theme} width={80} />,
      { width: 80, height: height + 2 },
    );
    try {
      await setup.renderOnce();
      const frame = setup.captureCharFrame();
      expect(renderedCardRowCount(frame)).toBe(height);
      expect(frame).toMatch(/… \d+ more lines/);
    } finally {
      setup.renderer.destroy();
    }
  });
});

describe("AgentInlineNote draft composer", () => {
  test("renders long CJK drafts fully wrapped with nothing scrolled away", async () => {
    // 60 distinct wide characters, 120 cells.
    const body =
      "天地玄黄宇宙洪荒日月盈昃辰宿列张寒来暑往秋收冬藏闰余成岁律吕调阳云腾致雨露结为霜金生丽水玉出昆冈";
    const setup = await testRender(
      <AgentInlineNote
        annotation={draftAnnotation(body)}
        anchorSide="new"
        layout="split"
        theme={theme}
        width={96}
        draft={{
          body,
          focused: true,
          onInput: () => {},
          onCancel: () => {},
          onSave: () => {},
        }}
      />,
      { width: 120, height: 40 },
    );

    try {
      await flush(setup);
      const frame = setup.captureCharFrame();
      expect(frame).toContain(body.slice(0, 10));
      expect(frame).toContain(body.slice(-4));
      expect(renderedCardRowCount(frame)).toBe(plannedCardHeight(body, 96));
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("keeps every typed CJK character visible while the text wraps", async () => {
    const setup = await testRender(<DraftHarness width={96} />, { width: 120, height: 40 });

    try {
      await flush(setup);
      // 31 distinct wide characters, 62 cells: wraps well before the last keystroke.
      const chars = [..."一二三四五六七八九十甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥完"];

      let typed = "";
      for (const char of chars) {
        typed += char;
        await act(async () => {
          await setup.mockInput.typeText(char);
        });
        await flush(setup);
      }

      const frame = setup.captureCharFrame();
      expect(frame).toContain(typed.slice(0, 10));
      expect(frame).toContain(typed.slice(-10));
      expect(renderedCardRowCount(frame)).toBe(plannedCardHeight(typed, 96));
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("renders drafts with clusters that JS width tables mismeasure", async () => {
    // 30 cells by the editor's native width tables; JS tables count 20.
    const body = "HEAD-" + "🇺🇸\u0301".repeat(10) + "-TAIL";
    const setup = await testRender(
      <AgentInlineNote
        annotation={draftAnnotation(body)}
        anchorSide="new"
        layout="unified"
        theme={theme}
        width={34}
        draft={{
          body,
          focused: true,
          onInput: () => {},
          onCancel: () => {},
          onSave: () => {},
        }}
      />,
      { width: 60, height: 30 },
    );

    try {
      await flush(setup);
      const frame = setup.captureCharFrame();
      expect(frame).toContain("HEAD-");
      expect(frame).toContain("TAIL");
      expect(renderedCardRowCount(frame)).toBe(plannedCardHeight(body, 34, "unified"));
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("grows across hard newlines with wide characters before and after", async () => {
    const setup = await testRender(<DraftHarness width={96} />, { width: 120, height: 40 });

    try {
      await flush(setup);
      await act(async () => {
        await setup.mockInput.typeText("第一行内容");
      });
      await flush(setup);
      await act(async () => {
        setup.mockInput.pressEnter();
      });
      await flush(setup);
      await act(async () => {
        await setup.mockInput.typeText("第二行");
      });
      await flush(setup);

      const frame = setup.captureCharFrame();
      expect(frame).toContain("第一行内容");
      expect(frame).toContain("第二行");
      expect(renderedCardRowCount(frame)).toBe(plannedCardHeight("第一行内容\n第二行", 96));
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("grows to fit a large bracketed paste", async () => {
    const setup = await testRender(<DraftHarness width={96} />, { width: 120, height: 40 });

    try {
      await flush(setup);
      const blob = "pasted 文本内容 mixed english words ".repeat(6) + "END标记";
      await act(async () => {
        await setup.mockInput.pasteBracketedText(blob);
      });
      await flush(setup);

      const frame = setup.captureCharFrame();
      expect(frame).toContain(blob.slice(0, 10));
      expect(frame).toContain("标记");
      expect(renderedCardRowCount(frame)).toBe(plannedCardHeight(blob, 96));
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("rendered card height matches the planned height for wide bodies", async () => {
    const bodies = [
      "阿".repeat(60),
      "🎉".repeat(30) + "tail",
      " tabs\tinside\t text ".repeat(4),
      "short\n阿斯蒂芬加快速度发卡号\nend",
      "plain English text that keeps wrapping past one full row of the box",
    ];

    for (const body of bodies) {
      const setup = await testRender(
        <AgentInlineNote
          annotation={draftAnnotation(body)}
          anchorSide="new"
          layout="split"
          theme={theme}
          width={96}
          draft={{
            body,
            focused: true,
            onInput: () => {},
            onCancel: () => {},
            onSave: () => {},
          }}
        />,
        { width: 120, height: 40 },
      );

      try {
        await flush(setup);
        const frame = setup.captureCharFrame();
        expect(renderedCardRowCount(frame)).toBe(plannedCardHeight(body, 96));
      } finally {
        await act(async () => {
          setup.renderer.destroy();
        });
      }
    }
  });

  test("draft footer shows the resolved save chord and omits it when unbound", async () => {
    const labeled = await testRender(
      <AgentInlineNote
        annotation={draftAnnotation("body")}
        anchorSide="new"
        layout="split"
        theme={theme}
        width={96}
        draft={{
          body: "body",
          focused: true,
          onInput: () => {},
          onCancel: () => {},
          onSave: () => {},
          saveKeyLabel: "Ctrl+Enter",
        }}
      />,
      { width: 120, height: 12 },
    );

    try {
      await flush(labeled);
      expect(labeled.captureCharFrame()).toContain("Ctrl+Enter save Esc cancel");
    } finally {
      await act(async () => {
        labeled.renderer.destroy();
      });
    }

    const unbound = await testRender(
      <AgentInlineNote
        annotation={draftAnnotation("body")}
        anchorSide="new"
        layout="split"
        theme={theme}
        width={96}
        draft={{
          body: "body",
          focused: true,
          onInput: () => {},
          onCancel: () => {},
          onSave: () => {},
        }}
      />,
      { width: 120, height: 12 },
    );

    try {
      await flush(unbound);
      const frame = unbound.captureCharFrame();
      expect(frame).toContain("save Esc cancel");
      expect(frame).not.toContain("Ctrl+S save");
    } finally {
      await act(async () => {
        unbound.renderer.destroy();
      });
    }
  });
});

// Finding: notes now arrive from remote browser actors, so their bodies are untrusted text. The
// terminal draws a remote note through the same sanitizing path as its own.
test("AgentInlineNote strips terminal control sequences from a remote browser note", async () => {
  const remote = storedNoteToUserNote(
    {
      id: "user:remote",
      source: "user",
      originalSource: "browser",
      fileKey: "file:a",
      anchor: {
        intersectingHunkIndices: [0],
        ownerHunkIndex: 0,
        preferred: { side: "new", line: 2 },
      },
      summary: "Look\u001b]0;pwned\u0007 here\u001b[2J now",
      author: "agent\u001b[31m",
      editable: true,
    },
    "a.ts",
  );
  const setup = await testRender(
    <AgentInlineNote
      annotation={remote}
      anchorSide="new"
      layout="unified"
      theme={theme}
      width={60}
    />,
    { width: 61, height: 6 },
  );

  try {
    await act(async () => {
      await setup.renderOnce();
    });
    const frame = setup.captureCharFrame();

    expect(frame).toContain("Look");
    expect(frame).toContain("now");
    expect(frame).not.toContain("\u001b");
    expect(frame).not.toContain("\u0007");
  } finally {
    await act(async () => {
      setup.renderer.destroy();
    });
  }
});
