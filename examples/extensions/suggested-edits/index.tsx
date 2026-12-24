import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { useSyncExternalStore, type ReactNode } from "react";
import type {
  ExtensionCommandContext,
  ExtensionLineHighlight,
  ExtensionPaneProps,
  HunkExtensionAPI,
} from "hunkdiff/extension";
import { patchNewLines } from "./suggestions";
import { SuggestionTracker, type Suggestion, type SuggestionVerdict } from "./tracker";

const PANE = "suggestions";
const HIGHLIGHTER = "target";
const REPOSITORY_MARKERS = [".git", ".jj", ".sl", ".hg"];

/** Find a suggestion's file in the visible review. */
function visibleFile(ctx: ExtensionCommandContext, item: Suggestion) {
  return ctx.selection.files.find((file) => file.path === item.path);
}

/**
 * Report whether a reviewed file was edited on disk since Hunk read it.
 *
 * Hunk caches a review's documents until the next reload, so `readDocument` alone could return
 * older text and the write would silently undo a newer edit. An unreadable or unlocatable file
 * answers `false`: the host still verifies the target itself before writing.
 */
async function changedOnDisk(cwd: string, path: string, reviewed: string) {
  for (let root = cwd; ; root = dirname(root)) {
    if (REPOSITORY_MARKERS.some((marker) => existsSync(join(root, marker)))) {
      const text = await readFile(join(root, path), "utf8").catch(() => null);
      return text !== null && text !== reviewed;
    }
    if (dirname(root) === root) return false;
  }
}

/** Clip one line to a pane column, dropping control characters a note or file may carry. */
function clip(text: string, width: number) {
  const plain = text.replace(/\t/gu, "  ").replace(/\p{Cc}/gu, "");
  return plain.length > width ? `${plain.slice(0, Math.max(0, width - 1))}…` : plain;
}

/** Create the pane that lists suggestions beside a preview of the active one. */
function createSuggestionsPane(tracker: SuggestionTracker) {
  return function SuggestionsPane({
    actions,
    files,
    height,
    keybindings,
    theme,
    width,
  }: ExtensionPaneProps): ReactNode {
    const items = useSyncExternalStore(tracker.subscribe, tracker.suggestions);
    const active = tracker.active();
    const keyFor = (id: string) => keybindings.getKeys(`suggested-edits.${id}`)[0] ?? "menu";

    const listWidth = Math.max(24, Math.floor(width * 0.42));
    const previewWidth = Math.max(0, width - listWidth - 3);
    const rows = Math.max(0, height - 1);
    const activeIndex = active ? items.indexOf(active) : 0;
    const first = Math.max(0, Math.min(activeIndex - rows + 1, items.length - rows));

    /** Preview a clicked suggestion and bring its lines into view. */
    const choose = (item: Suggestion) => {
      tracker.activate(item);
      const file = files.find((candidate) => candidate.path === item.path);
      const line = tracker.line(item);
      if (file && line !== null) actions.revealLine(file.id, "new", line);
    };

    return (
      <box style={{ width, height, flexDirection: "column", backgroundColor: theme.panel }}>
        <text fg={theme.muted}>
          {clip(
            ` Suggested edits · ${tracker.pending().length} to review   ${keyFor("apply")} apply   ${keyFor("next")} next   ${keyFor("previous")} previous   ${keyFor("toggle")} close`,
            width,
          )}
        </text>
        {items.length === 0 ? (
          <text fg={theme.muted}>{" No notes in this review carry a suggestion block."}</text>
        ) : (
          <box style={{ flexDirection: "row", width, height: rows }}>
            <box style={{ flexDirection: "column", width: listWidth, height: rows }}>
              {items.slice(first, first + rows).map((item) => {
                const verdict = tracker.outline(item);
                const mark = tracker.isApplied(item) ? "✓" : verdict.ready ? "•" : "!";
                const line = tracker.line(item);
                return (
                  <box
                    key={item.id}
                    style={{
                      width: listWidth,
                      height: 1,
                      backgroundColor: item === active ? theme.selectedHunk : theme.panel,
                    }}
                    onMouseUp={() => choose(item)}
                  >
                    <text
                      fg={
                        mark === "✓"
                          ? theme.badgeAdded
                          : mark === "!"
                            ? theme.muted
                            : item === active
                              ? theme.accent
                              : theme.text
                      }
                    >
                      {clip(
                        ` ${mark} ${item.path}${line === null ? "" : `:${line}`}  ${item.label}`,
                        listWidth,
                      )}
                    </text>
                  </box>
                );
              })}
            </box>
            <box style={{ width: 1, height: rows, backgroundColor: theme.panelAlt }} />
            {active ? (
              <box style={{ flexDirection: "column", width: previewWidth, height: rows }}>
                {previewRows(tracker, active, rows).map((row, index) => (
                  <text
                    key={index}
                    fg={
                      row.kind === "removed"
                        ? theme.badgeRemoved
                        : row.kind === "added"
                          ? theme.badgeAdded
                          : theme.muted
                    }
                  >
                    {clip(` ${row.text}`, previewWidth)}
                  </text>
                ))}
              </box>
            ) : null}
          </box>
        )}
      </box>
    );
  };
}

