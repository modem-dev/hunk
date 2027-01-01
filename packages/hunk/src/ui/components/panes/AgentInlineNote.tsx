import {
  createTextAttributes,
  EditBuffer,
  EditorView,
  type TextareaRenderable,
} from "@opentui/core";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { DiffFile } from "../../../core/changeset/model";
import { reviewNoteThreadTitle } from "../../../core/review/noteLabels";
import type { LayoutMode } from "../../../core/run/commandInputs";
import type { AgentAnnotation } from "../../../extension-api/types";
import { agentNoteBoxLayout } from "../../lib/agentNoteGeometry";
import {
  annotationRangeLabel,
  inlineNoteTitle,
  type VisibleAgentNote,
} from "../../lib/agentAnnotations";
import { fileLabel } from "../../lib/files";
import { wrapText } from "../../lib/text";

import { sanitizeTerminalLine } from "../../../lib/terminalText";
import { fitText, measureTextWidth, padText, sliceTextByWidth } from "../../lib/text";
import { paintStmlSpan } from "../../lib/stml/codeHighlight";
import { resolveStmlColor } from "../../lib/stml/colors";
import { layoutStmlCached, type StmlLine, type StmlSpan } from "../../lib/stml/layout";
import { useStmlCodeHighlights } from "../../lib/stml/useStmlCodeHighlights";
import type { AppTheme } from "../../themes";

export interface AgentInlineNoteActions {
  onEdit?: () => void;
  onReply?: () => void;
  onDelete?: () => void;
  onDismiss?: () => void;
}

interface BorderActionItem {
  id: string;
  keyLabel: string;
  label: string;
  onMouseUp: () => void;
}

/**
 * Most body rows one saved card draws. Each row needs its own native text buffer, and the renderer
 * stops working once a few thousand exist, so a pasted log must not become that many rows.
 */
const MAX_NOTE_BODY_ROWS = 500;

/** Keep the first rows of a long note body and say how many the card leaves out. */
function limitNoteBodyRows<Row>(rows: Row[], describeRest: (text: string) => Row): Row[] {
  if (rows.length <= MAX_NOTE_BODY_ROWS) return rows;

  const kept = rows.slice(0, MAX_NOTE_BODY_ROWS - 1);
  return [...kept, describeRest(`… ${rows.length - kept.length} more lines`)];
}

interface AgentInlineNoteLine {
  kind: "summary" | "rationale";
  text: string;
}

/**
 * Lay out an annotation's optional STML markup body for one content width.
 *
 * Returns null when the annotation has no markup or the markup degrades to
 * nothing, so callers fall back to the plain summary/rationale body. Both
 * measurement and rendering call this with the same width, which keeps the
 * planned row height and the mounted card height in exact lockstep.
 */
export function agentInlineNoteMarkupLines(
  annotation: AgentAnnotation,
  contentWidth: number,
): StmlLine[] | null {
  if (!annotation.markup || annotation.source === "user-draft") {
    return null;
  }

  const { lines } = layoutStmlCached(annotation.markup, contentWidth);
  return lines.length > 0 ? limitNoteBodyRows(lines, (text) => ({ spans: [{ text }] })) : null;
}

let draftMeasureView: { buffer: EditBuffer; view: EditorView } | null = null;

/**
 * Count the composer's visual rows for one body at one content width.
 *
 * Measured through the editor's own native buffer because JS width tables
 * disagree with it on some clusters (e.g. an emoji flag followed by a
 * combining mark). This count must match the editor exactly: the
 * row-windowed stream plans note heights from it before the card mounts,
 * and the editor clamps its wrap count to its viewport height, so an
 * undercount would hide rows instead of revealing them.
 */
export function draftVisualLineCount(text: string, width: number) {
  if (!draftMeasureView) {
    const buffer = EditBuffer.create("unicode");
    const view = EditorView.create(buffer, 1, 1);
    view.setWrapMode("char");
    draftMeasureView = { buffer, view };
  }

  const { buffer, view } = draftMeasureView;
  view.setViewport(0, 0, Math.max(1, width), 1);
  buffer.setText(text);
  return view.getTotalVirtualLineCount();
}

/** Wrap text while preserving author-entered line breaks in review notes. */
function wrapNoteText(text: string, width: number) {
  return text.split("\n").flatMap((line) => wrapText(sanitizeTerminalLine(line), width));
}

