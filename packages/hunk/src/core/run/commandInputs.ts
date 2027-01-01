/**
 * Declares every shape a parsed `hunk` invocation can take: the review-launching
 * inputs and the view options they carry, plus the non-review commands — help,
 * pager, `daemon serve`, `session *`, `markup *`, and `extension *` — that
 * `ParsedCliInput` unions together.
 *
 * Kept as a leaf module so the VCS contract, watch planning, and the session
 * surfaces can name these inputs without importing `core/types`, which layers
 * the app-facing types above them.
 */
import type {
  ExtensionVcsDiffInput,
  ExtensionVcsShowInput,
  ExtensionVcsStashShowInput,
} from "../../extension-api/types";
import type { InstallSource } from "../install/installSource";
import type { ExtensionSelectionOverride } from "./extensionSelection";
import type { WheelScrollLines } from "./wheelScrollLines";

export const LAYOUT_MODE_VALUES = ["auto", "split", "unified"] as const;
export type LayoutMode = (typeof LAYOUT_MODE_VALUES)[number];
export type LayoutModeInput = LayoutMode | "stack";

/** Minimum available diff width, in columns, for split diffs in `auto` mode. */
export const DEFAULT_AUTO_SPLIT_MIN_WIDTH = 160;

/** Return whether an unknown value uses canonical or deprecated layout vocabulary. */
export function isLayoutModeInput(value: unknown): value is LayoutModeInput {
  return value === "auto" || value === "split" || value === "unified" || value === "stack";
}

/** Normalize canonical and deprecated layout inputs without widening runtime state. */
export function normalizeLayoutModeInput(value: LayoutModeInput): LayoutMode {
  return value === "stack" ? "unified" : value;
}

export const CURSOR_LINE_VALUES = ["row", "number", "gutter", "off"] as const;
export type CursorLine = (typeof CURSOR_LINE_VALUES)[number];

/** Return whether an unknown value names a current-line style. */
export function isCursorLine(value: unknown): value is CursorLine {
  return CURSOR_LINE_VALUES.some((style) => style === value);
}

export type SidebarVisibility = boolean | "auto";
export type VcsMode = string;

export interface CommonOptions {
  mode?: LayoutMode;
  autoSplitMinWidth?: number;
  cursorLine?: CursorLine;
  vcs?: VcsMode;
  theme?: string;
  agentContext?: string;
  pager?: boolean;
  watch?: boolean;
  /** Serve the review headless for a browser instead of opening the terminal UI. */
  web?: boolean;
  /** False when `--no-open` asks a browser review to print its URL without opening it. */
  open?: boolean;
  /** Enable launch-scoped experimental review features. */
  experimental?: boolean;
  excludeUntracked?: boolean;
  lineNumbers?: boolean;
  tabWidth?: number;
  /** Blank rows between files in the review stream, including the `─` rule. */
  fileGap?: number;
  /** Blank rows before each hunk after the first in a file. */
  hunkGap?: number;
  /** Review rows to move per vertical mouse-wheel event. */
  wheelScrollLines?: WheelScrollLines;
  /** Rows the current line keeps clear of the viewport top/bottom edge while stepping. */
  scrollOff?: number;
  wrapLines?: boolean;
  hunkHeaders?: boolean;
  menuBar?: boolean;
  animations?: boolean;
  sidebar?: SidebarVisibility;
  agentNotes?: boolean;
  copyDecorations?: boolean;
  promptSaveViewPreferences?: boolean;
  transparentBackground?: boolean;
  colorMoved?: boolean;
  /** False only when `--no-extensions` disables user extension loading for this run. */
  extensions?: boolean;
  /** Entry paths from repeated `--extension` flags, for development and testing. */
  extensionPaths?: string[];
  /** Ordered one-run extension enablement overrides. */
  extensionSelectionOverrides?: ExtensionSelectionOverride[];
}

/**
 * Review requests extend the published input views rather than restating them,
 * so an adapter written against the extension contract accepts the exact values
 * Hunk's commands produce. `options` is the internal half: resolved CLI and
 * config state that no adapter — bundled or third-party — needs to see.
 */
export type VcsDiffCommandInput = ExtensionVcsDiffInput & {
  options: CommonOptions;
};

