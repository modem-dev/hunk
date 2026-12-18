import { createHistoryLaneCheckpoint, planHistoryPage } from "../../core/history/lanePlanner";
import type { HistoryGraphRow, HistoryLaneCheckpoint } from "../../core/history/types";
import { sanitizeTerminalLine } from "../../lib/terminalText";
import type { HistoryRuntime } from "../history/types";
import { planLogViewportGeometry, type LogMessageRowsMeasure } from "./geometry";

export interface LogPresentation {
  graph: boolean;
  unicode: boolean;
  author: boolean;
  date: boolean;
  decorations: boolean;
}

/** Return whether traversal filters can omit commits between adjacent displayed rows. */
export function historyFiltersCanHideIntermediateCommits(input: HistoryRuntime["input"]) {
  return Boolean(
    input.all ||
    input.author !== undefined ||
    input.grep !== undefined ||
    input.since !== undefined ||
    input.until !== undefined ||
    Boolean(input.pathspecs?.length),
  );
}

export interface LogSnapshot {
  rows: readonly HistoryGraphRow[];
  selected: number;
  selectionAnchor: number | null;
  visualSelectionActive: boolean;
  top: number;
  /** The last submitted search query, repeated by next/previous match. */
  search: string;
  historyDone: boolean;
  loading: boolean;
  notice: string;
  presentation: LogPresentation;
  /** Revision ids whose full commit message is expanded inline. */
  expandedMessages: ReadonlySet<string>;
}

/** Retain interactive log state independently of renderer mount/unmount cycles. */
export class LogController {
  private source: HistoryRuntime["source"];
  private checkpoint: HistoryLaneCheckpoint = createHistoryLaneCheckpoint();
  private listeners = new Set<() => void>();
  private generation = 0;
  private abort = new AbortController();
  private loadingPromise: Promise<void> | null = null;
  private refreshPromise: Promise<void> | null = null;
  private navigationTarget: number | null = null;
  private navigationPromise: Promise<void> | null = null;
  private selectionGeneration = 0;
  private closed = false;
  private viewportBodyHeight = 1;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private startupNotices = new Set<string>();
  private measureMessage: LogMessageRowsMeasure = () => 0;
  private snapshot: LogSnapshot;

  constructor(private readonly runtime: HistoryRuntime) {
    this.source = runtime.source;
    const startupNotices = runtime.notices.map(sanitizeTerminalLine).filter(Boolean);
    this.startupNotices = new Set(startupNotices);
    this.snapshot = {
      rows: [],
      selected: 0,
      selectionAnchor: null,
      visualSelectionActive: false,
      top: 0,
      search: "",
      historyDone: false,
      loading: false,
      notice: startupNotices.join(" • "),
      presentation: {
        graph: false,
        unicode: !runtime.input.ascii && process.env.TERM !== "dumb",
        author: true,
        date: true,
        decorations: true,
      },
      expandedMessages: new Set(),
    };
  }

  /** Return the immutable render snapshot. */
  getSnapshot = () => this.snapshot;

