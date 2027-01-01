import type {
  ExtensionDiffFile,
  ExtensionFileSide,
  ExtensionReviewDescriptor,
} from "hunkdiff/extension";
import type { ReviewSource } from "./base";
import {
  commitShares,
  describeHunk,
  summarizeLines,
  type BlameLine,
  type CommitShare,
} from "./blame";
import {
  LineHistoryError,
  loadBlame,
  loadCommitMessage,
  loadPreviousLine,
  resolveBlameBase,
  type BlameBase,
  type CommitMessage,
} from "./git";
import { locateOldLine, parsePatch, removedLines, type ParsedPatch } from "./patch";

const SETTLE_MS = 120;
/** Beyond this many hunks, one whole-file blame is cheaper than a long list of ranges. */
const MAX_BLAME_RANGES = 200;

export interface LineTarget {
  file: ExtensionDiffFile;
  side: ExtensionFileSide;
  line: number;
}

/** A whole hunk, for layouts where Hunk does not tell panes which line is current. */
export interface HunkTarget {
  file: ExtensionDiffFile;
  hunkIndex: number;
}

export type HistoryTarget = LineTarget | HunkTarget;

/** What the pane currently shows. */
export type LineHistoryView =
  | { kind: "message"; text: string; summary?: string }
  | { kind: "loading"; path: string }
  | {
      kind: "hunk";
      summary: string;
      /** Commits behind the removed lines, largest share first. */
      commits: readonly CommitShare[];
    }
  | {
      kind: "line";
      /** How the reviewed line relates to the old line shown. */
      relation: "unchanged" | "removed" | "replaced" | "near";
      oldLine: number;
      baseLabel: string;
      version: BlameLine;
      message: CommitMessage | null;
      /** Zero for the version the review changes, then one per earlier version. */
      depth: number;
      stepping: boolean;
      /** Whether an earlier version may exist; false once the first one is reached. */
      hasOlder: boolean;
      summary?: string;
    };

interface FileHistory {
  base: BlameBase;
  blame: ReadonlyMap<number, BlameLine>;
}

interface FileEntry {
  patch: ParsedPatch;
  cancel: AbortController;
  hunks?: Promise<FileHistory>;
  whole?: Promise<FileHistory>;
  loaded: { hunks?: FileHistory; whole?: FileHistory };
  failure?: string;
}

interface Selection {
  target: LineTarget;
  history: FileHistory;
  base: Omit<
    Extract<LineHistoryView, { kind: "line" }>,
    "version" | "message" | "depth" | "stepping" | "hasOlder"
  >;
  /** The reviewed version followed by each earlier one visited. */
  versions: BlameLine[];
  depth: number;
  reachedStart: boolean;
  stepping: boolean;
}

const IDLE: LineHistoryView = {
  kind: "message",
  text: "Move to a line to see who last changed it.",
};

/** Reports whether two cursor positions ask for the same history. */
function sameTarget(left: HistoryTarget | null, right: HistoryTarget | null) {
  if (!left || !right) return left === right;
  if (left.file.id !== right.file.id || left.file.patch !== right.file.patch) return false;
  if ("line" in left) {
    return "line" in right && left.side === right.side && left.line === right.line;
  }
  return !("line" in right) && left.hunkIndex === right.hunkIndex;
}

/** Turns a failure into pane text without exposing Git's own output. */
function failureText(error: unknown) {
  return error instanceof LineHistoryError ? error.message : "Line history failed unexpectedly.";
}

/**
 * Follows the review cursor and answers it from one cached blame per file.
 *
 * The pane reports cursor moves, or only the selected hunk in unified layout; this class owns loading, cancellation, and stepping through a
 * line's earlier versions. A file loads once the cursor settles on it, and is reused until the
 * review reloads. Moving to another file cancels a load that is still running.
 */
export class LineHistoryController {
  private view: LineHistoryView = IDLE;
  private readonly listeners = new Set<() => void>();
  private readonly files = new Map<string, FileEntry>();
  private readonly messages = new Map<string, CommitMessage>();
  private source: Omit<ReviewSource, "review"> = { sourceLabel: "", title: "" };
  private review: ExtensionReviewDescriptor | null = null;
  private target: HistoryTarget | null = null;
  private selection: Selection | null = null;
  private settle: ReturnType<typeof setTimeout> | undefined;
  private generation = new AbortController();

  constructor(
    private cwd = process.cwd(),
    private readonly now: () => number = () => Date.now() / 1000,
  ) {}