export interface VcsShowCommandInput extends ExtensionVcsShowInput {
  options: CommonOptions;
}

export interface VcsStashShowCommandInput extends ExtensionVcsStashShowInput {
  options: CommonOptions;
}

export interface FileCommandInput {
  kind: "diff";
  left: string;
  right: string;
  /**
   * Set by `hunk open <file> --web`: show the complete file, named so, instead of comparing.
   * `left` and `right` are then both that file.
   */
  wholeFileLabel?: string;
  /**
   * With `wholeFileLabel`: the file's directory as resolved when it was opened. A later load
   * refuses the file once its path leads anywhere else.
   */
  wholeFileDirectory?: string;
  /** With `wholeFileLabel`: the line the printed and opened URL points at. */
  wholeFileLine?: number;
  options: CommonOptions;
}

export interface PatchCommandInput {
  kind: "patch";
  file?: string;
  text?: string;
  options: CommonOptions;
}

export interface DiffToolCommandInput {
  kind: "difftool";
  left: string;
  right: string;
  path?: string;
  options: CommonOptions;
}

export type CliInput =
  | VcsDiffCommandInput
  | VcsShowCommandInput
  | VcsStashShowCommandInput
  | FileCommandInput
  | PatchCommandInput
  | DiffToolCommandInput;

/**
 * Note provenance, and the filter `hunk session comment-list --type` accepts.
 * Declared here because the session command inputs name them; `core/types`
 * re-exports both for the review model and the session surfaces.
 */
export type ReviewNoteSource = "ai" | "agent" | "user";
export type SessionCommentListType = "live" | "all" | ReviewNoteSource;

export type HistoryColorMode = "auto" | "always" | "never";
export type HistoryFormat = "medium" | "compact";

/** Auto-responsive VCS history invocation, deliberately separate from review view options. */
export interface HistoryCommandInput {
  kind: "history";
  revision?: string;
  all?: boolean;
  firstParent?: boolean;
  maxCount?: number;
  author?: string;
  grep?: string;
  since?: string;
  until?: string;
  pathspecs?: string[];
  color: HistoryColorMode;
  format: HistoryFormat;
  ascii: boolean;
  /** Force scrollback output even when stdin and stdout are terminals. */
  static: boolean;
  theme?: string;
  vcs?: string;
  extensionsEnabled: boolean;
  extensionPaths: string[];
  extensionSelectionOverrides?: ExtensionSelectionOverride[];
}

/** Read-only workspace status; launch preferences seed all subsequently routed surfaces. */
export interface StatusCommandInput {
  kind: "status";
  static: boolean;
  json: boolean;
  color: HistoryColorMode;
  options: CommonOptions;
}

export interface HelpCommandInput {
  kind: "help";
  text: string;
}

export interface PagerCommandInput {
  kind: "pager";
  options: CommonOptions;
}

export interface DaemonServeCommandInput {
  kind: "daemon-serve";
}

/** `hunk daemon status`: report the running daemon's build and attached windows. */
export interface DaemonStatusCommandInput {
  kind: "daemon-status";
  output: SessionCommandOutput;
}

/** `hunk daemon restart`: stop the running daemon and start one from this CLI's build. */
export interface DaemonRestartCommandInput {
  kind: "daemon-restart";
  output: SessionCommandOutput;
  /** Skip every confirmation prompt. Required when stdin is not a terminal. */
  yes: boolean;
}

export type DaemonControlCommandInput = DaemonStatusCommandInput | DaemonRestartCommandInput;

export type SessionCommandOutput = "text" | "json";

export interface SessionSelectorInput {
  sessionId?: string;
  sessionPath?: string;
  repoRoot?: string;
  /** Nearest project boundary known for this repo-path selector. */
  repoBoundary?: string;
}

export interface SessionListCommandInput {
  kind: "session";
  action: "list";
  output: SessionCommandOutput;
}

export interface SessionGetCommandInput {
  kind: "session";
  action: "get" | "context";
  output: SessionCommandOutput;
  selector: SessionSelectorInput;
}

export interface SessionReviewCommandInput {
  kind: "session";
  action: "review";
  output: SessionCommandOutput;
  selector: SessionSelectorInput;
  includePatch: boolean;
  includeNotes?: boolean;
}