  /** Subscribe one mounted surface to controller changes. */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private publish(patch: Partial<LogSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** Load one bounded page, preserving symbolic graph state across page boundaries. */
  async loadMore() {
    if (this.loadingPromise) return this.loadingPromise;
    if (this.closed || this.snapshot.historyDone) return;
    const generation = this.generation;
    this.publish({ loading: true });
    const loading = (async () => {
      try {
        const page = await this.source.read({ limit: 256, signal: this.abort.signal });
        if (generation !== this.generation || this.closed) return;
        if (!page.done && page.commits.length === 0)
          throw new Error("VCS history returned an empty page before EOF.");
        const planned = planHistoryPage(page.commits, this.checkpoint);
        this.checkpoint = planned.checkpoint;
        const rows = [...this.snapshot.rows, ...planned.rows];
        this.publish({
          rows,
          historyDone: page.done,
          notice: rows.length === 0 && page.done ? "No commits found." : this.snapshot.notice,
        });
      } catch (error) {
        if (!this.abort.signal.aborted && generation === this.generation) {
          this.publish({
            historyDone: true,
            notice: sanitizeTerminalLine(error instanceof Error ? error.message : String(error)),
          });
        }
      } finally {
        if (generation === this.generation && !this.closed) this.publish({ loading: false });
      }
    })();
    this.loadingPromise = loading;
    try {
      await loading;
    } finally {
      if (this.loadingPromise === loading) this.loadingPromise = null;
    }
  }

  /** Plan the viewport for the current rows, presentation, and expanded messages. */
  private planViewport({
    selected,
    requestedTop,
    bodyHeight,
  }: {
    selected: number;
    requestedTop: number;
    bodyHeight: number;
  }) {
    const expanded = this.snapshot.expandedMessages;
    return planLogViewportGeometry({
      rows: this.snapshot.rows,
      selected,
      requestedTop,
      bodyHeight,
      groupByDay: !this.snapshot.presentation.graph,
      messageRows:
        expanded.size === 0
          ? undefined
          : (row) => (expanded.has(row.commit.revisionId) ? this.measureMessage(row) : 0),
    });
  }

  /** Return the visible entries the mounted surface renders for its current body height. */
  viewportGeometry(bodyHeight: number) {
    return this.planViewport({
      selected: this.snapshot.selected,
      requestedTop: this.snapshot.top,
      bodyHeight,
    });
  }

  /**
   * Install the surface's measure for expanded message rows.
   *
   * Wrapping depends on terminal width, which only the mounted surface knows; the controller
   * applies the measure to expanded commits so navigation and rendering share one geometry.
   */
  setMessageMeasure(measure: LogMessageRowsMeasure) {
    this.measureMessage = measure;
  }

  /** Expand or collapse the focused commit's full message inline, keeping it in view. */
  toggleMessage(viewportBodyHeight = this.viewportBodyHeight) {
    const revisionId = this.snapshot.rows[this.snapshot.selected]?.commit.revisionId;
    if (!revisionId) return;
    const expandedMessages = new Set(this.snapshot.expandedMessages);
    if (!expandedMessages.delete(revisionId)) expandedMessages.add(revisionId);
    this.publish({ expandedMessages });
    this.clampViewport(viewportBodyHeight);
  }

  /** Keep the selected commit visible across grouped and graph viewport projections. */
  clampViewport(bodyHeight: number) {
    const safeHeight = Math.max(1, bodyHeight);
    this.viewportBodyHeight = safeHeight;
    const selected = Math.max(
      0,
      Math.min(Math.max(0, this.snapshot.rows.length - 1), this.snapshot.selected),
    );
    const geometry = this.planViewport({
      selected,
      requestedTop: this.snapshot.top,
      bodyHeight: safeHeight,
    });
    const selectionAnchor =
      this.snapshot.selectionAnchor === null
        ? null
        : Math.max(
            0,
            Math.min(Math.max(0, this.snapshot.rows.length - 1), this.snapshot.selectionAnchor),
          );
    if (
      selected !== this.snapshot.selected ||
      selectionAnchor !== this.snapshot.selectionAnchor ||
      geometry.top !== this.snapshot.top
    )
      this.publish({ selected, selectionAnchor, top: geometry.top });
  }

  /** Select a target, optionally extending a contiguous range from the current focus. */
  select(index: number, viewportBodyHeight: number, { extend = false }: { extend?: boolean } = {}) {
    this.clearNotice();
    if (extend && historyFiltersCanHideIntermediateCommits(this.runtime.input)) {
      this.setNotice(
        "Multi-commit selection is unavailable when history traversal can hide or interleave commits.",
      );
      return Promise.resolve();
    }
    const target = Math.max(0, index);
    const anchor = extend ? (this.snapshot.selectionAnchor ?? this.snapshot.selected) : null;
    const requestGeneration = ++this.selectionGeneration;
    this.publish({
      selectionAnchor: anchor,
      ...(!extend ? { visualSelectionActive: false } : {}),
    });
    this.navigationTarget = target;
    const navigation = (async () => {
      while (target >= this.snapshot.rows.length && !this.snapshot.historyDone && !this.closed) {
        await this.loadMore();
      }
      if (this.closed || requestGeneration !== this.selectionGeneration) return;
      const selected = Math.max(0, Math.min(this.snapshot.rows.length - 1, target));
      this.publish({
        selected,
        selectionAnchor:
          anchor === selected && !this.snapshot.visualSelectionActive ? null : anchor,
      });
      this.clampViewport(viewportBodyHeight);
      if (this.navigationTarget === target) this.navigationTarget = null;
      const visibleCount = this.planViewport({
        selected: this.snapshot.selected,
        requestedTop: this.snapshot.top,
        bodyHeight: viewportBodyHeight,
      }).entries.length;
      if (target + visibleCount >= this.snapshot.rows.length && !this.snapshot.historyDone)
        void this.loadMore();
    })();
    this.navigationPromise = navigation;
    void navigation.finally(() => {
      if (this.navigationPromise === navigation) this.navigationPromise = null;
    });
    return navigation;
  }

  /** Start a persistent contiguous selection at the focused commit. */
  beginVisualSelection() {
    this.clearNotice();
    if (historyFiltersCanHideIntermediateCommits(this.runtime.input)) {
      this.setNotice(
        "Multi-commit selection is unavailable when history traversal can hide or interleave commits.",
      );
      return;
    }
    const hasSelectedRow = Boolean(this.snapshot.rows[this.snapshot.selected]);
    if (!hasSelectedRow && !this.refreshPromise) return;
    this.selectionGeneration += 1;
    this.navigationTarget = null;
    this.publish({
      selectionAnchor: hasSelectedRow ? this.snapshot.selected : null,
      visualSelectionActive: true,
    });
  }

  /** Collapse any range to the focused commit and leave visual selection mode. */
  clearSelection() {
    if (this.snapshot.selectionAnchor === null && !this.snapshot.visualSelectionActive)
      return false;
    this.selectionGeneration += 1;
    this.navigationTarget = null;
    this.publish({ selectionAnchor: null, visualSelectionActive: false });
    return true;
  }

  /** Wait until the most recently requested selection has settled. */
  async settleNavigation() {
    while (this.navigationPromise) await this.navigationPromise;
  }

  move(delta: number, viewportBodyHeight: number, options: { extend?: boolean } = {}) {
    return this.select(
      (this.navigationTarget ?? this.snapshot.selected) + delta,
      viewportBodyHeight,
      options,
    );
  }

  page(delta: number, viewportBodyHeight: number, fraction = 1) {
    const visibleCount = this.planViewport({
      selected: this.snapshot.selected,
      requestedTop: this.snapshot.top,
      bodyHeight: viewportBodyHeight,
    }).entries.length;
    return this.move(delta * Math.max(1, Math.floor(visibleCount * fraction)), viewportBodyHeight);
  }

  /** Move the history focus by half of the visible commit rows. */
  halfPage(delta: number, viewportBodyHeight: number) {
    return this.page(delta, viewportBodyHeight, 0.5);
  }

  first(viewportBodyHeight: number) {
    return this.select(0, viewportBodyHeight);
  }

  async last(viewportBodyHeight: number) {
    while (!this.snapshot.historyDone && !this.closed) await this.loadMore();
    await this.select(this.snapshot.rows.length - 1, viewportBodyHeight);
  }

  /** Replace the repeatable query without filtering topology; the host prompt owns editing. */
  setSearch(search: string) {
    this.clearNotice();
    this.publish({ search });
  }

  /** Select the next match of one submitted query, in `direction`. */
  async search(query: string, direction: 1 | -1 = 1, viewportHeight = this.viewportBodyHeight) {
    this.setSearch(query);
    await this.findMatch(direction, viewportHeight);
  }

  async findMatch(direction: 1 | -1, viewportHeight = this.viewportBodyHeight) {
    const needle = this.snapshot.search.toLocaleLowerCase();
    if (!needle) return;
    while (!this.snapshot.historyDone && !this.closed) await this.loadMore();
    const rows = this.snapshot.rows;
    for (let step = 1; step <= rows.length; step += 1) {
      const index = (this.snapshot.selected + direction * step + rows.length) % rows.length;
      const commit = rows[index]!.commit;
      const haystack = [
        commit.revisionId,
        commit.displayId,
        commit.subject,
        commit.body ?? "",
        commit.authorName,
        commit.authorEmail ?? "",
        ...commit.decorations.map((entry) => entry.label),
      ]
        .join(" ")
        .toLocaleLowerCase();
      if (haystack.includes(needle)) {
        this.publish({
          selected: index,
          selectionAnchor: null,
          visualSelectionActive: false,
          notice: "",
        });
        this.clampViewport(viewportHeight);
        return;
      }
    }
    this.setNotice(`No match for ${this.snapshot.search}`);
  }

  private clearNotice() {
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = null;
    if (this.snapshot.notice) this.publish({ notice: "" });
  }

  /** Add startup diagnostics without replacing notices gathered before the UI mounted. */
  addStartupNotices(notices: readonly string[]) {
    const additions = notices
      .map(sanitizeTerminalLine)
      .filter((notice) => notice && !this.startupNotices.has(notice));
    if (additions.length === 0) return;
    for (const notice of additions) this.startupNotices.add(notice);
    const existing = this.snapshot.notice ? [this.snapshot.notice] : [];
    this.publish({ notice: [...existing, ...additions].join(" • ") });
  }

  setNotice(notice: string) {
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    const safe = sanitizeTerminalLine(notice);
    this.publish({ notice: safe });
    if (safe) {
      this.noticeTimer = setTimeout(() => {
        this.noticeTimer = null;
        if (!this.closed && this.snapshot.notice === safe) this.publish({ notice: "" });
      }, 2500);
      this.noticeTimer.unref?.();
    }
  }

  togglePresentation(key: keyof LogPresentation) {
    this.publish({
      presentation: { ...this.snapshot.presentation, [key]: !this.snapshot.presentation[key] },
    });
    if (key === "graph") this.clampViewport(this.viewportBodyHeight);
  }

  /** Refresh the provider cursor while reconciling selection by immutable revision id. */
  async refresh() {
    if (this.refreshPromise) return this.refreshPromise;
    const refreshing = this.performRefresh();
    this.refreshPromise = refreshing;
    try {
      await refreshing;
    } finally {
      if (this.refreshPromise === refreshing) this.refreshPromise = null;
    }
  }

  private async performRefresh() {
    if (this.closed) return;
    const selectedId = this.snapshot.rows[this.snapshot.selected]?.commit.revisionId;
    const anchorId =
      this.snapshot.selectionAnchor === null
        ? undefined
        : this.snapshot.rows[this.snapshot.selectionAnchor]?.commit.revisionId;
    const visualSelectionActive = this.snapshot.visualSelectionActive;
    const viewportOffset = this.snapshot.selected - this.snapshot.top;
    this.generation += 1;
    this.selectionGeneration += 1;
    const refreshSelectionGeneration = this.selectionGeneration;
    this.navigationTarget = null;
    const generation = this.generation;
    this.abort.abort();
    await this.loadingPromise;
    this.loadingPromise = null;
    this.abort = new AbortController();
    let replacement: HistoryRuntime["source"];
    try {
      replacement = await this.runtime.reopenSource(this.abort.signal);
    } catch (error) {
      if (!this.closed && generation === this.generation) {
        this.setNotice(error instanceof Error ? error.message : String(error));
      }
      return;
    }
    if (this.closed || generation !== this.generation) {
      await replacement.close();
      return;
    }
    this.source = replacement;
    this.checkpoint = createHistoryLaneCheckpoint();
    this.publish({
      rows: [],
      selected: 0,
      selectionAnchor: null,
      top: 0,
      historyDone: false,
      loading: false,
      notice: "",
    });
    await this.loadMore();
    if (this.closed || generation !== this.generation) return;
    const endpointIds = [selectedId, anchorId].filter((id): id is string => Boolean(id));
    while (
      !this.snapshot.historyDone &&
      !this.closed &&
      generation === this.generation &&
      endpointIds.some((id) => !this.snapshot.rows.some((row) => row.commit.revisionId === id))
    ) {
      await this.loadMore();
    }
    if (this.closed || generation !== this.generation) return;
    const selectedIndex = selectedId
      ? this.snapshot.rows.findIndex((row) => row.commit.revisionId === selectedId)
      : -1;
    const anchorIndex = anchorId
      ? this.snapshot.rows.findIndex((row) => row.commit.revisionId === anchorId)
      : -1;
    const restoredSelected = selectedIndex >= 0 ? selectedIndex : Math.max(0, anchorIndex);
    const restoredAnchor = selectedIndex >= 0 && anchorIndex >= 0 ? anchorIndex : null;
    const requestedTop = Math.max(0, restoredSelected - viewportOffset);
    const geometry = this.planViewport({
      selected: restoredSelected,
      requestedTop,
      bodyHeight: this.viewportBodyHeight,
    });
    const restoreRange = refreshSelectionGeneration === this.selectionGeneration;
    const hasRestoredSelection = Boolean(this.snapshot.rows[restoredSelected]);
    const restoredVisualSelectionActive =
      hasRestoredSelection &&
      (restoreRange ? visualSelectionActive : this.snapshot.visualSelectionActive);
    this.publish({
      selected: restoredSelected,
      selectionAnchor: restoreRange
        ? restoredAnchor !== restoredSelected || visualSelectionActive
          ? restoredAnchor
          : null
        : restoredVisualSelectionActive
          ? restoredSelected
          : null,
      visualSelectionActive: restoredVisualSelectionActive,
      top: geometry.top,
    });
    this.setNotice("History refreshed.");
  }

  /** Return the focused row and normalized inclusive selection endpoints. */
  getSelection() {
    const focus = this.snapshot.rows[this.snapshot.selected];
    if (!focus) return undefined;
    const anchor = this.snapshot.selectionAnchor ?? this.snapshot.selected;
    const newestIndex = Math.min(anchor, this.snapshot.selected);
    const oldestIndex = Math.max(anchor, this.snapshot.selected);
    return {
      focus,
      newest: this.snapshot.rows[newestIndex]!,
      oldest: this.snapshot.rows[oldestIndex]!,
      newestIndex,
      oldestIndex,
      count: oldestIndex - newestIndex + 1,
    };
  }

  /** Return at most `limit` selected rows in newest-first display order. */
  getSelectedRows(limit = Number.POSITIVE_INFINITY) {
    const selection = this.getSelection();
    if (!selection) return [];
    const boundedLimit = Math.max(0, Math.floor(limit));
    return this.snapshot.rows.slice(
      selection.newestIndex,
      Math.min(selection.oldestIndex + 1, selection.newestIndex + boundedLimit),
    );
  }

  /** Return the currently focused immutable provider history row. */
  getSelectedRow() {
    return this.getSelection()?.focus;
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.generation += 1;
    this.selectionGeneration += 1;
    this.navigationTarget = null;
    this.abort.abort();
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = null;
    await this.runtime.close();
  }
}