/** Describe the active suggestion as a small diff that fits the pane. */
function previewRows(tracker: SuggestionTracker, item: Suggestion, limit: number) {
  const verdict = tracker.outline(item);
  const status = tracker.isApplied(item)
    ? "applied"
    : verdict.ready
      ? item.replacement.length === 0
        ? "deletes these lines"
        : "replaces these lines"
      : `cannot apply: ${verdict.reason}`;
  const rows: { kind: "info" | "removed" | "added"; text: string }[] = [
    { kind: "info", text: `${item.author} · ${status}` },
    ...(verdict.ready && !tracker.isApplied(item) ? verdict.current : []).map((text) => ({
      kind: "removed" as const,
      text: `- ${text}`,
    })),
    ...item.replacement.map((text) => ({ kind: "added" as const, text: `+ ${text}` })),
  ];

  if (rows.length <= limit) return rows;
  const hidden = rows.length - limit + 1;
  return [
    ...rows.slice(0, Math.max(0, limit - 1)),
    { kind: "info" as const, text: `… ${hidden} more lines` },
  ];
}

/** Register commands, the pane, and the marks for reviewing suggested edits. */
export default function registerSuggestedEdits(hunk: HunkExtensionAPI) {
  const tracker = new SuggestionTracker();

  hunk.registerPane({
    id: PANE,
    title: "Suggested edits",
    placement: "bottom",
    height: { preferred: 9, min: 4, max: 24 },
    component: createSuggestionsPane(tracker),
  });

  hunk.registerLineHighlighter({
    id: HIGHLIGHTER,
    highlight({ file }) {
      const item = tracker.active();
      if (!item || item.path !== file.path || tracker.isApplied(item)) return null;
      const verdict = tracker.outline(item);
      if (!verdict.ready) return null;

      const shown = patchNewLines(file.patch);
      const marks: ExtensionLineHighlight[] = [];
      for (let line = verdict.range[0]; line <= verdict.range[1]; line += 1) {
        const text = shown.get(line);
        if (text) marks.push({ side: "new", line, range: [0, text.length], tone: "warning" });
      }
      return marks;
    },
  });

  hunk.on("changeset_loaded", ({ changeset }) => tracker.setFiles(changeset.files));

  hunk.on("note_changed", ({ kind, note }, ctx) => {
    tracker.noteChanged(kind, note);
    announce(ctx);
  });

  /** Keep a pending count on the status row, and give the row back when nothing is left. */
  function announce(ctx: Pick<ExtensionCommandContext, "statusLine">) {
    const count = tracker.pending().length;
    if (count === 0) {
      ctx.statusLine.clear("pending");
      return;
    }
    ctx.statusLine.set({
      id: "pending",
      alignment: "right",
      spans: [{ text: `${count} suggested edit${count === 1 ? "" : "s"}`, tone: "accent" }],
    });
  }

  /** Read every saved note, including any that arrived before this extension was listening. */
  function sync(ctx: ExtensionCommandContext) {
    const snapshot = ctx.review.snapshot();
    if (!snapshot) return false;
    tracker.sync(snapshot.notes, snapshot.files);
    announce(ctx);
    return true;
  }

  /** Show one suggestion in the pane and in the diff. */
  function preview(ctx: ExtensionCommandContext, item: Suggestion) {
    tracker.activate(item);
    ctx.panes.open(PANE);
    ctx.highlights.refresh(HIGHLIGHTER);

    const file = visibleFile(ctx, item);
    const line = tracker.line(item);
    if (!file) ctx.notify(`${item.path || "That file"} is hidden by the file filter`, "warning");
    else if (line !== null && item.resolution !== "orphaned") {
      ctx.navigation.revealLine(file.id, "new", line);
    }
  }

  /** Move the preview, or say that there is nothing to preview. */
  function step(ctx: ExtensionCommandContext, direction: 1 | -1) {
    if (!sync(ctx)) return;
    const item = tracker.step(direction);
    if (item) preview(ctx, item);
    else ctx.notify("No suggested edits left to review");
  }

  /** Pick the suggestion the current line or hunk is asking about. */
  async function suggestionAtSelection(ctx: ExtensionCommandContext): Promise<Suggestion | null> {
    const { file, hunkIndex, currentLine } = ctx.selection;
    const inFile = tracker.pending().filter((item) => item.path === file?.path);
    const bounds = file?.hunks?.[hunkIndex ?? -1]?.newRange;

    /** Keep suggestions whose lines meet an inclusive range. */
    const touching = (start: number, end: number) =>
      inFile.filter((item) => {
        const line = tracker.line(item);
        const length = item.range ? item.range[1] - item.range[0] : 0;
        return line !== null && line <= end && line + length >= start;
      });

    const atLine = currentLine?.side === "new" ? touching(currentLine.line, currentLine.line) : [];
    const candidates = atLine.length > 0 ? atLine : bounds ? touching(...bounds) : [];
    if (candidates.length === 0) {
      ctx.notify("No suggested edit here");
      return null;
    }

    const active = tracker.active();
    if (candidates.length === 1 || (active && candidates.includes(active))) {
      return candidates.length === 1 ? candidates[0]! : active;
    }

    const options = candidates.map(
      (item, index) => `${index + 1}. line ${tracker.line(item)} · ${item.author} · ${item.label}`,
    );
    const picked = await ctx.dialogs.select({ title: "Apply which suggestion?", options });
    return candidates[Number(/^\d+/u.exec(picked ?? "")?.[0]) - 1] ?? null;
  }

  /** Write one suggestion to the working tree after checking it still fits. */
  async function applySuggestion(ctx: ExtensionCommandContext) {
    if (!sync(ctx)) return;
    const item = await suggestionAtSelection(ctx);
    if (!item) return;
    preview(ctx, item);

    const file = visibleFile(ctx, item);
    if (!file || !ctx.workspace.canWriteDocument(file.id)) {
      ctx.notify("Suggestions can only be applied to an unstaged working-tree review", "warning");
      return;
    }

    const document = await ctx.workspace.readDocument(file.id, "new");
    if (document === null) {
      ctx.notify(`Could not read ${item.path}`, "warning");
      return;
    }

    const verdict: SuggestionVerdict = (await changedOnDisk(ctx.cwd, item.path, document))
      ? { ready: false, reason: "the file changed on disk; refresh the review" }
      : tracker.verdict(item, document);
    if (!verdict.ready) {
      ctx.notify(`Not applied: ${verdict.reason}`, "warning");
      return;
    }

    const edit = tracker.planApply(item, verdict, document);
    const result = await ctx.workspace.writeDocument({ fileId: file.id, text: edit.text });
    if (result.ok) edit.commit();
    else if (result.reason !== "cancelled") ctx.notify(result.detail, "warning");
  }

  hunk.registerCommand({ id: "apply", title: "Apply suggested edit", key: "A" }, applySuggestion);
  hunk.registerCommand({ id: "next", title: "Next suggested edit", key: "f7" }, (ctx) =>
    step(ctx, 1),
  );
  hunk.registerCommand({ id: "previous", title: "Previous suggested edit", key: "f6" }, (ctx) =>
    step(ctx, -1),
  );
  hunk.registerCommand({ id: "toggle", title: "Toggle suggested edits pane", key: "f8" }, (ctx) => {
    sync(ctx);
    ctx.panes.toggle(PANE);
  });
}