export interface SessionNavigateCommandInput {
  kind: "session";
  action: "navigate";
  output: SessionCommandOutput;
  selector: SessionSelectorInput;
  filePath?: string;
  hunkNumber?: number;
  side?: "old" | "new";
  line?: number;
  commentDirection?: "next" | "prev";
  commentId?: string;
}

export interface SessionReloadCommandInput {
  kind: "session";
  action: "reload";
  output: SessionCommandOutput;
  selector: SessionSelectorInput;
  nextInput: CliInput;
  sourcePath?: string;
}

interface SessionCommentBodyInput {
  summary: string;
  rationale?: string;
  markup?: string;
  author?: string;
}

export type SessionCommentAddTargetInput =
  | {
      filePath: string;
      side: "old" | "new";
      line: number;
      replyTo?: never;
    }
  | {
      filePath?: never;
      side?: never;
      line?: never;
      replyTo: string;
    };

export type SessionCommentAddCommandInput = {
  kind: "session";
  action: "comment-add";
  output: SessionCommandOutput;
  selector: SessionSelectorInput;
  reveal: boolean;
} & SessionCommentBodyInput &
  SessionCommentAddTargetInput;

export type SessionCommentApplyTargetInput =
  | {
      filePath: string;
      hunkNumber: number;
      side?: "old" | "new";
      line?: number;
      replyTo?: never;
    }
  | {
      filePath: string;
      hunkNumber?: never;
      side: "old" | "new";
      line: number;
      replyTo?: never;
    }
  | {
      filePath?: never;
      hunkNumber?: never;
      side?: never;
      line?: never;
      replyTo: string;
    };

export type SessionCommentApplyItemInput = SessionCommentBodyInput & SessionCommentApplyTargetInput;

export interface SessionCommentApplyCommandInput {
  kind: "session";
  action: "comment-apply";
  output: SessionCommandOutput;
  selector: SessionSelectorInput;
  comments: SessionCommentApplyItemInput[];
  revealMode: "none" | "first";
}

export interface SessionCommentListCommandInput {
  kind: "session";
  action: "comment-list";
  output: SessionCommandOutput;
  selector: SessionSelectorInput;
  filePath?: string;
  type?: SessionCommentListType;
  author?: string;
  noAuthor?: boolean;
}

export interface SessionCommentEditCommandInput extends Partial<SessionCommentBodyInput> {
  kind: "session";
  action: "comment-edit";
  output: SessionCommandOutput;
  selector: SessionSelectorInput;
  commentId: string;
}

export interface SessionCommentRemoveCommandInput {
  kind: "session";
  action: "comment-rm";
  output: SessionCommandOutput;
  selector: SessionSelectorInput;
  commentId: string;
}

export interface SessionCommentClearCommandInput {
  kind: "session";
  action: "comment-clear";
  output: SessionCommandOutput;
  selector: SessionSelectorInput;
  filePath?: string;
  includeUser?: boolean;
  confirmed: boolean;
}

export interface SessionHighlightAddCommandInput {
  kind: "session";
  action: "highlight-add";
  output: SessionCommandOutput;
  selector: SessionSelectorInput;
  filePath: string;
  side: "old" | "new";
  line: number;
  /** 0-based inclusive UTF-16 code-unit offset into the line's raw text. */
  start: number;
  /** Exclusive end offset; must exceed `start`. */
  end: number;
  tone?: "match" | "current" | "info" | "warning" | "error" | "dim";
  reveal: boolean;
}

export interface SessionHighlightClearCommandInput {
  kind: "session";
  action: "highlight-clear";
  output: SessionCommandOutput;
  selector: SessionSelectorInput;
  filePath?: string;
}

/** Open one live session's review in a browser, or print its URL with `open: false`. */
export interface SessionOpenCommandInput {
  kind: "session";
  action: "open";
  output: SessionCommandOutput;
  selector: SessionSelectorInput;
  open: boolean;
}

