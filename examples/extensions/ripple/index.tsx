import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import type {
  ExtensionChangeset,
  ExtensionPaneActions,
  ExtensionPaneProps,
  ExtensionPaneTheme,
  ExtensionStatusLineControls,
  HunkExtensionAPI,
} from "hunkdiff/extension";
import {
  findRipples,
  readRepositoryFile,
  type RippleResult,
  type SymbolRipple,
} from "./references";
import type { SymbolChangeKind } from "./symbols";

/** Whether the pane lists breakable uses across the review or everything about one hunk. */
type RippleScope = "review" | "hunk";

interface RippleState {
  readonly result: RippleResult | { readonly status: "searching" };
  readonly scope: RippleScope;
  /** Position among the listed references, clamped when rows change. */
  readonly focus: number;
}

/** One printable pane row: a symbol heading or one of its uses. */
type RippleRow =
  | { readonly kind: "symbol"; readonly ripple: SymbolRipple }
  | {
      readonly kind: "reference";
      readonly ripple: SymbolRipple;
      readonly reference: SymbolRipple["references"][number];
      readonly focusIndex: number;
    };

const KIND_LABEL: Readonly<Record<SymbolChangeKind, string>> = {
  removed: "removed",
  moved: "moved to another file",
  signature: "signature changed",
  body: "edited",
  added: "added",
};