  readonly getView = () => this.view;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Adopts a loaded review and discards everything learned about the previous one. */
  load(source: Omit<ReviewSource, "review">, cwd: string) {
    this.stop();
    this.generation = new AbortController();
    this.source = source;
    this.cwd = cwd;

    const target = this.target;
    this.target = null;
    this.show(target, this.review);
  }

  /** Cancels running Git work and forgets cached history. */
  stop() {
    clearTimeout(this.settle);
    this.generation.abort();
    for (const entry of this.files.values()) entry.cancel.abort();
    this.files.clear();
    this.messages.clear();
    this.selection = null;
  }

  /** Shows the history behind the line now under the cursor. */
  show(target: HistoryTarget | null, review: ExtensionReviewDescriptor | null) {
    const previous = this.target;
    if (target && sameTarget(target, previous) && review === this.review) return;
    if (target && this.answersHunk(target, previous) && review === this.review) return;

    clearTimeout(this.settle);
    this.target = target;
    this.review = review;
    this.selection = null;
    if (previous && previous.file.id !== target?.file.id) this.cancelUnfinished(previous.file.id);
    if (!target) {
      this.publish(IDLE);
      return;
    }

    const entry = this.entryFor(target.file);
    if (target.file.changeType === "new" || target.file.isUntracked) {
      this.publish({
        kind: "message",
        text: "New file: this change adds it, so it has no history.",
      });
      return;
    }
    if (entry.failure) {
      this.publish({ kind: "message", text: entry.failure });
      return;
    }

    const scope = this.scopeFor(entry, target);
    const loaded = entry.loaded[scope];
    if (loaded) {
      this.select(target, entry, loaded);
      return;
    }
    this.publish({ kind: "loading", path: target.file.path });
    this.settle = setTimeout(() => void this.loadFile(target, entry, scope), SETTLE_MS);
  }

  /** Shows a line the user asked about, or steps further back when it is already shown. */
  async showOrStepBack(target: LineTarget) {
    if (this.selection && sameTarget(this.selection.target, target)) await this.older();
    else this.show(target, this.review);
  }

  /** Moves one version further back through the current line's history. */
  async older() {
    const selection = this.selection;
    if (!selection || selection.stepping) return;

    if (selection.depth < selection.versions.length - 1) {
      selection.depth += 1;
      this.publishSelection(selection);
      return;
    }
    if (selection.reachedStart) return;

    selection.stepping = true;
    this.publishSelection(selection);
    try {
      const earlier = await loadPreviousLine(
        selection.history.base.root,
        selection.versions[selection.depth]!,
        this.generation.signal,
      );
      if (earlier) {
        selection.versions.push(earlier.line);
        selection.depth += 1;
      } else {
        selection.reachedStart = true;
      }
    } catch (error) {
      if (this.selection === selection) {
        this.publish({ kind: "message", text: failureText(error) });
        this.selection = null;
      }
      return;
    } finally {
      selection.stepping = false;
    }
    if (this.selection === selection) this.publishSelection(selection);
  }

  /** Moves one version back toward the one under review. */
  newer() {
    const selection = this.selection;
    if (!selection || selection.stepping || selection.depth === 0) return;
    selection.depth -= 1;
    this.publishSelection(selection);
  }

  /** Keeps a line the user asked about on screen while the same hunk stays selected. */
  private answersHunk(target: HistoryTarget, previous: HistoryTarget | null) {
    if ("line" in target || !previous || !("line" in previous)) return false;
    if (target.file.id !== previous.file.id || target.file.patch !== previous.file.patch) {
      return false;
    }
    const { patch } = this.entryFor(previous.file);
    return locateOldLine(patch, previous.side, previous.line).hunkIndex === target.hunkIndex;
  }

  private publish(view: LineHistoryView) {
    this.view = view;
    for (const listener of this.listeners) listener();
  }

  private entryFor(file: ExtensionDiffFile) {
    let entry = this.files.get(file.id);
    if (!entry) {
      entry = { patch: parsePatch(file.patch), cancel: new AbortController(), loaded: {} };
      this.files.set(file.id, entry);
    }
    return entry;
  }

  /** Drops a file whose first load has not finished, so returning to it starts again. */
  private cancelUnfinished(fileId: string) {
    const entry = this.files.get(fileId);
    if (!entry || entry.failure) return;
    const pending = (entry.hunks && !entry.loaded.hunks) || (entry.whole && !entry.loaded.whole);
    if (!pending) return;
    entry.cancel.abort();
    this.files.delete(fileId);
  }