// A note's age is the shared rule (`core/review/noteLabels.ts`), as the browser's cards show it.
export { reviewNoteAge as shortReviewNoteAge } from "../../../core/review/noteLabels";

/** Keep the identifying tail of a path visible inside a fixed terminal-cell width. */
function fitTrailingText(text: string, width: number, overflowMarker = "...") {
  const safeWidth = Math.max(0, width);
  const measuredWidth = measureTextWidth(text);
  if (measuredWidth <= safeWidth) {
    return text;
  }
  const marker = fitText(overflowMarker, safeWidth, "");
  const markerWidth = measureTextWidth(marker);
  const tailWidth = Math.max(0, safeWidth - markerWidth);
  return `${marker}${sliceTextByWidth(text, measuredWidth - tailWidth, tailWidth).text}`;
}

/** Build the compact author-and-age title used by semantic thread cards, sanitized for a cell. */
function threadedInlineNoteTitle(annotation: AgentAnnotation) {
  return reviewNoteThreadTitle({
    source: annotation.source === "user" ? "user" : "agent",
    author: sanitizeTerminalLine(annotation.author?.trim() ?? ""),
    ...(annotation.createdAt !== undefined ? { createdAt: annotation.createdAt } : {}),
  });
}

function agentInlineNoteBodyLines(
  annotation: AgentAnnotation,
  contentWidth: number,
): AgentInlineNoteLine[] {
  const lines: AgentInlineNoteLine[] = [
    ...wrapNoteText(annotation.summary, contentWidth).map((text) => ({
      kind: "summary" as const,
      text,
    })),
    ...(annotation.rationale
      ? wrapNoteText(annotation.rationale, contentWidth).map((text) => ({
          kind: "rationale" as const,
          text,
        }))
      : []),
  ];
  return limitNoteBodyRows(lines, (text) => ({ kind: "rationale", text }));
}

export function measureAgentInlineNoteHeight({
  annotation,
  anchorSide,
  layout,
  width,
  threadDepth = 0,
}: {
  annotation: AgentAnnotation;
  anchorSide?: "old" | "new";
  layout: Exclude<LayoutMode, "auto">;
  width: number;
  actions?: AgentInlineNoteActions;
  threadDepth?: number;
}) {
  const { contentWidth } = agentNoteBoxLayout({ anchorSide, layout, width, threadDepth });

  if (annotation.source === "user-draft") {
    // Match saved-card spacing: top border + top padding + textarea rows + bottom border.
    return draftVisualLineCount(annotation.summary, contentWidth) + 3;
  }

  const markupLines = agentInlineNoteMarkupLines(annotation, contentWidth);
  const bodyLineCount = markupLines
    ? markupLines.length
    : agentInlineNoteBodyLines(annotation, contentWidth).length;

  // top border + top padding row + body lines + bottom border. Saved actions replace
  // border cells on hover, so capabilities never change card geometry.
  return 3 + bodyLineCount;
}