/** Holds one loaded extension's search result and pane position outside React. */
class RippleController {
  state: RippleState = { result: { status: "searching" }, scope: "review", focus: 0 };
  /** Present only while the pane is mounted; keyboard modes have no navigation of their own. */
  paneActions: ExtensionPaneActions | null = null;
  /** The rows the mounted pane currently lists, which the keyboard moves through. */
  rows: readonly RippleRow[] = [];
  private listeners = new Set<() => void>();
  private search: AbortController | null = null;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  update(change: Partial<RippleState>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  /** Search again for one loaded changeset, replacing any search still running. */
  async refresh(
    cwd: string,
    changeset: ExtensionChangeset,
    statusLine: ExtensionStatusLineControls,
  ) {
    this.cancel();
    const search = new AbortController();
    this.search = search;
    this.update({ result: { status: "searching" }, focus: 0 });
    statusLine.clear("stranded");

    let result: RippleResult;
    try {
      result = await findRipples(cwd, changeset.files, search.signal);
    } catch (error) {
      if (search.signal.aborted) return;
      const detail = error instanceof Error ? error.message : String(error);
      result = { status: "unavailable", reason: `The search failed: ${detail}` };
    }
    if (search.signal.aborted) return;

    this.update({ result });
    const stranded = strandedCount(result);
    if (stranded > 0) {
      statusLine.set({
        id: "stranded",
        spans: [
          {
            text: `ripple: ${stranded} removed ${stranded === 1 ? "name is" : "names are"} still used`,
            tone: "removed",
          },
        ],
      });
    }
  }

  cancel() {
    this.search?.abort();
    this.search = null;
  }

  /** Move among references, ignoring the headings between them. */
  move(step: number) {
    const count = this.rows.filter((row) => row.kind === "reference").length;
    this.update({ focus: Math.max(0, Math.min(count - 1, this.state.focus + step)) });
  }

  focusedRow() {
    return this.rows.find(
      (row) => row.kind === "reference" && row.focusIndex === this.state.focus,
    ) as Extract<RippleRow, { kind: "reference" }> | undefined;
  }
}

/** Count removed names that code, rather than only prose, still uses. */
function strandedCount(result: RippleResult): number {
  if (result.status !== "ready") return 0;
  return result.ripples.filter(
    ({ symbol, references, total, alsoDefinedIn }) =>
      symbol.kind === "removed" &&
      !alsoDefinedIn &&
      (references.some((reference) => reference.isCode) || total > references.length),
  ).length;
}

/** Choose the ripples one scope lists. */
export function ripplesInScope(
  ripples: readonly SymbolRipple[],
  scope: RippleScope,
  selection: { readonly fileId: string | null; readonly hunkIndex: number | null },
): readonly SymbolRipple[] {
  return ripples.filter(({ symbol }) =>
    scope === "review"
      ? // Editing a body rarely breaks a caller, so those stay out of the review-wide list.
        symbol.kind !== "body"
      : symbol.fileId === selection.fileId &&
        selection.hunkIndex !== null &&
        symbol.hunkIndexes.includes(selection.hunkIndex),
  );
}

/** Flatten ripples into the exact rows the pane draws. */
export function buildRippleRows(ripples: readonly SymbolRipple[]): RippleRow[] {
  let focusIndex = 0;
  return ripples.flatMap((ripple): RippleRow[] => [
    { kind: "symbol", ripple },
    ...ripple.references.map(
      (reference): RippleRow => ({
        kind: "reference",
        ripple,
        reference,
        focusIndex: focusIndex++,
      }),
    ),
  ]);
}

/** Replace tabs and drop control characters so repository text cannot drive the terminal. */
function printable(text: string): string {
  // oxlint-disable-next-line no-control-regex
  return text.replaceAll("\t", "  ").replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
}

/** Describe one symbol heading. */
function symbolLabel({ symbol, total, references, alsoDefinedIn }: SymbolRipple): string {
  const uses = `${total} ${total === 1 ? "use" : "uses"} left`;
  const detail = symbol.replacedBy
    ? `, maybe now ${symbol.replacedBy}`
    : alsoDefinedIn
      ? `, but ${alsoDefinedIn} defines the same name`
      : "";
  const withheld = references.length === 0 ? " (too common to list)" : "";
  return `${symbol.name} · ${uses}${withheld} · ${KIND_LABEL[symbol.kind]}${detail}`;
}

/** Draw the lines surrounding the focused use, read from the working tree. */
function ReferencePeek({
  root,
  row,
  width,
  height,
  theme,
}: {
  readonly root: string;
  readonly row: Extract<RippleRow, { kind: "reference" }>;
  readonly width: number;
  readonly height: number;
  readonly theme: ExtensionPaneTheme;
}): ReactNode {
  const { path, line } = row.reference;
  const lines = useMemo(() => readRepositoryFile(root, path)?.split("\n"), [root, path]);
  const start = Math.max(0, line - 1 - Math.floor((height - 1) / 2));
  const shown = lines?.slice(start, start + height - 1) ?? [];
  const gutter = String(start + shown.length).length;

  return (
    <box style={{ width, height, flexDirection: "column", backgroundColor: theme.panel }}>
      <PaneLine
        width={width}
        fg={theme.muted}
        bg={theme.panel}
        text={lines ? ` ${path}:${line}` : ` ${path} cannot be shown`}
      />
      {shown.map((text, index) => {
        const number = start + index + 1;
        const focused = number === line;
        return (
          <PaneLine
            key={number}
            width={width}
            fg={focused ? theme.text : theme.muted}
            bg={focused ? theme.selectedHunk : theme.panel}
            text={` ${String(number).padStart(gutter)}  ${text}`}
          />
        );
      })}
    </box>
  );
}

/** Draw one clipped, single-row line of pane text. */
function PaneLine({
  text,
  fg,
  bg,
  width,
  onSelect,
}: {
  readonly text: string;
  readonly fg: string;
  readonly bg: string;
  readonly width: number;
  readonly onSelect?: () => void;
}): ReactNode {
  return (
    <box style={{ width, height: 1, backgroundColor: bg, overflow: "hidden" }} onMouseUp={onSelect}>
      <text content={printable(text).slice(0, width)} wrapMode="none" style={{ fg, bg }} />
    </box>
  );
}

/** Explain an empty list without implying more certainty than a name search has. */
function emptyMessage(state: RippleState): string {
  const { result, scope } = state;
  if (result.status === "searching") return "Searching the repository…";
  if (result.status === "unavailable") return result.reason;
  if (result.symbolCount === 0) return "No definitions in this review can be searched by name.";
  if (scope === "hunk") return "Nothing outside this diff uses a definition this hunk touches.";
  return "No leftover uses of a removed, moved, or reshaped definition. Tab shows edited ones by hunk.";
}

/** List leftover uses beside a peek at the focused one. */
function RipplePane({
  controller,
  props,
}: {
  readonly controller: RippleController;
  readonly props: ExtensionPaneProps;
}): ReactNode {
  const { width, height, theme, actions, selectedFileId, selectedHunkIndex } = props;
  const state = useSyncExternalStore(controller.subscribe, () => controller.state);
  const { result, scope } = state;
  const rows = useMemo(
    () =>
      result.status === "ready"
        ? buildRippleRows(
            ripplesInScope(result.ripples, scope, {
              fileId: selectedFileId,
              hunkIndex: selectedHunkIndex,
            }),
          )
        : [],
    [result, scope, selectedFileId, selectedHunkIndex],
  );
  const referenceCount = rows.filter((row) => row.kind === "reference").length;
  const focus = Math.min(state.focus, Math.max(0, referenceCount - 1));
  const focusedRowIndex = rows.findIndex(
    (row) => row.kind === "reference" && row.focusIndex === focus,
  );
  const [scrollTop, setScrollTop] = useState(0);
  const listHeight = Math.max(1, height - 1);

  // The keyboard mode runs outside React, so it reads the mounted pane's rows and actions here.
  useEffect(() => {
    controller.rows = rows;
    controller.paneActions = actions;
    if (controller.state.focus !== focus) controller.update({ focus });
    return () => {
      controller.rows = [];
      controller.paneActions = null;
    };
  }, [controller, rows, actions, focus]);

  // Keep the heading above the first use visible when moving back to the top.
  const top = focus === 0 ? 0 : focusedRowIndex;
  const offset = Math.max(
    0,
    Math.min(rows.length - listHeight, scrollTop, top),
    focusedRowIndex - listHeight + 1,
  );
  useEffect(() => setScrollTop(offset), [offset]);

  const focused = rows[focusedRowIndex];
  const showsPeek = width >= 100 && focused?.kind === "reference" && result.status === "ready";
  // One spare column keeps clipped list text apart from the peek.
  const listWidth = showsPeek ? Math.floor(width / 2) : width;
  const textWidth = showsPeek ? listWidth - 1 : listWidth;
  const incomplete =
    result.status === "ready" && result.incomplete ? ` · incomplete: ${result.incomplete}` : "";

  return (
    <box style={{ width, height, flexDirection: "column", backgroundColor: theme.panel }}>
      <PaneLine
        width={width}
        fg={theme.accent}
        bg={theme.panel}
        text={` Ripple · ${scope === "review" ? "leftover uses in the whole review" : "uses of what this hunk touches"}${incomplete}  (tab switches)`}
        onSelect={() => controller.update({ scope: scope === "review" ? "hunk" : "review" })}
      />
      <box style={{ width, height: listHeight, flexDirection: "row" }}>
        <box style={{ width: listWidth, height: listHeight, flexDirection: "column" }}>
          {rows.length === 0 ? (
            <text
              content={` ${printable(emptyMessage(state))}`}
              style={{ width: listWidth, fg: theme.muted, bg: theme.panel }}
            />
          ) : null}
          {rows.slice(offset, offset + listHeight).map((row) => {
            const { symbol } = row.ripple;
            if (row.kind === "symbol") {
              const alarming = symbol.kind === "removed" && !row.ripple.alsoDefinedIn;
              return (
                <PaneLine
                  key={`${symbol.path}:${symbol.kind}:${symbol.name}`}
                  width={textWidth}
                  fg={alarming ? theme.badgeRemoved : theme.text}
                  bg={theme.panel}
                  text={` ${symbolLabel(row.ripple)}`}
                  onSelect={() => actions.revealLine(symbol.fileId, symbol.side, symbol.line)}
                />
              );
            }
            const { reference, focusIndex } = row;
            const isFocused = focusIndex === focus;
            return (
              <PaneLine
                key={`reference:${focusIndex}`}
                width={textWidth}
                fg={isFocused ? theme.text : theme.muted}
                bg={isFocused ? theme.selectedHunk : theme.panel}
                text={`   ${reference.path}:${reference.line}  ${reference.text}`}
                onSelect={() => controller.update({ focus: focusIndex })}
              />
            );
          })}
        </box>
        {showsPeek ? (
          <ReferencePeek
            root={result.root}
            row={focused}
            width={width - listWidth}
            height={listHeight}
            theme={theme}
          />
        ) : null}
      </box>
    </box>
  );
}

/** Register the leftover-use search, its pane, and the keys that move through it. */
export default function registerRipple(hunk: HunkExtensionAPI) {
  const controller = new RippleController();

  hunk.registerPane({
    id: "uses",
    title: "Leftover uses",
    placement: "bottom",
    height: { preferred: 12, min: 5, fraction: 0.35 },
    // A draggable divider takes clicks on the two rows below it: this pane's title and first heading.
    resizable: false,
    component: (props) => <RipplePane controller={controller} props={props} />,
  });

  hunk.registerKeyboardMode({
    id: "browse",
    title: "Ripple",
    onKey: (key, ctx) => {
      if (key.ctrl || key.meta || key.option) return "pass";
      switch (key.name) {
        case "down":
        case "j":
          controller.move(1);
          return "handled";
        case "up":
        case "k":
          controller.move(-1);
          return "handled";
        case "tab":
          controller.update({
            scope: controller.state.scope === "review" ? "hunk" : "review",
            focus: 0,
          });
          return "handled";
        case "return":
        case "enter": {
          const symbol = controller.focusedRow()?.ripple.symbol;
          if (symbol) controller.paneActions?.revealLine(symbol.fileId, symbol.side, symbol.line);
          return "handled";
        }
        case "y": {
          const reference = controller.focusedRow()?.reference;
          if (!reference || key.shift) return "pass";
          const address = `${reference.path}:${reference.line}`;
          const copied = controller.paneActions?.copyText(address) ?? false;
          ctx.notify(copied ? `Copied ${address}` : `Could not copy ${address}`);
          return "handled";
        }
        default:
          return "pass";
      }
    },
  });

  hunk.registerCommand({ id: "toggle", title: "Leftover uses", key: "U" }, (ctx) => {
    if (ctx.panes.isOpen("uses") && ctx.keyboardModes.isActive("browse")) {
      ctx.keyboardModes.exitMode();
      ctx.panes.close("uses");
      return;
    }
    ctx.panes.open("uses");
    ctx.keyboardModes.enterMode("browse");
  });

  hunk.on("changeset_loaded", ({ changeset }, ctx) =>
    controller.refresh(ctx.cwd, changeset, ctx.statusLine),
  );
  hunk.on("shutdown", () => controller.cancel());
}
