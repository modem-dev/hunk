import { useSyncExternalStore, type ReactNode } from "react";
import type {
  ExtensionCommandContext,
  ExtensionDiffFile,
  ExtensionPaneProps,
  ExtensionStatusLineControls,
  HunkExtensionAPI,
} from "hunkdiff/extension";
import { analyzeFile, type EvidenceItem } from "./evidence";
import {
  findRepositoryRoot,
  loadReports,
  readSettings,
  reportsFingerprint,
  type LoadedReports,
} from "./reports";
import { describeSummary, EMPTY_SUMMARY, statusItem, stepItem, summarize } from "./summary";

interface LensState {
  readonly summary: typeof EMPTY_SUMMARY;
  readonly facts: string;
  readonly gaps: string;
  readonly problems: readonly string[];
  readonly current: EvidenceItem | null;
}

const INITIAL_STATE: LensState = {
  summary: EMPTY_SUMMARY,
  facts: "",
  gaps: "",
  problems: [],
  current: null,
};

const ITEM_LABELS = {
  untested: "untested",
  error: "error",
  warning: "warning",
  note: "note",
} as const;

/** Drop terminal control characters that a report's text or paths may carry. */
function printable(text: string) {
  return text.replace(/\p{Cc}/gu, "");
}

/** Mark untested and flagged added lines from reports that other tools already wrote. */
export default function registerCoverageLens(hunk: HunkExtensionAPI) {
  const settings = readSettings(hunk.config);
  const listeners = new Set<() => void>();
  let state = INITIAL_STATE;
  let enabled = true;
  let updateCount = 0;

  // Highlighters receive no working directory, so they wait for the first event that carries one.
  let announceRoot: (root: string) => void;
  const rootReady = new Promise<string>((resolve) => {
    announceRoot = resolve;
  });
  let loaded: { fingerprint: string; reports: Promise<LoadedReports> } | null = null;

  /** Return the reports as they are on disk now, parsing them again only after they change. */
  async function currentReports() {
    const root = await rootReady;
    const fingerprint = await reportsFingerprint(root, settings);
    if (loaded?.fingerprint !== fingerprint) {
      loaded = { fingerprint, reports: loadReports(root, settings) };
    }
    return loaded.reports;
  }

  /** Publish pane state and redraw any mounted pane. */
  function setState(next: LensState) {
    state = next;
    for (const listener of listeners) listener();
  }

  /** Match the reports against the review and show the totals. Returns whether any were found. */
  async function update(
    files: readonly ExtensionDiffFile[],
    statusLine: ExtensionStatusLineControls,
  ) {
    updateCount += 1;
    const thisUpdate = updateCount;
    const reports = await currentReports();
    const evidence = await Promise.all(
      files.map(async (file) => ({ path: file.path, evidence: await analyzeFile(reports, file) })),
    );
    if (thisUpdate !== updateCount) return state;

    const summary = summarize(evidence);
    const text = describeSummary(summary, reports.lcov.length > 0, reports.sarif.length > 0);
    setState({ summary, ...text, problems: reports.problems, current: null });
    statusLine.clear("current");
    if (enabled && (text.facts || text.gaps)) statusLine.set(statusItem(text.facts, text.gaps));
    else statusLine.clear("summary");
    return state;
  }

  hunk.registerLineHighlighter({
    id: "evidence",
    async highlight({ file }) {
      if (!enabled) return null;
      return (await analyzeFile(await currentReports(), file)).marks;
    },
  });

  /** List every stop, with the reasons any file is missing from the totals. */
  function EvidencePane({ theme, actions, width }: ExtensionPaneProps): ReactNode {
    const { summary, facts, gaps, problems, current } = useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => state,
    );
    const colors = {
      untested: theme.accent,
      error: theme.badgeRemoved,
      warning: theme.fileModified,
      note: theme.muted,
    };

    return (
      <scrollbox
        width="100%"
        height="100%"
        focused={false}
        scrollY={true}
        rootOptions={{ backgroundColor: theme.panel }}
        contentOptions={{ backgroundColor: theme.panel }}
      >
        <text
          content={` Evidence  ${facts || "No coverage or SARIF report found"}`}
          style={{ fg: theme.text, bg: theme.panel }}
        />
        {problems.map((problem) => (
          <text
            key={problem}
            content={` ! ${printable(problem)}`}
            style={{ fg: theme.badgeRemoved, bg: theme.panel }}
          />
        ))}
        {gaps
          ? [
              ...summary.withheld.map(({ path, reason }) => `${path}: ${reason}`),
              ...summary.unmeasured.map((path) => `${path} is missing from the coverage report`),
            ].map((line) => (
              <text
                key={line}
                content={` ! ${printable(line)}`}
                style={{ fg: theme.badgeRemoved, bg: theme.panel }}
              />
            ))
          : null}
        {summary.items.map((item, index) => {
          const lines = item.endLine > item.line ? `${item.line}-${item.endLine}` : item.line;
          return (
            <box
              key={index}
              style={{
                width,
                height: 1,
                flexDirection: "row",
                backgroundColor: item === current ? theme.selectedHunk : theme.panel,
              }}
              onMouseDown={() => {
                setState({ ...state, current: item });
                actions.revealLine(item.fileId, "new", item.line);
              }}
            >
              <text
                content={` ${ITEM_LABELS[item.kind].padEnd(9)}`}
                style={{ fg: colors[item.kind], flexShrink: 0 }}
              />
              <text
                content={`${printable(item.path)}:${lines}  `}
                style={{ fg: theme.text, flexShrink: 0 }}
              />
              <text content={printable(item.text)} style={{ fg: theme.muted, wrapMode: "none" }} />
            </box>
          );
        })}
      </scrollbox>
    );
  }

  hunk.registerPane({
    id: "evidence",
    title: "Coverage and findings",
    placement: "bottom",
    height: { preferred: 9, min: 3 },
    component: EvidencePane,
  });

  /** Move to the next or previous stop and say what is there. */
  function step(ctx: ExtensionCommandContext, direction: 1 | -1) {
    const item = stepItem(state.summary.items, ctx.selection, direction, state.current);
    if (!item) {
      ctx.notify(state.facts ? "Nothing to visit in the visible files" : "No report found");
      return;
    }

    setState({ ...state, current: item });
    ctx.navigation.revealLine(item.fileId, "new", item.line);
    // A status item is replaced at once, while toasts would queue behind rapid steps.
    ctx.statusLine.set({
      id: "current",
      spans: [
        { text: `${ITEM_LABELS[item.kind]} `, tone: item.kind === "error" ? "removed" : "accent" },
        { text: printable(item.text) },
      ],
    });
  }

  hunk.registerCommand({ id: "next", title: "Next untested or flagged line", key: "f8" }, (ctx) =>
    step(ctx, 1),
  );
  hunk.registerCommand(
    { id: "previous", title: "Previous untested or flagged line", key: "f7" },
    (ctx) => step(ctx, -1),
  );
  hunk.registerCommand(
    { id: "pane", title: "Toggle coverage and findings list", key: "f9" },
    (ctx) => ctx.panes.toggle("evidence"),
  );

  hunk.registerCommand({ id: "toggle", title: "Toggle coverage and finding marks" }, (ctx) => {
    enabled = !enabled;
    ctx.highlights.refresh("evidence");
    if (enabled && (state.facts || state.gaps)) {
      ctx.statusLine.set(statusItem(state.facts, state.gaps));
    } else {
      ctx.statusLine.clear("summary");
      ctx.statusLine.clear("current");
    }
    ctx.notify(enabled ? "Coverage and finding marks on" : "Coverage and finding marks off");
  });

  hunk.registerCommand(
    { id: "reload", title: "Reload coverage and SARIF reports" },
    async (ctx) => {
      ctx.highlights.refresh("evidence");
      const { facts, gaps, problems } = await update(ctx.selection.files, ctx.statusLine);
      if (problems[0]) ctx.notify(printable(problems[0]), "warning");
      else ctx.notify([facts, gaps].filter(Boolean).join(" · ") || "No report found");
    },
  );

  hunk.on("startup", ({ cwd }) => announceRoot(findRepositoryRoot(cwd)));

  hunk.on("changeset_loaded", async ({ changeset }, ctx) => {
    const { problems, summary } = await update(changeset.files, ctx.statusLine);
    const [withheld] = summary.withheld;
    if (problems[0]) ctx.notify(printable(problems[0]), "warning");
    else if (withheld) {
      ctx.notify(printable(`${withheld.path}: ${withheld.reason}`), "warning");
    }
  });

  hunk.on("selection_changed", ({ fileId }, ctx) => {
    if (state.current && state.current.fileId !== fileId) ctx.statusLine.clear("current");
  });
}