/** Render the note card itself before the start of an annotated range. */
export function AgentInlineNote({
  annotation,
  active = false,
  actionKeyLabels,
  anchorSide,
  file,
  layout,
  noteCount = 1,
  noteIndex = 0,
  revealed = false,
  rangeGuideConnection,
  draft,
  actions,
  onActivate,
  onClose,
  thread,
  threadDepth = thread?.depth ?? 0,
  theme,
  width,
}: {
  annotation: AgentAnnotation;
  active?: boolean;
  actionKeyLabels?: { delete: string; edit: string; reply: string };
  anchorSide?: "old" | "new";
  file?: DiffFile;
  layout: Exclude<LayoutMode, "auto">;
  noteCount?: number;
  noteIndex?: number;
  /**
   * Mark the note the last note jump landed on. It shares the active card's bright border
   * and `●`, but advertises no actions because the note keys do not address it.
   */
  revealed?: boolean;
  /** Join the card's top-right corner to the external range rail. */
  rangeGuideConnection?: "terminate" | "continue";
  draft?: VisibleAgentNote["draft"];
  actions?: AgentInlineNoteActions;
  /** Make this saved note the keyboard action target when its card is clicked. */
  onActivate?: () => void;
  /** Legacy compact delete affordance; semantic cards use explicit `actions`. */
  onClose?: () => void;
  thread?: VisibleAgentNote["thread"];
  /** Compatibility input for isolated card callers; render plans pass `thread`. */
  threadDepth?: number;
  theme: AppTheme;
  width: number;
}) {
  const textareaRef = useRef<TextareaRenderable | null>(null);
  const [actionsHovered, setActionsHovered] = useState(false);
  const [hoveredActionId, setHoveredActionId] = useState<string | null>(null);
  const isDraft = Boolean(draft);
  const hasSavedActions = Boolean(actions && Object.values(actions).some(Boolean));
  /** Reveal card actions while the pointer is over a saved note. */
  const showActions = () => setActionsHovered(true);

  useEffect(() => {
    if (isDraft || !hasSavedActions) {
      setActionsHovered(false);
    }
    setHoveredActionId(null);
  }, [hasSavedActions, isDraft]);

  useLayoutEffect(() => {
    if (!draft) {
      return;
    }

    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }

    const originalFocus = textarea.focus.bind(textarea);
    const originalBlur = textarea.blur.bind(textarea);
    let active = true;

    textarea.focus = () => {
      originalFocus();
      if (active) {
        draft.onFocus?.();
      }
    };

    textarea.blur = () => {
      originalBlur();
      if (active) {
        draft.onBlur?.();
      }
    };

    return () => {
      active = false;
      textarea.focus = originalFocus;
      textarea.blur = originalBlur;
    };
  }, [draft]);

  const rangeLabel = annotationRangeLabel(annotation, file);
  const [titleLead, titleLocation] =
    !draft && thread
      ? [threadedInlineNoteTitle(annotation), ` · ${rangeLabel}`]
      : [inlineNoteTitle(annotation, noteIndex, noteCount), ` - ${rangeLabel}`];
  const { boxWidth, boxLeft, contentWidth } = agentNoteBoxLayout({
    anchorSide,
    layout,
    width,
    threadDepth,
  });
  const markupLines = agentInlineNoteMarkupLines(annotation, contentWidth);
  const codeHighlights = useStmlCodeHighlights(markupLines, theme);
  const rangeConnectorGap = Math.max(0, width - boxLeft - boxWidth);
  const renderRangeGuideConnector = () =>
    rangeGuideConnection ? (
      <box
        style={{
          width: rangeConnectorGap + 1,
          height: 1,
          backgroundColor: theme.panel,
        }}
      >
        <text fg={theme.noteBorder} bg={theme.panel}>
          {`${"─".repeat(rangeConnectorGap)}${rangeGuideConnection === "continue" ? "┤" : "┘"}`}
        </text>
      </box>
    ) : null;
  const renderRangeGuideContinuation = (height: number) =>
    rangeGuideConnection === "continue" ? (
      <box
        style={{
          position: "absolute",
          left: width,
          top: 1,
          width: 1,
          height: Math.max(0, height - 1),
          flexDirection: "column",
        }}
      >
        {Array.from({ length: Math.max(0, height - 1) }, (_, index) => (
          <text key={`range-guide-continuation:${index}`} fg={theme.noteBorder} bg={theme.panel}>
            │
          </text>
        ))}
      </box>
    ) : null;
  const visualThreadDepth = Math.min(Math.max(0, threadDepth), 3);
  const connectorWidth = visualThreadDepth * 2;
  const connectorLeft = Math.max(0, boxLeft - connectorWidth);
  const ancestorGuides = thread?.ancestorHasNextSibling ?? [];
  const displayedAncestorGuides =
    visualThreadDepth > 1 ? ancestorGuides.slice(-(visualThreadDepth - 1)) : [];
  const threadGuideColor = theme.muted;

  /** Draw one tree prefix without changing the card's measured placement. */
  const threadGutterText = (row: "top" | "continuation") => {
    if (!thread || visualThreadDepth === 0) {
      return " ".repeat(boxLeft);
    }

    const segments = Array.from({ length: visualThreadDepth }, (_, depth) => {
      if (depth < visualThreadDepth - 1) {
        return displayedAncestorGuides[depth] ? "│ " : "  ";
      }
      if (row === "top") {
        return thread.hasNextSibling ? "├─" : "╰─";
      }
      return thread.hasNextSibling ? "│ " : "  ";
    });
    return `${" ".repeat(connectorLeft)}${segments.join("")}`;
  };
  const draftInnerWidth = Math.max(1, boxWidth - 2);
  const draftContentWidth = Math.max(1, draftInnerWidth - 2);
  const draftVisibleRows = draft ? draftVisualLineCount(draft.body, draftContentWidth) : 0;

  useLayoutEffect(() => {
    if (!draft || draftVisibleRows <= 0) {
      return;
    }

    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }

    const viewport = textarea.editorView.getViewport();
    if (viewport.offsetY === 0 && viewport.height === draftVisibleRows) {
      return;
    }

    // The textarea follows the cursor after Enter while its old one-line viewport is still active.
    // Once the composer grows to fit the new line, reset the viewport so previous lines stay visible.
    textarea.editorView.setViewport(viewport.offsetX, 0, viewport.width, draftVisibleRows, false);
    textarea.requestRender();
  }, [draft, draftVisibleRows]);

  const lines = agentInlineNoteBodyLines(annotation, contentWidth);
  const closeText = onClose ? "[x]" : "";
  const closeGapWidth = closeText ? 1 : 0;
  const closeWidth = closeText.length;
  const marked = active || revealed;
  // Built-in themes derive `noteBorder` from `accent`, so an accent border would mark nothing.
  const savedBorderColor = marked ? theme.noteTitleText : theme.noteBorder;
  const savedTitleBudget = Math.max(0, boxWidth - 4 - closeGapWidth - closeWidth);
  // The marker takes its cells from the author or path, never from the line range at the end.
  const titleMarker = marked ? "● " : "";
  const titleMarkerWidth = measureTextWidth(titleMarker);
  const savedTitleText = (() => {
    if (!thread || !file) {
      const overflowWidth =
        measureTextWidth(` ${titleMarker}${titleLead}${titleLocation} `) - savedTitleBudget;
      const leadBudget =
        measureTextWidth(titleLead) - Math.min(titleMarkerWidth, Math.max(0, overflowWidth));
      const fittedLead = fitText(titleLead, leadBudget, "…");
      return fitText(` ${titleMarker}${fittedLead}${titleLocation} `, savedTitleBudget);
    }

    const author = threadedInlineNoteTitle(annotation);
    const path = fileLabel(file);
    const range = annotationRangeLabel(annotation);
    // Keep all three identities represented at the minimum card width: author may
    // collapse first, while the path keeps a recognizable tail and the range keeps
    // its leading line address.
    const fixedSeparatorWidth = 6;
    const contentBudget = Math.max(0, savedTitleBudget - fixedSeparatorWidth);
    const rangeBudget = Math.min(
      measureTextWidth(range),
      Math.max(3, Math.floor(contentBudget * 0.4)),
    );
    const remainingBeforeRange = Math.max(0, contentBudget - rangeBudget - titleMarkerWidth);
    const pathBudget = Math.min(
      measureTextWidth(path),
      Math.max(6, Math.floor(remainingBeforeRange * 0.55)),
    );
    const authorBudget = Math.max(0, remainingBeforeRange - pathBudget);
    const fittedAuthor = fitText(author, authorBudget, "…");
    const fittedPath = fitTrailingText(path, pathBudget);
    const fittedRange = fitText(range, rangeBudget, "…");
    return ` ${titleMarker}${fittedAuthor} · ${fittedPath} ${fittedRange} `;
  })();
  const savedTitleWidth = measureTextWidth(savedTitleText);
  const savedTopBorderSuffixWidth = Math.max(
    0,
    boxWidth - 3 - savedTitleWidth - closeGapWidth - closeWidth,
  );
  const savedTopPrefixWidth = 2 + savedTitleWidth + savedTopBorderSuffixWidth;
  const savedActionItems: BorderActionItem[] = actions
    ? [
        actions.onReply
          ? {
              id: "reply",
              keyLabel: actionKeyLabels?.reply ?? "",
              label: "reply",
              onMouseUp: actions.onReply,
            }
          : null,
        actions.onEdit
          ? {
              id: "edit",
              keyLabel: actionKeyLabels?.edit ?? "",
              label: "edit",
              onMouseUp: actions.onEdit,
            }
          : null,
        actions.onDelete
          ? {
              id: "delete",
              keyLabel: actionKeyLabels?.delete ?? "",
              label: "delete",
              onMouseUp: actions.onDelete,
            }
          : null,
        actions.onDismiss
          ? {
              id: "dismiss",
              keyLabel: actionKeyLabels?.delete ?? "",
              label: "dismiss",
              onMouseUp: actions.onDismiss,
            }
          : null,
      ].filter((item): item is BorderActionItem => item !== null)
    : [];

  /** Render clickable controls in place of the trailing cells of a bottom border. */
  const renderBottomBorder = (
    items: readonly BorderActionItem[],
    borderColor = theme.noteBorder,
  ) => {
    const availableItemsWidth = Math.max(0, boxWidth - 4);
    const itemWidth = (keyLabel: string, label: string) =>
      measureTextWidth(keyLabel) + (keyLabel && label ? 1 : 0) + measureTextWidth(label);
    const fullItemsWidth = items.reduce(
      (total, item, index) => total + itemWidth(item.keyLabel, item.label) + (index > 0 ? 1 : 0),
      0,
    );
    const showFullItems = fullItemsWidth <= availableItemsWidth;
    const compactItemWidth = Math.max(
      0,
      Math.floor((availableItemsWidth - Math.max(0, items.length - 1)) / items.length),
    );
    const renderedItems = items
      .map((item) => ({
        ...item,
        keyLabel: showFullItems
          ? item.keyLabel
          : fitTrailingText(item.keyLabel || item.label, compactItemWidth, "…"),
        displayLabel: showFullItems ? item.label : "",
      }))
      .filter((item) => item.keyLabel || item.displayLabel);
    const itemsWidth = renderedItems.reduce(
      (total, item, index) =>
        total + itemWidth(item.keyLabel, item.displayLabel) + (index > 0 ? 1 : 0),
      0,
    );
    const innerWidth = Math.max(0, boxWidth - 2);
    const overlayWidth = itemsWidth + 2;
    const leadingWidth = Math.max(0, innerWidth - overlayWidth);

    return (
      <box
        style={{
          width: boxWidth,
          height: 1,
          flexDirection: "row",
          backgroundColor: theme.noteBackground,
        }}
        onMouseMove={showActions}
        onMouseOver={showActions}
        onMouseOut={() => setActionsHovered(false)}
        onMouseUp={onActivate}
      >
        <text fg={borderColor} bg={theme.noteBackground}>
          {`╰${"─".repeat(leadingWidth)} `}
        </text>
        {renderedItems.map((item, index) => {
          const hovered = hoveredActionId === item.id;
          const backgroundColor = hovered ? theme.accentMuted : theme.noteBackground;
          const renderedItemWidth = itemWidth(item.keyLabel, item.displayLabel);
          return (
            <box
              key={item.id}
              style={{
                width: renderedItemWidth + (index > 0 ? 1 : 0),
                height: 1,
                flexDirection: "row",
                backgroundColor: theme.noteBackground,
              }}
            >
              {index > 0 ? <text bg={theme.noteBackground}> </text> : null}
              <box
                onMouseOver={() => setHoveredActionId(item.id)}
                onMouseOut={() =>
                  setHoveredActionId((current) => (current === item.id ? null : current))
                }
                onMouseUp={item.onMouseUp}
                style={{ width: renderedItemWidth, height: 1, backgroundColor }}
              >
                <text bg={backgroundColor}>
                  {item.keyLabel ? <span fg={theme.noteTitleText}>{item.keyLabel}</span> : null}
                  {item.displayLabel ? (
                    <span fg={hovered ? theme.text : theme.muted}>
                      {`${item.keyLabel ? " " : ""}${item.displayLabel}`}
                    </span>
                  ) : null}
                </text>
              </box>
            </box>
          );
        })}
        <text fg={borderColor} bg={theme.noteBackground}>
          {" ╯"}
        </text>
      </box>
    );
  };

  if (draft) {
    const draftVisibleLineCount = draftVisibleRows;
    const draftTitleText = fitText(` ${titleLead}${titleLocation} `, Math.max(0, boxWidth - 4));
    const draftTopBorderSuffix = `${"─".repeat(Math.max(0, boxWidth - 3 - draftTitleText.length))}${rangeGuideConnection ? "┬" : "╮"}`;
    const draftActionItems: BorderActionItem[] = [
      {
        id: "save",
        keyLabel: draft.saveKeyLabel ?? "",
        label: "save",
        onMouseUp: () => draft.onSave(textareaRef.current?.plainText),
      },
      { id: "cancel", keyLabel: "Esc", label: "cancel", onMouseUp: draft.onCancel },
    ];
    const draftTextareaRows = draftVisibleLineCount;
    const draftTopPaddingRows = 1;
    const renderDraftBodyPaddingRows = (keyPrefix: string, rowCount: number) =>
      Array.from({ length: rowCount }, (_, rowIndex) => (
        <box
          key={`${keyPrefix}:${rowIndex}`}
          style={{
            width: "100%",
            height: 1,
            flexDirection: "row",
            backgroundColor: theme.panel,
          }}
        >
          <box style={{ width: boxLeft, height: 1, backgroundColor: theme.panel }}>
            <text fg={threadGuideColor} bg={theme.panel}>
              {threadGutterText("continuation")}
            </text>
          </box>
          <box style={{ width: 1, height: 1, backgroundColor: theme.noteBackground }}>
            <text fg={theme.noteBorder} bg={theme.noteBackground}>
              │
            </text>
          </box>
          <box style={{ width: 1, height: 1, backgroundColor: theme.noteBackground }} />
          <box
            style={{ width: draftContentWidth, height: 1, backgroundColor: theme.noteBackground }}
          >
            <text bg={theme.noteBackground}>{" ".repeat(draftContentWidth)}</text>
          </box>
          <box style={{ width: 1, height: 1, backgroundColor: theme.noteBackground }} />
          <box style={{ width: 1, height: 1, backgroundColor: theme.noteBackground }}>
            <text fg={theme.noteBorder} bg={theme.noteBackground}>
              │
            </text>
          </box>
        </box>
      ));

    return (
      <box
        style={{
          position: "relative",
          width: "100%",
          flexDirection: "column",
          overflow: "visible",
          backgroundColor: theme.panel,
        }}
      >
        <box
          style={{
            width: "100%",
            height: 1,
            flexDirection: "row",
            backgroundColor: theme.panel,
          }}
        >
          <box style={{ width: boxLeft, height: 1, backgroundColor: theme.panel }}>
            <text fg={threadGuideColor} bg={theme.panel}>
              {threadGutterText("top")}
            </text>
          </box>
          <box style={{ width: boxWidth, height: 1, backgroundColor: theme.noteBackground }}>
            <text>
              <span fg={theme.noteBorder} bg={theme.noteBackground}>
                ╭─
              </span>
              <span fg={theme.noteTitleText} bg={theme.noteTitleBackground}>
                {draftTitleText}
              </span>
              <span fg={theme.noteBorder} bg={theme.noteBackground}>
                {draftTopBorderSuffix}
              </span>
            </text>
          </box>
          {renderRangeGuideConnector()}
        </box>

        {renderDraftBodyPaddingRows("draft-body-top-padding", draftTopPaddingRows)}

        <box
          style={{
            width: "100%",
            height: draftTextareaRows,
            flexDirection: "row",
            backgroundColor: theme.panel,
          }}
        >
          <box
            style={{
              width: boxLeft,
              height: draftTextareaRows,
              flexDirection: "column",
              backgroundColor: theme.panel,
            }}
          >
            {Array.from({ length: draftTextareaRows }, (_, rowIndex) => (
              <text
                key={`draft-textarea-thread-gutter:${rowIndex}`}
                fg={threadGuideColor}
                bg={theme.panel}
              >
                {threadGutterText("continuation")}
              </text>
            ))}
          </box>
          <box
            style={{
              width: 1,
              height: draftTextareaRows,
              flexDirection: "column",
              backgroundColor: theme.noteBackground,
            }}
          >
            {Array.from({ length: draftTextareaRows }, (_, rowIndex) => (
              <text
                key={`draft-textarea-left-border:${rowIndex}`}
                fg={theme.noteBorder}
                bg={theme.noteBackground}
              >
                │
              </text>
            ))}
          </box>
          <box
            style={{ width: 1, height: draftTextareaRows, backgroundColor: theme.noteBackground }}
          />
          <textarea
            ref={textareaRef}
            width={draftContentWidth}
            height={draftTextareaRows}
            initialValue={draft.body}
            placeholder="Write a note…"
            focused={draft.focused}
            wrapMode="char"
            backgroundColor={theme.noteBackground}
            textColor={theme.text}
            focusedBackgroundColor={theme.noteBackground}
            focusedTextColor={theme.text}
            keyBindings={[{ name: "j", ctrl: true, action: "newline" }]}
            onContentChange={() => {
              const nextBody = textareaRef.current?.plainText ?? "";
              // Deliberately not flushSync: burst input (chunked paste, key
              // repeat) emits many content changes in one stack, and forcing a
              // synchronous render per change nests renders until React hits
              // its nested-update limit. Batched propagation commits before
              // the next frame, so the resize still lands with the edit.
              draft.onInput(nextBody);
            }}
          />
          <box
            style={{ width: 1, height: draftTextareaRows, backgroundColor: theme.noteBackground }}
          />
          <box
            style={{
              width: 1,
              height: draftTextareaRows,
              flexDirection: "column",
              backgroundColor: theme.noteBackground,
            }}
          >
            {Array.from({ length: draftTextareaRows }, (_, rowIndex) => (
              <text
                key={`draft-textarea-right-border:${rowIndex}`}
                fg={theme.noteBorder}
                bg={theme.noteBackground}
              >
                │
              </text>
            ))}
          </box>
        </box>

        <box
          style={{
            width: "100%",
            height: 1,
            flexDirection: "row",
            backgroundColor: theme.panel,
          }}
        >
          <box style={{ width: boxLeft, height: 1, backgroundColor: theme.panel }}>
            <text fg={threadGuideColor} bg={theme.panel}>
              {threadGutterText("continuation")}
            </text>
          </box>
          {renderBottomBorder(draftActionItems)}
        </box>
        {renderRangeGuideContinuation(draftTextareaRows + 3)}
      </box>
    );
  }

  /** Resolve one painted run of an STML span into concrete OpenTUI text props for this theme. */
  const markupRunProps = (span: StmlSpan, fg: string | null) => ({
    fg: fg ?? theme.text,
    bg: resolveStmlColor(span.bg, theme) ?? theme.noteBackground,
    attributes: createTextAttributes({
      bold: span.bold,
      italic: span.italic,
      underline: span.underline,
      dim: span.dim,
      strikethrough: span.strike,
    }),
  });

  /** One card body row: left offset, side borders, and a one-line content cell. */
  const renderBodyRow = (key: string, content: ReactNode) => (
    <box
      key={key}
      style={{
        width: "100%",
        height: 1,
        flexDirection: "row",
        backgroundColor: theme.panel,
      }}
    >
      <box style={{ width: boxLeft, height: 1, backgroundColor: theme.panel }}>
        <text fg={threadGuideColor} bg={theme.panel}>
          {threadGutterText("continuation")}
        </text>
      </box>
      <box
        style={{
          width: boxWidth,
          height: 1,
          flexDirection: "row",
          backgroundColor: theme.noteBackground,
        }}
        onMouseMove={showActions}
        onMouseOver={showActions}
        onMouseOut={() => setActionsHovered(false)}
        onMouseDown={onActivate}
        onMouseUp={onActivate}
      >
        <box style={{ width: 1, height: 1, backgroundColor: theme.noteBackground }}>
          <text fg={savedBorderColor} bg={theme.noteBackground}>
            │
          </text>
        </box>
        <box style={{ width: 1, height: 1, backgroundColor: theme.noteBackground }} />
        <box
          style={{ width: contentWidth, height: 1, backgroundColor: theme.noteBackground }}
          onMouseDown={onActivate}
          onMouseUp={onActivate}
        >
          {content}
        </box>
        <box style={{ width: 1, height: 1, backgroundColor: theme.noteBackground }} />
        <box style={{ width: 1, height: 1, backgroundColor: theme.noteBackground }}>
          <text fg={savedBorderColor} bg={theme.noteBackground}>
            │
          </text>
        </box>
      </box>
    </box>
  );

  const renderMarkupBodyRow = (key: string, line: StmlLine) => {
    const usedWidth = line.spans.reduce((total, span) => total + measureTextWidth(span.text), 0);
    return renderBodyRow(
      key,
      <text bg={theme.noteBackground} onMouseDown={onActivate} onMouseUp={onActivate}>
        {line.spans.flatMap((span, spanIndex) =>
          paintStmlSpan(span, codeHighlights, theme).map((run, runIndex) => (
            <span key={`${key}:span:${spanIndex}:${runIndex}`} {...markupRunProps(span, run.fg)}>
              {run.text}
            </span>
          )),
        )}
        {usedWidth < contentWidth ? (
          <span bg={theme.noteBackground}>{" ".repeat(contentWidth - usedWidth)}</span>
        ) : null}
      </text>,
    );
  };

  const renderSavedBodyRow = (key: string, text: string, kind: AgentInlineNoteLine["kind"]) =>
    renderBodyRow(
      key,
      <text
        fg={kind === "summary" ? theme.text : theme.muted}
        bg={theme.noteBackground}
        onMouseDown={onActivate}
        onMouseUp={onActivate}
      >
        {padText(text, contentWidth)}
      </text>,
    );

  const bottomBorderInnerWidth = Math.max(0, boxWidth - 2);
  const showActionOverlay = (active || actionsHovered) && savedActionItems.length > 0;

  const savedHeight = (markupLines?.length ?? lines.length) + 3;

  return (
    <box
      style={{
        position: "relative",
        width: "100%",
        flexDirection: "column",
        overflow: "visible",
        backgroundColor: theme.panel,
      }}
    >
      <box
        style={{
          width: "100%",
          height: 1,
          flexDirection: "row",
          backgroundColor: theme.panel,
        }}
      >
        <box style={{ width: boxLeft, height: 1, backgroundColor: theme.panel }}>
          <text fg={threadGuideColor} bg={theme.panel}>
            {threadGutterText("top")}
          </text>
        </box>
        <box
          style={{
            width: boxWidth,
            height: 1,
            flexDirection: "row",
            backgroundColor: theme.noteBackground,
          }}
          onMouseMove={showActions}
          onMouseOver={showActions}
          onMouseOut={() => setActionsHovered(false)}
          onMouseUp={onActivate}
        >
          <box
            style={{ width: savedTopPrefixWidth, height: 1, backgroundColor: theme.noteBackground }}
            onMouseDown={onActivate}
            onMouseUp={onActivate}
          >
            <text onMouseDown={onActivate} onMouseUp={onActivate}>
              <span fg={savedBorderColor} bg={theme.noteBackground}>
                ╭─
              </span>
              <span fg={theme.noteTitleText} bg={theme.noteTitleBackground}>
                {savedTitleText}
              </span>
              <span fg={savedBorderColor} bg={theme.noteBackground}>
                {"─".repeat(savedTopBorderSuffixWidth)}
              </span>
            </text>
          </box>
          {closeText ? (
            <box style={{ width: closeGapWidth, height: 1, backgroundColor: theme.noteBackground }}>
              <text bg={theme.noteBackground}>{" ".repeat(closeGapWidth)}</text>
            </box>
          ) : null}
          {closeText ? (
            <box
              onMouseUp={onClose}
              style={{ width: closeWidth, height: 1, backgroundColor: theme.noteBackground }}
            >
              <text fg={theme.noteTitleText} bg={theme.noteTitleBackground}>
                {closeText}
              </text>
            </box>
          ) : null}
          <box style={{ width: 1, height: 1, backgroundColor: theme.noteBackground }}>
            <text fg={savedBorderColor} bg={theme.noteBackground}>
              {rangeGuideConnection ? "┬" : "╮"}
            </text>
          </box>
        </box>
        {renderRangeGuideConnector()}
      </box>

      {renderSavedBodyRow("saved-note-top-padding", "", "summary")}

      {markupLines
        ? markupLines.map((line, index) => renderMarkupBodyRow(`markup:${index}`, line))
        : lines.map((line, index) =>
            renderSavedBodyRow(`${line.kind}:${index}`, line.text, line.kind),
          )}

      <box
        style={{
          width: "100%",
          height: 1,
          flexDirection: "row",
          backgroundColor: theme.panel,
        }}
      >
        <box style={{ width: boxLeft, height: 1, backgroundColor: theme.panel }}>
          <text fg={threadGuideColor} bg={theme.panel}>
            {threadGutterText("continuation")}
          </text>
        </box>
        {showActionOverlay ? (
          renderBottomBorder(savedActionItems, savedBorderColor)
        ) : (
          <box
            style={{ width: boxWidth, height: 1, backgroundColor: theme.noteBackground }}
            onMouseOver={showActions}
            onMouseOut={() => setActionsHovered(false)}
            onMouseUp={onActivate}
          >
            <text fg={savedBorderColor} bg={theme.noteBackground}>
              {`╰${"─".repeat(bottomBorderInnerWidth)}╯`}
            </text>
          </box>
        )}
      </box>
      {renderRangeGuideContinuation(savedHeight)}
    </box>
  );
}
