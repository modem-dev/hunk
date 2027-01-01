import { useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import type { ExtensionPaneProps, HunkExtensionAPI } from "hunkdiff/extension";
import { formatAge, terminalSafe } from "./blame";
import { LineHistoryController, type LineHistoryView } from "./controller";

const PANE_ID = "history";
const OLDER_COMMAND = "line-history.older";
const NEWER_COMMAND = "line-history.newer";

/** Says which old line the pane is describing and how the review changes it. */
function describeRelation(view: Extract<LineHistoryView, { kind: "line" }>) {
  const line = `old line ${view.oldLine}`;
  switch (view.relation) {
    case "removed":
      return `Removes ${line}`;
    case "replaced":
      return `Rewrites ${line}`;
    case "near":
      return `New line, beside removed ${line}`;
    case "unchanged":
      return `Unchanged ${line}`;
  }
}

/** Renders the commit behind the current line inside the host's exact rectangle. */
export function LineHistoryPane({
  controller,
  props,
}: {
  controller: LineHistoryController;
  props: ExtensionPaneProps;
}): ReactNode {
  const { files, selectedFileId, selectedHunkIndex, currentLine, review } = props;
  const { theme, keybindings, width, height } = props;
  const side = currentLine?.side;
  const line = currentLine?.line;
  const file = useMemo(
    () => files.find((candidate) => candidate.id === selectedFileId) ?? null,
    [files, selectedFileId],
  );
  const view = useSyncExternalStore(controller.subscribe, controller.getView);

  useEffect(() => {
    if (file && side && line) controller.show({ file, side, line }, review);
    // Hunk reports the current line to panes only in split layout, so unified follows the hunk.
    else if (file && selectedHunkIndex !== null) {
      controller.show({ file, hunkIndex: selectedHunkIndex }, review);
    } else controller.show(null, review);
  }, [controller, file, side, line, selectedHunkIndex, review]);

  const now = Date.now() / 1000;
  const columns = Math.max(1, width - 2);
  const muted = { fg: theme.muted, bg: theme.panel };
  const rows: ReactNode[] = [];

  /** Adds one clipped row while the pane still has room. */
  const addRow = (key: string, content: ReactNode) => {
    if (rows.length >= height) return;
    rows.push(
      <box key={key} style={{ width: "100%", height: 1, flexDirection: "row" }}>
        {content}
      </box>,
    );
  };
  const addText = (key: string, text: string, style: { fg: string; bg: string }) =>
    addRow(
      key,
      <text content={` ${terminalSafe(text)}`} wrapMode="none" truncate={true} style={style} />,
    );

  if (view.kind === "loading") {
    addText("loading", `Reading the history of ${view.path}…`, muted);
  } else if (view.kind === "message") {
    addText("message", view.text, { fg: theme.text, bg: theme.panel });
    if (view.summary) addText("summary", view.summary, muted);
  } else if (view.kind === "hunk") {
    addText("summary", view.summary, { fg: theme.text, bg: theme.panel });
    const olderKey = keybindings.getKeys(OLDER_COMMAND)[0];
    const hint = olderKey ? `Press ${olderKey} on a line to see its own history.` : "";
    const room = Math.max(0, height - 1 - (hint ? 1 : 0));
    for (const { sample, lines } of view.commits.slice(0, room)) {
      addText(
        sample.commit,
        `${sample.commit.slice(0, 8)}  ${sample.author}, ${formatAge(sample.authorTime, now)}, ${lines} line${lines === 1 ? "" : "s"}  ${sample.subject}`,
        { fg: theme.accent, bg: theme.panel },
      );
    }
    if (hint) addText("hint", hint, muted);
  } else {
    const { version, message } = view;
    const position = view.depth === 0 ? "" : ` · ${view.depth} back`;
    const olderKey = keybindings.getKeys(OLDER_COMMAND)[0];
    const newerKey = keybindings.getKeys(NEWER_COMMAND)[0];
    const olderLabel = view.stepping
      ? "loading…"
      : view.hasOlder
        ? `older${olderKey ? ` ${olderKey}` : ""}`
        : message?.truncatedHistory
          ? "history cut off"
          : "first version";

    addRow(
      "relation",
      <>
        <text
          content={` ${terminalSafe(`${describeRelation(view)} in ${view.baseLabel}${position}`)}`}
          wrapMode="none"
          style={{ ...muted, flexGrow: 1, flexShrink: 1 }}
        />
        {view.depth > 0 ? (
          <text
            content={`newer${newerKey ? ` ${newerKey}` : ""}  `}
            style={{ fg: theme.accent, bg: theme.panel, flexShrink: 0 }}
            onMouseUp={() => controller.newer()}
          />
        ) : null}
        <text
          content={`${olderLabel} `}
          style={{
            fg: view.hasOlder && !view.stepping ? theme.accent : theme.muted,
            bg: theme.panel,
            flexShrink: 0,
          }}
          onMouseUp={() => void controller.older()}
        />
      </>,
    );

    if (!version.committed) {
      addText("uncommitted", "Staged but not committed yet.", { fg: theme.text, bg: theme.panel });
    } else {
      const age = formatAge(version.authorTime, now);
      const byline = `${version.commit.slice(0, 8)}  ${terminalSafe(version.author)}, ${age}  `;
      addRow(
        "commit",
        <>
          <text
            content={` ${byline}`}
            style={{ fg: theme.accent, bg: theme.panel, flexShrink: 0 }}
          />
          <text
            content={terminalSafe(version.subject)}
            wrapMode="none"
            truncate={true}
            style={{ fg: theme.text, bg: theme.panel, flexShrink: 1 }}
          />
        </>,
      );
      if (message?.truncatedHistory) {
        addText(
          "shallow",
          "This clone is shallow: the line is at least this old, and may have another author.",
          { fg: theme.badgeRemoved, bg: theme.panel },
        );
      }
    }
    if (view.depth > 0) addText("source", `│ ${version.text}`, muted);

    // The hunk summary stays pinned to the last row, so the message takes what is left.
    const bodyRows = Math.max(0, height - rows.length - (view.summary ? 1 : 0));
    const body = terminalSafe(message?.body ?? "")
      .split("\n")
      .filter((text) => text.trim() !== "");
    const shown = body.slice(0, bodyRows);
    const hidden = body.length - shown.length;
    for (const [index, text] of shown.entries()) {
      const last = hidden > 0 && index === shown.length - 1;
      addText(`body-${index}`, last ? `${text} … ${hidden} more` : text, {
        fg: theme.text,
        bg: theme.panel,
      });
    }
    if (view.summary) addText("summary", view.summary, muted);
  }

  return (
    <box
      style={{
        width: "100%",
        height: "100%",
        flexDirection: "column",
        backgroundColor: theme.panel,
        paddingRight: width > columns ? 1 : 0,
      }}
    >
      {rows}
    </box>
  );
}

/** Registers the line history pane and the commands that open it and step through versions. */
export default function registerLineHistory(hunk: HunkExtensionAPI) {
  const controller = new LineHistoryController();

  hunk.registerPane({
    id: PANE_ID,
    title: "Line history",
    placement: "bottom",
    height: { preferred: 8, min: 3, max: 20 },
    currentLine: true,
    component: (props) => <LineHistoryPane controller={controller} props={props} />,
  });

  hunk.registerCommand({ id: "toggle", title: "Toggle line history", key: "B" }, (ctx) =>
    ctx.panes.toggle(PANE_ID),
  );
  hunk.registerCommand({ id: "older", title: "Show the line's older version", key: "<" }, (ctx) => {
    const { file, currentLine } = ctx.selection;
    if (!file || !currentLine) {
      ctx.notify("Move to a line first", "warning");
      return;
    }
    if (!ctx.panes.isOpen(PANE_ID)) ctx.panes.open(PANE_ID);
    return controller.showOrStepBack({ file, ...currentLine });
  });
  hunk.registerCommand({ id: "newer", title: "Show the line's newer version", key: ">" }, () =>
    controller.newer(),
  );

  hunk.on("changeset_loaded", ({ changeset }, ctx) =>
    controller.load({ sourceLabel: changeset.sourceLabel, title: changeset.title }, ctx.cwd),
  );
  hunk.on("shutdown", () => controller.stop());
}