  /** Blames only the hunks until the cursor enters expanded context outside them. */
  private scopeFor(entry: FileEntry, target: HistoryTarget): "hunks" | "whole" {
    if (entry.loaded.whole || entry.patch.hunks.length > MAX_BLAME_RANGES) return "whole";
    if (!("line" in target)) return "hunks";
    const location = locateOldLine(entry.patch, target.side, target.line);
    return location.hunkIndex === null ? "whole" : "hunks";
  }

  private async loadFile(target: HistoryTarget, entry: FileEntry, scope: "hunks" | "whole") {
    try {
      const history = await (entry[scope] ??= this.readFile(target.file, entry, scope));
      entry.loaded[scope] = history;
    } catch (error) {
      if (entry.cancel.signal.aborted) return;
      entry.failure = failureText(error);
    }

    const current = this.target;
    if (!current || this.files.get(current.file.id) !== entry) return;
    if (entry.failure) {
      this.publish({ kind: "message", text: entry.failure });
      return;
    }
    // The cursor may have moved within this file while Git was running.
    const loaded = entry.loaded[this.scopeFor(entry, current)];
    if (loaded && this.selection?.target !== current) this.select(current, entry, loaded);
  }

  private async readFile(file: ExtensionDiffFile, entry: FileEntry, scope: "hunks" | "whole") {
    const signal = entry.cancel.signal;
    const base =
      (entry.loaded.hunks ?? entry.loaded.whole)?.base ??
      (await resolveBlameBase(
        { ...this.source, review: this.review },
        { path: file.previousPath ?? file.path, oldBlob: entry.patch.oldBlob },
        this.cwd,
        signal,
      ));
    const ranges =
      scope === "whole"
        ? []
        : entry.patch.hunks
            .filter((hunk) => hunk.oldEnd >= hunk.oldStart)
            .map((hunk) => [hunk.oldStart, hunk.oldEnd] as const);
    // A patch without context can have hunks that touch no old line at all.
    const blame =
      scope === "hunks" && ranges.length === 0
        ? new Map<number, BlameLine>()
        : await loadBlame(base, ranges, signal);
    return { base, blame };
  }

  private select(target: HistoryTarget, entry: FileEntry, history: FileHistory) {
    if (!("line" in target)) {
      const removed = entry.patch.hunks[target.hunkIndex];
      const oldLines = removed ? removedLines(removed) : [];
      this.publish({
        kind: "hunk",
        summary: describeHunk(
          summarizeLines(history.blame, oldLines, history.base.shallow),
          this.now(),
        ),
        commits: commitShares(history.blame, oldLines),
      });
      return;
    }

    const location = locateOldLine(entry.patch, target.side, target.line);
    const hunk = location.hunkIndex === null ? undefined : entry.patch.hunks[location.hunkIndex];
    const summary = hunk
      ? describeHunk(
          summarizeLines(history.blame, removedLines(hunk), history.base.shallow),
          this.now(),
        )
      : undefined;

    if (location.kind === "added") {
      this.publish({ kind: "message", text: "New line: this change adds it.", summary });
      return;
    }
    const version = history.blame.get(location.line);
    if (!version) {
      this.publish({ kind: "message", text: "Git has no history for this line.", summary });
      return;
    }

    const selection: Selection = {
      target,
      history,
      base: {
        kind: "line",
        relation: location.relation,
        oldLine: location.line,
        baseLabel: history.base.label,
        summary,
      },
      versions: [version],
      depth: 0,
      reachedStart: false,
      stepping: false,
    };
    this.selection = selection;
    this.publishSelection(selection);
  }

  private publishSelection(selection: Selection) {
    const version = selection.versions[selection.depth]!;
    const message = this.messages.get(version.commit) ?? null;
    this.publish({
      ...selection.base,
      version,
      message,
      depth: selection.depth,
      stepping: selection.stepping,
      hasOlder:
        version.committed &&
        version.previous !== undefined &&
        !(selection.reachedStart && selection.depth === selection.versions.length - 1),
    });
    if (!message && version.committed) void this.loadMessage(selection, version);
  }

  private async loadMessage(selection: Selection, version: BlameLine) {
    const signal = this.generation.signal;
    try {
      const message = await loadCommitMessage(selection.history.base.root, version, signal);
      if (signal.aborted) return;
      this.messages.set(version.commit, message);
      const shown = selection.versions[selection.depth];
      if (this.selection === selection && shown?.commit === version.commit) {
        this.publishSelection(selection);
      }
    } catch {
      // The commit line is already on screen; its body is optional.
    }
  }
}