export type SessionCommandInput =
  | SessionListCommandInput
  | SessionGetCommandInput
  | SessionReviewCommandInput
  | SessionNavigateCommandInput
  | SessionReloadCommandInput
  | SessionCommentAddCommandInput
  | SessionCommentApplyCommandInput
  | SessionCommentListCommandInput
  | SessionCommentEditCommandInput
  | SessionCommentRemoveCommandInput
  | SessionCommentClearCommandInput
  | SessionHighlightAddCommandInput
  | SessionHighlightClearCommandInput
  | SessionOpenCommandInput;

export interface MarkupRenderCommandInput {
  kind: "markup-render";
  /** Markup source path, or "-" for stdin. */
  file: string;
  width: number;
  color: "auto" | "always" | "never";
  theme?: string;
  json: boolean;
}

export interface MarkupGuideCommandInput {
  kind: "markup-guide";
}

export interface ExtensionInstallCommandInput {
  kind: "extension-manage";
  action: "install";
  /** Install source spec: owner/repo, git:host/path, a git URL, or a local path. */
  source: string;
  /** Skip the interactive confirmation (required when stdin is not a TTY). */
  yes: boolean;
}

export interface ExtensionListCommandInput {
  kind: "extension-manage";
  action: "list";
}

export interface ExtensionUpdateCommandInput {
  kind: "extension-manage";
  action: "update";
  /** One managed install to update; every managed install when omitted. */
  name?: string;
}

export interface ExtensionRemoveCommandInput {
  kind: "extension-manage";
  action: "remove";
  name: string;
}

export interface ExtensionCliInvocationInput {
  kind: "extension-cli";
  /** Unknown top-level token claimed by a loaded extension at startup. */
  commandName: string;
  /** Tokens below the extension-owned top-level command, preserved in order. */
  args: string[];
  /** Entry paths from leading repeated `--extension` bootstrap flags. */
  extensionPaths: string[];
  /** False only when a leading `--no-extensions` hard-disables lookup. */
  extensionsEnabled: boolean;
  /** Ordered leading one-run extension enablement overrides. */
  extensionSelectionOverrides?: ExtensionSelectionOverride[];
}

export interface SelfUpdateCommandInput {
  kind: "update";
  /** Version to install; the install channel's newest release when omitted. */
  version?: string;
  /** Install method override from `--method`, normalized to an install source. */
  method?: InstallSource;
  /** Report the installed and available versions without installing anything. */
  check: boolean;
}

/** `hunk feedback`: send feedback to the Hunk team after previewing and confirming it. */
export interface FeedbackCommandInput {
  kind: "feedback";
  /** Message text from the positional words or `--message`. */
  message?: string;
  /** Read the message from this file, or from stdin when `-`. */
  file?: string;
  /** Optional reply address, sent only when given. */
  email?: string;
  /** Print the disclosure and exact request body, then exit without sending. */
  dryRun: boolean;
  /** Send without the `[y/N]` prompt; required when no terminal can answer it. */
  skipConfirm: boolean;
  output: SessionCommandOutput;
}

/** `hunk extension ...` managed-install commands. */
export type ExtensionManageCommandInput =
  | ExtensionInstallCommandInput
  | ExtensionListCommandInput
  | ExtensionUpdateCommandInput
  | ExtensionRemoveCommandInput;

/** Open complete documents without creating a review changeset. */
export interface OpenCommandInput {
  kind: "open";
  path: string;
  /** The line to show first; only `--web` takes one. */
  line?: number;
  options: CommonOptions;
}

/**
 * Reopen the review a terminal saved under one session id (`hunk resume <session-id>`).
 *
 * Startup replaces this with the review input stored in that session's state file, so nothing
 * past startup sees it.
 */
export interface ResumeCommandInput {
  kind: "resume";
  sessionId: string;
}

/** Inputs whose view preferences use the shared configuration resolver. */
export type ConfigurableInput = CliInput | OpenCommandInput;

export type ParsedCliInput =
  | OpenCommandInput
  | CliInput
  | HistoryCommandInput
  | StatusCommandInput
  | HelpCommandInput
  | PagerCommandInput
  | DaemonServeCommandInput
  | DaemonControlCommandInput
  | SessionCommandInput
  | MarkupRenderCommandInput
  | MarkupGuideCommandInput
  | ExtensionManageCommandInput
  | ExtensionCliInvocationInput
  | SelfUpdateCommandInput
  | FeedbackCommandInput
  | ResumeCommandInput;
