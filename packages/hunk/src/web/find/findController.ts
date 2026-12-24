/**
 * Runs the find bar's search over time: when typing searches, when files are counted, and when
 * the page moves.
 *
 * Triggers that converge here: opening and closing the bar, typing, Enter and Shift+Enter, files
 * landing or reloading, a filter or layout change, and files mounting near the viewport. Typing
 * waits for a short pause; counting runs in slices between frames, so a review of thousands of
 * files never blocks a keystroke; and a move happens as soon as its match is known, before the
 * total is.
 *
 * Publishes two snapshots that change independently: the bar's (`getSnapshot`), and the marks to
 * paint by file (`getMarks`), whose arrays keep their identity while they are unchanged so only
 * the files whose marks moved redraw. Moving the page is the caller's (`onMove`), and nothing
 * here reaches the session: the query stays in this tab.
 */
import type { ReviewRowLayout } from "../../core/review/geometry";
import type { ReviewSearchDirection } from "../../core/review/search";
import type { ReviewAgentHighlight } from "../../session/reviewSharedState";
import {
  FindSession,
  type FindFile,
  type FindMatch,
  type FindPosition,
  type FindStatus,
} from "./findSession";

/** How long typing must pause before the search runs. */
export const FIND_DEBOUNCE_MS = 120;

/** How long one counting slice may hold the page, within a frame. */
const SCAN_SLICE_MS = 8;

/** Marks to paint, by file key. */
export type FindMarks = Readonly<Record<string, ReviewAgentHighlight[]>>;

/** What the find bar shows. */
export interface FindSnapshot {
  open: boolean;
  /** The text the bar opens on: the last query, so reopening repeats it. */
  query: string;
  /** Absent with no query. */
  status?: FindStatus;
  /** Grows each time the bar is asked for, so an open bar takes focus again. */
  focusToken: number;
}

export interface FindControllerOptions {
  /** Where a new search starts. */
  position: () => FindPosition | undefined;
  /** Bring one match on screen. */
  onMove: (match: FindMatch) => void;
}

const NO_MARKS: FindMarks = {};

/** The find bar's state and scheduling for one page. */
export class FindController {
  private readonly session = new FindSession();
  private readonly listeners = new Set<() => void>();
  private snapshot: FindSnapshot = { open: false, query: "", focusToken: 0 };
  private marks: FindMarks = NO_MARKS;
  private nearby: readonly string[] = [];
  /** Text typed but not searched yet. */
  private typed: string | undefined;
  private typingTimer: ReturnType<typeof setTimeout> | undefined;
  private scanTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: FindControllerOptions) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = () => this.snapshot;

  getMarks = () => this.marks;

  /** Open the bar on the last query, marking its matches without moving, or focus it again. */
  open() {
    const { open, query, focusToken } = this.snapshot;
    this.snapshot = { ...this.snapshot, open: true, focusToken: focusToken + 1 };
    if (!open && query) {
      this.session.setQuery(query);
      this.run();
    }
    this.publish();
  }

  /** Close the bar and clear every mark; the query is kept for the next time. */
  close() {
    clearTimeout(this.typingTimer);
    clearTimeout(this.scanTimer);
    const query = this.typed ?? this.session.query;
    this.typed = undefined;
    this.session.setQuery("");
    this.snapshot = { open: false, query, focusToken: this.snapshot.focusToken };
    this.publish();
  }

  /** Take what the reader typed; the search follows once typing pauses. */
  type(text: string) {
    this.typed = text;
    clearTimeout(this.typingTimer);
    this.typingTimer = setTimeout(() => this.search(), FIND_DEBOUNCE_MS);
  }

  /** Move to the next or previous match; text not searched yet is searched that way. */
  step(direction: ReviewSearchDirection) {
    if (this.typed !== undefined && this.typed !== this.session.query) {
      this.search(direction);
      return;
    }
    this.session.step(direction, this.options.position());
    this.run();
  }

  /** Drop a first match still waiting for its file: the reader scrolled or clicked elsewhere. */
  cancelMove() {
    this.session.cancelMove();
  }

  /** Adopt the files the stream shows, in order, and the layout it draws them in. */
  setFiles(files: readonly FindFile[], layout: ReviewRowLayout) {
    this.session.setFiles(files, layout);
    if (this.snapshot.open) this.run();
  }

  /** Name the files near the viewport, which are the ones that need marks. */
  setNearby(fileKeys: readonly string[]) {
    this.nearby = fileKeys;
    if (this.snapshot.open) this.publish();
  }

  /** Stop every timer. */
  dispose() {
    clearTimeout(this.typingTimer);
    clearTimeout(this.scanTimer);
  }

  /** Search for the typed text from where the reader is. */
  private search(direction: ReviewSearchDirection = "forward") {
    clearTimeout(this.typingTimer);
    const text = this.typed;
    this.typed = undefined;
    if (text === undefined || text === this.session.query) return;
    this.session.setQuery(text, this.options.position(), direction);
    this.run();
  }

  /** Count one slice, make the move it decides, and schedule the next slice. */
  private run() {
    clearTimeout(this.scanTimer);
    const done = this.session.scan(SCAN_SLICE_MS);
    const moved = this.session.settle();
    if (!done) this.scanTimer = setTimeout(() => this.run(), 0);
    if (done || moved) this.publish();
    if (moved) this.options.onMove(moved);
  }

  /** Rebuild both snapshots, keeping the marks' identity when nothing in them changed. */
  private publish() {
    const { query } = this.session;
    if (this.snapshot.open) {
      // A total still being counted would flicker; the last one stands until the count is done.
      const next = query.trim() ? this.session.status() : undefined;
      const status = next && !next.counted ? this.snapshot.status : next;
      this.snapshot = {
        open: true,
        query,
        ...(status ? { status } : {}),
        focusToken: this.snapshot.focusToken,
      };
    }

    const marks: Record<string, ReviewAgentHighlight[]> = {};
    for (const key of new Set([...this.nearby, this.session.current?.fileKey ?? ""])) {
      const fileMarks = this.session.marksFor(key);
      if (fileMarks) marks[key] = fileMarks;
    }
    const keys = Object.keys(marks);
    const unchanged =
      keys.length === Object.keys(this.marks).length &&
      keys.every((key) => marks[key] === this.marks[key]);
    if (!unchanged) this.marks = keys.length > 0 ? marks : NO_MARKS;

    for (const listener of Array.from(this.listeners)) listener();
  }
}
