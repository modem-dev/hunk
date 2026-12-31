import type {
  SessionCommentAddCommandInput,
  SessionCommentApplyCommandInput,
  SessionCommentClearCommandInput,
  SessionCommentListCommandInput,
  SessionCommentEditCommandInput,
  SessionCommentRemoveCommandInput,
  SessionHighlightAddCommandInput,
  SessionHighlightClearCommandInput,
  SessionNavigateCommandInput,
  SessionOpenCommandInput,
  SessionReloadCommandInput,
  SessionReviewCommandInput,
  SessionSelectorInput,
} from "../core/run/commandInputs";
import type {
  AppliedCommentBatchResult,
  AppliedCommentResult,
  AppliedHighlightResult,
  ClearedCommentsResult,
  ClearedHighlightsResult,
  ListedSession,
  NavigatedSelectionResult,
  OpenedReviewResult,
  RefusedSession,
  ReloadedSessionResult,
  EditedCommentResult,
  RemovedCommentResult,
  SelectedSessionContext,
  SessionLiveCommentSummary,
  SessionReview,
  SessionReviewNoteSummary,
} from "./types";

export const HUNK_SESSION_API_PATH = "/session-api";
export const HUNK_SESSION_CAPABILITIES_PATH = `${HUNK_SESSION_API_PATH}/capabilities`;
export const HUNK_SESSION_API_VERSION = 1;

/**
 * Version daemon/session compatibility separately from the HTTP action surface so newer Hunk
 * builds can refresh an older daemon even when it still exposes the same API endpoints. Bump this
 * when daemon-forwarded payloads change, even if the supported action names stay stable; the
 * colocated `wire.snapshot.test.ts` fails when a payload changes without a bump.
 */
const BUILT_SESSION_DAEMON_VERSION = 25;

/**
 * Test-only override so a spawned daemon or window can impersonate another build's revision.
 *
 * Cross-process skew coverage (a window refused by an older daemon, `hunk daemon restart`
 * replacing it) needs two processes that disagree on the revision; building a second binary for
 * that is not practical. The override is internal, undocumented, and validated like the real value.
 */
export const HUNK_INTERNAL_SESSION_DAEMON_VERSION_ENV = "HUNK_INTERNAL_SESSION_DAEMON_VERSION";

/** Resolve the effective revision, honoring only a well-formed positive integer override. */
function resolveSessionDaemonVersion(env: NodeJS.ProcessEnv = process.env) {
  const override = env[HUNK_INTERNAL_SESSION_DAEMON_VERSION_ENV];
  if (override === undefined || !/^[1-9][0-9]*$/.test(override)) {
    return BUILT_SESSION_DAEMON_VERSION;
  }
  const value = Number(override);
  return Number.isSafeInteger(value) ? value : BUILT_SESSION_DAEMON_VERSION;
}

export const HUNK_SESSION_DAEMON_VERSION = resolveSessionDaemonVersion();

export type SessionDaemonAction =
  | "list"
  | "get"
  | "context"
  | "review"
  | "navigate"
  | "reload"
  | "comment-add"
  | "comment-apply"
  | "comment-list"
  | "comment-edit"
  | "comment-rm"
  | "comment-clear"
  | "highlight-add"
  | "highlight-clear"
  | "open";

export interface SessionDaemonCapabilities {
  version: number;
  daemonVersion: number;
  actions: SessionDaemonAction[];
}

export type SessionDaemonRequest =
  | {
      action: "list";
    }
  | {
      action: "get";
      selector: SessionSelectorInput;
    }
  | {
      action: "context";
      selector: SessionSelectorInput;
    }
  | {
      action: "review";
      selector: SessionSelectorInput;
      includePatch?: SessionReviewCommandInput["includePatch"];
      includeNotes?: SessionReviewCommandInput["includeNotes"];
    }
  | {
      action: "navigate";
      selector: SessionNavigateCommandInput["selector"];
      filePath?: string;
      hunkNumber?: number;
      side?: "old" | "new";
      line?: number;
      commentDirection?: "next" | "prev";
      commentId?: string;
    }
  | {
      action: "reload";
      selector: SessionReloadCommandInput["selector"];
      nextInput: SessionReloadCommandInput["nextInput"];
      sourcePath?: string;
    }
  | {
      action: "comment-add";
      selector: SessionCommentAddCommandInput["selector"];
      filePath?: string;
      side?: "old" | "new";
      line?: number;
      replyTo?: string;
      summary: string;
      rationale?: string;
      markup?: string;
      author?: string;
      reveal: boolean;
    }
  | {
      action: "comment-apply";
      selector: SessionCommentApplyCommandInput["selector"];
      comments: Array<{
        filePath?: string;
        hunkNumber?: number;
        side?: "old" | "new";
        line?: number;
        replyTo?: string;
        summary: string;
        rationale?: string;
        markup?: string;
        author?: string;
      }>;
      revealMode: SessionCommentApplyCommandInput["revealMode"];
    }
  | {
      action: "comment-list";
      selector: SessionCommentListCommandInput["selector"];
      filePath?: string;
      type?: SessionCommentListCommandInput["type"];
      author?: SessionCommentListCommandInput["author"];
      noAuthor?: SessionCommentListCommandInput["noAuthor"];
    }
  | {
      action: "comment-edit";
      selector: SessionCommentEditCommandInput["selector"];
      commentId: string;
      summary?: string;
      rationale?: string;
      markup?: string;
      author?: string;
    }
  | {
      action: "comment-rm";
      selector: SessionCommentRemoveCommandInput["selector"];
      commentId: string;
    }
  | {
      action: "comment-clear";
      selector: SessionCommentClearCommandInput["selector"];
      filePath?: string;
      includeUser?: boolean;
    }
  | {
      action: "highlight-add";
      selector: SessionHighlightAddCommandInput["selector"];
      filePath: string;
      side: "old" | "new";
      line: number;
      start: number;
      end: number;
      tone?: "match" | "current" | "info" | "warning" | "error" | "dim";
      reveal: boolean;
    }
  | {
      action: "highlight-clear";
      selector: SessionHighlightClearCommandInput["selector"];
      filePath?: string;
    }
  | {
      action: "open";
      selector: SessionOpenCommandInput["selector"];
      /** False asks the session for its review URL instead of launching a browser. */
      open: boolean;
    };

export interface SessionDaemonResponses {
  /** `refused` is present only when an open window could not register. */
  list: { sessions: ListedSession[]; refused?: RefusedSession[] };
  get: { session: ListedSession };
  context: { context: SelectedSessionContext };
  review: { review: SessionReview };
  navigate: { result: NavigatedSelectionResult };
  reload: { result: ReloadedSessionResult };
  "comment-add": { result: AppliedCommentResult };
  "comment-apply": { result: AppliedCommentBatchResult };
  "comment-list": { comments: Array<SessionLiveCommentSummary | SessionReviewNoteSummary> };
  "comment-edit": { result: EditedCommentResult };
  "comment-rm": { result: RemovedCommentResult };
  "comment-clear": { result: ClearedCommentsResult };
  "highlight-add": { result: AppliedHighlightResult };
  "highlight-clear": { result: ClearedHighlightsResult };
  open: { result: OpenedReviewResult };
}

export type SessionDaemonResponse = SessionDaemonResponses[SessionDaemonAction];
