/**
 * The review wire schema: what one review consumer may say to the producer serving it.
 *
 * Everything here is a description of a message, never a decision about a review. The
 * semantics live in `packages/hunk/src/core/review/` and are reached by *deriving* from them rather
 * than restating them:
 *
 * - **The action vocabulary is `ReviewIntent`.** The prototype hand-copied that union
 *   into a wire type, a capability list, and a validator, so an intent added to one was
 *   silently unreachable from the others (`docs/browser-review-seam-audit.md`, B12).
 *   Here the vocabulary *is* `REVIEW_INTENT_TYPES`, and each action's payload is the
 *   intent's own shape plus the few fields only a remote caller needs.
 * - **Validation is the shared validators.** Exact-key checking is `hasExactKeys`; digests
 *   are `isReviewSha256Digest`; note size is core's `reviewNoteWithinSizeLimit`, measured once
 *   over the whole note (D1); the resource read request and chunk are core's own types
 *   (D5). This module declares no digest regex, no second byte measurement, and no copy
 *   of a bound that exists elsewhere.
 * - **Nothing is re-derived.** A caller addressing a line inside an expanded gap sends
 *   the proof it holds (B10); the producer resolves it through `resolveReviewExpandedLine`
 *   and the shared anchor path. The wire never computes hunk intersections or ownership
 *   (D3).
 *
 * The module is browser-safe by construction and gated as such: it imports from
 * `packages/hunk/src/core/review/` and nothing else — no Node builtins, no broker package, no
 * transport. `scripts/quality/source-boundaries.test.ts` enforces that, and the transport-side
 * couplings it deliberately does not import (frame sizes) are asserted against this
 * module's own bounds in `scripts/quality/review-vocabulary.test.ts`.
 */
import type { ReviewExpandedLineClaim } from "../core/review/expansion";
import {
  REVIEW_INTENT_TYPES,
  type ReviewIntent,
  type ReviewIntentPlanningErrorCode,
  type ReviewIntentType,
} from "../core/review/intents";
import { REVIEW_SELECTION_WRAP_POLICY, type ReviewSelectionScope } from "../core/review/navigation";
import { MAX_REVIEW_NOTE_BYTES } from "../core/review/noteSize";
import {
  parseReadReviewResourceRequest,
  parseReviewResourceId,
  REVIEW_CANONICAL_FILE_CONTENT_TYPE,
  REVIEW_PATCH_CONTENT_TYPE,
  REVIEW_SOURCE_CONTENT_TYPE,
  REVIEW_BYTES_CONTENT_TYPE,
  type ReadReviewResourceRequest,
  type ReviewResourceChunk,
  type ReviewRequestErrorCode,
  type ReviewResourceDescriptor,
  type ReviewResourceMeasurementState,
  type ReviewResourceErrorCode,
  type ReviewResourceKind,
} from "../core/review/resources";
import {
  parseReviewGeneration,
  type ReviewPublicationAddress,
} from "../core/review/generationOrder";
import type { ReviewRevealAnchor, ReviewRevealRequest } from "../core/review/state";
import type {
  ReviewLineAddress,
  ReviewLineRange,
  ReviewNoteTarget,
  ReviewRangeTarget,
  ReviewSide,
} from "../core/review/types";
import {
  asRecord,
  hasExactKeys,
  isReviewSha256Digest,
  utf8ByteLength,
} from "../core/review/validation";

/**
 * Version every review envelope and HTTP body carries.
 *
 * Still 1 with the shared-state additions (`reviewSharedState.ts`, the `state` route, the
 * optional `sharedStateRevision` on publication bodies): no browser client has shipped against
 * this surface, every envelope the server parses only gained optional members or new routes,
 * and the daemon/window pair is held to one build by `HUNK_SESSION_DAEMON_VERSION`. Bump it
 * when a shipped client could misread a body.
 */
export const HUNK_REVIEW_PROTOCOL_VERSION = 1 as const;

/**
 * Largest complete review envelope any transport will carry.
 *
 * The protocol's own bound rather than a repetition of a frame size: a transport that
 * cannot carry this much is the transport's problem to declare, and
 * `scripts/quality/review-vocabulary.test.ts` asserts the session transport's frame limit still
 * accommodates it. Keeping the import out is what lets this module stay browser-safe.
 */
export const MAX_HUNK_REVIEW_ENVELOPE_BYTES = 4 * 1024 * 1024;

/** Largest filter string one action may carry; a filter is a query, not a payload. */
export const MAX_HUNK_REVIEW_FILTER_BYTES = 4 * 1024;

/** Largest identifier (file key, note id, gap id, client id) one action may carry. */
export const MAX_HUNK_REVIEW_IDENTIFIER_BYTES = 1 * 1024;

// -- Actor identity (G2) ----------------------------------------------------------------

/**
 * What kind of surface an actor is.
 *
 * Deliberately coarse. It names where an action came from — a terminal window, a browser
 * tab, an agent's command — and nothing about trust or capability; a client cannot widen
 * what it may do by claiming a kind.
 */
export type ReviewActorKind = "terminal" | "browser" | "agent";

export const HUNK_REVIEW_ACTOR_KINDS: readonly ReviewActorKind[] = ["terminal", "browser", "agent"];

/**
 * Who performed one action.
 *
 * Carried from the protocol's first version and interpreted by nothing yet, which is the
 * point: with a terminal, a browser, and agents attached to one review, the questions
 * "whose selection is this?" and "who authored this note?" need an answer, and the
 * answer needs a field before it needs a policy (`docs/browser-review-seam-audit.md`,
 * G2). The four parts of that finding split cleanly across phases, and only the first is
 * here: (1) actions carry an actor tag — this type; (2) selection is shared-with-follow
 * or per-client-with-follow — a product decision, Phase 5; (3) note authorship defaults
 * from the actor — Phase 5, where notes are composed remotely; (4) the browser client
 * mints its own tab-local identity in Phase 5. The Phase 4 capability authorizes a review,
 * not one client.
 *
 * Until then the wire parser validates the tag and the broker forwards it to the owning
 * session, where the producer-side action handler drops it before semantic planning. Adding
 * actor policy later changes behavior rather than the schema.
 */
export interface ReviewActor {
  /** Stable within one attached client; opaque to the producer. */
  clientId: string;
  kind: ReviewActorKind;
  /** Optional human label, e.g. for note authorship once policy exists. */
  displayName?: string;
}

// -- Expanded-line proof (B10) ----------------------------------------------------------

/**
 * A remote caller's evidence that a line it names came from an expanded gap.
 *
 * The same shape core resolves (`ReviewExpandedLineClaim`) rather than a wire-local twin,
 * so there is one description of what the claim is. A line inside a gap is not in the
 * patch, so without this a remote client simply cannot address one — which is what made
 * the prototype's browser structurally weaker than its terminal: clicks inside expanded
 * regions were rejected or mis-sided (B10).
 */
export type ReviewExpandedLineProof = ReviewExpandedLineClaim;

// -- Action vocabulary (B12) ------------------------------------------------------------

/**
 * Every action type a review client may send.
 *
 * The intent vocabulary itself, never a list: adding an intent makes it wire-reachable
 * automatically, and a wire-reachable type with no parser in `ACTION_PARSERS`, or with a
 * parser that leaves out one of its fields, fails to compile. Nothing is withheld, and that
 * is a statement rather than an oversight — a semantic intent resolves at the producer and
 * is broadcast to every attached surface, so every one of them belongs to every surface,
 * while host-only effects (quitting, editing in `$EDITOR`, extension commands) are not
 * intents at all (F4). Withholding one would mean subtracting a named exclusion list here,
 * with the reason it is not shareable.
 */
export const HUNK_REVIEW_ACTION_TYPES: readonly ReviewIntentType[] = REVIEW_INTENT_TYPES;

/**
 * Fields a remote caller needs that a locally planned intent does not.
 *
 * Both are about addressing a line the patch does not contain. A local surface knows
 * which gap it expanded; a remote one has to say so.
 */
interface RemoteReviewIntentFields {
  "notes/add-user": {
    /** Required when `target` names a line inside an expanded gap. */
    expandedLineProof?: ReviewExpandedLineProof;
  };
  "notes/start-draft": {
    /** Required when `target` names a line inside an expanded gap. */
    expandedLineProof?: ReviewExpandedLineProof;
  };
  "notes/create-user": {
    /**
     * The line the caller believes the active draft sits at.
     *
     * A precondition, not a relocation: the producer rejects the save when the draft has
     * moved, so two clients cannot silently save each other's drafts.
     */
    target?: ReviewNoteTarget;
    /** Stable file and owner-hunk identity; protocol-v1 clients may omit both. */
    fileKey?: string;
    hunkIndex?: number;
    expandedLineProof?: ReviewExpandedLineProof;
  };
}

/** Add each intent's wire-only fields, leaving intents that need none untouched. */
type WithWireFields<Intent extends ReviewIntent> = Intent extends { type: infer Type }
  ? Type extends keyof RemoteReviewIntentFields
    ? Intent & RemoteReviewIntentFields[Type]
    : Intent
  : never;

/** One review action, as a client sends it: the intent plus what a remote caller must state. */
export type RemoteReviewIntent = WithWireFields<ReviewIntent>;

/** The one action shape a given action type names. */
type RemoteReviewIntentOf<Type extends ReviewIntentType> = Extract<
  RemoteReviewIntent,
  { type: Type }
>;

/** One action, addressed to the exact review position the client believes it is acting on. */
export interface ReviewActionEnvelope {
  protocolVersion: typeof HUNK_REVIEW_PROTOCOL_VERSION;
  generation: string;
  /**
   * The state revision the client had when it decided to act.
   *
   * Optional: a client with no opinion is served last-writer-wins. When present, it is
   * compared through the one ordering contract rather than by a local rule.
   */
  expectedStateRevision?: number;
  actor: ReviewActor;
  action: RemoteReviewIntent;
}

/** One resource read, addressed the way core states it, with the protocol's own framing. */
export interface ReviewResourceReadEnvelope {
  protocolVersion: typeof HUNK_REVIEW_PROTOCOL_VERSION;
  actor: ReviewActor;
  request: ReadReviewResourceRequest;
}

/** What a producer answers a resource read with; the chunk is core's own shape. */
export type ReviewResourceReadResult = { ok: true; chunk: ReviewResourceChunk } | ReviewFailure;

/** What a producer answers an action with, once it has been applied. */
export interface ReviewActionApplied {
  ok: true;
  generation: string;
  stateRevision: number;
}

/** Everything a producer may answer one action with. */
export type ReviewActionResult = ReviewActionApplied | ReviewFailure;

/**
 * Every way a review command can be refused.
 *
 * Composed from the two vocabularies that already exist — what can go wrong with a
 * resource or a request, and what can go wrong planning an intent — rather than restated
 * as a third. The prototype's wire declared its own overlapping code list, which is how a
 * client ended up classifying the same failure differently depending on which tier
 * reported it (`docs/browser-review-seam-audit.md`, D5).
 */
export type ReviewFailureCode =
  | ReviewResourceErrorCode
  | ReviewRequestErrorCode
  | ReviewIntentPlanningErrorCode
  | ReviewActorPolicyErrorCode;

/**
 * Why the producer refused an action because of who sent it (G2).
 *
 * `selection-is-local`: a browser resolves `selection/select`, `selection/move`, and
 * `selection/select-file` in its own state; the session never applies another surface's
 * selection moves.
 *
 * `draft-is-local`: the session's one shared draft slot is the terminal composer's. A browser
 * keeps its composers in its own state and writes notes with the direct `notes/add-user` and
 * `notes/edit-user` intents, so the draft intents (`notes/start-draft`, `start-edit`,
 * `start-reply`, `update-draft`, `cancel-draft`, `create-user`, `update-user`) are refused
 * rather than letting a browser open, change, or consume the terminal's draft.
 */
export type ReviewActorPolicyErrorCode = "selection-is-local" | "draft-is-local";

/** One rejection, in the producer's own vocabulary. */
export interface ReviewFailure {
  ok: false;
  code: ReviewFailureCode;
  message: string;
  /** What the producer is serving now, so a client can resynchronize without a round trip. */
  currentGeneration: string;
}

/**
 * Why a refresh could not replace the review (F4's one allowlisted host command).
 *
 * `refresh-unavailable`: the review's input cannot be reopened (stdin), or the session is
 * shutting down. `refresh-failed`: reopening it failed; the previous review stays mounted.
 */
export type ReviewRefreshErrorCode = "refresh-unavailable" | "refresh-failed";

/** What a session answers one refresh with: the position the reloaded review reached. */
export type ReviewRefreshResult =
  | { ok: true; generation: string; stateRevision: number }
  | { ok: false; code: ReviewRefreshErrorCode; message: string };

/** Everything a producer may answer a review command with. */
export type ReviewCommandResult =
  | ReviewActionResult
  | ReviewResourceReadResult
  | ReviewRefreshResult;

// -- Parsing ----------------------------------------------------------------------------

/** Why one wire value was refused, in the two shapes a caller responds to differently. */
export type ReviewParseFailure =
  /** The value is not expressible in this protocol version at all. */
  | { ok: false; reason: "invalid" }
  /** The value names an action this producer's vocabulary does not contain. */
  | { ok: false; reason: "unsupported" };

export type ReviewParseResult<Value> = { ok: true; value: Value } | ReviewParseFailure;

const INVALID: ReviewParseFailure = { ok: false, reason: "invalid" };
const UNSUPPORTED: ReviewParseFailure = { ok: false, reason: "unsupported" };

/** Whether one value is a non-empty identifier within the shared identifier bound. */
function isIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    utf8ByteLength(value) <= MAX_HUNK_REVIEW_IDENTIFIER_BYTES
  );
}

/** Whether one value is a non-negative safe integer, as every index and line count is. */
function isIndex(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

/** Whether one value is a 1-based line number. */
function isLineNumber(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function isSide(value: unknown): value is ReviewSide {
  return value === "old" || value === "new";
}

/** The key list one optional-field shape allows, given which optional fields are present. */
function keysWith(required: readonly string[], optional: Record<string, unknown>) {
  return [...required, ...Object.keys(optional).filter((key) => optional[key] !== undefined)];
}

/**
 * One message shape as a parser must build it: every field named, absent optionals as undefined.
 *
 * Requiring optional fields too means a field added to a shape fails to typecheck in its
 * parser, instead of being refused at runtime by an exact-key list nobody updated.
 */
type ParsedFields<Value> = Value extends unknown
  ? { [Key in keyof Required<Value>]: Value[Key] }
  : never;

/** Drop the optional fields a parser found absent, so a parsed value has only the keys sent. */
function omitAbsentFields<Value>(fields: ParsedFields<Value>): Value {
  return Object.fromEntries(
    Object.entries(fields).filter(([, field]) => field !== undefined),
  ) as Value;
}

/** Whether an optional field was sent but its parser refused it. */
function isRefusedField(sent: unknown, parsed: unknown) {
  return sent !== undefined && parsed === undefined;
}

/** Whether one value is a note body within the shared note bound. */
function isNoteBody(value: unknown): value is string {
  return typeof value === "string" && utf8ByteLength(value) <= MAX_REVIEW_NOTE_BYTES;
}

const REVEAL_ANCHORS: readonly unknown[] = [
  "hunk",
  "file-top",
  "none",
] satisfies ReviewRevealAnchor[];

/** Whether one value is an anchor a renderer implements. */
function isRevealAnchor(value: unknown): value is ReviewRevealAnchor {
  return REVEAL_ANCHORS.includes(value);
}

/** Whether one value is a kind of surface an actor may claim. */
function isActorKind(value: unknown): value is ReviewActorKind {
  return (HUNK_REVIEW_ACTOR_KINDS as readonly unknown[]).includes(value);
}

/** Parse one reveal request; every anchor a renderer implements, and nothing else. */
function parseReveal(value: unknown): ReviewRevealRequest | undefined {
  const record = asRecord(value);
  if (!record || !hasExactKeys(record, ["anchor", "scrollToNote"])) {
    return undefined;
  }
  if (!isRevealAnchor(record.anchor) || typeof record.scrollToNote !== "boolean") {
    return undefined;
  }
  return { anchor: record.anchor, scrollToNote: record.scrollToNote };
}

/** Parse one line address: the side and the 1-based line a caller is pointing at. */
function parseLineAddress(value: unknown): ReviewLineAddress | undefined {
  const record = asRecord(value);
  if (!record || !hasExactKeys(record, ["side", "line"])) {
    return undefined;
  }
  return isSide(record.side) && isLineNumber(record.line)
    ? { side: record.side, line: record.line }
    : undefined;
}

/** Parse one inclusive 1-based source line range. */
function parseLineRange(value: unknown): ReviewLineRange | undefined {
  return Array.isArray(value) &&
    value.length === 2 &&
    isLineNumber(value[0]) &&
    isLineNumber(value[1]) &&
    value[0] <= value[1]
    ? ([value[0], value[1]] as const)
    : undefined;
}

/** Parse a single-line or range note target without deriving its hunk ownership. */
function parseNoteTarget(value: unknown): ReviewNoteTarget | undefined {
  const line = parseLineAddress(value);
  if (line) return line;

  const record = asRecord(value);
  if (
    !record ||
    !hasExactKeys(
      record,
      keysWith(["preferred"], { oldRange: record.oldRange, newRange: record.newRange }),
    )
  ) {
    return undefined;
  }
  const preferred = parseLineAddress(record.preferred);
  const oldRange = record.oldRange === undefined ? undefined : parseLineRange(record.oldRange);
  const newRange = record.newRange === undefined ? undefined : parseLineRange(record.newRange);
  if (!preferred || (!oldRange && !newRange)) return undefined;
  if (record.oldRange !== undefined && !oldRange) return undefined;
  if (record.newRange !== undefined && !newRange) return undefined;
  const preferredRange = preferred.side === "old" ? oldRange : newRange;
  if (!preferredRange || preferred.line < preferredRange[0] || preferred.line > preferredRange[1]) {
    return undefined;
  }
  return omitAbsentFields<ReviewRangeTarget>({ oldRange, newRange, preferred });
}

/** Parse one expanded-line proof. Its fields are exactly what core resolves it by. */
export function parseReviewExpandedLineProof(value: unknown): ReviewExpandedLineProof | undefined {
  const record = asRecord(value);
  if (!record || !hasExactKeys(record, ["gapId", "side", "line", "sourceIdentity"])) {
    return undefined;
  }
  return isIdentifier(record.gapId) &&
    isSide(record.side) &&
    isLineNumber(record.line) &&
    isIdentifier(record.sourceIdentity)
    ? {
        gapId: record.gapId,
        side: record.side,
        line: record.line,
        sourceIdentity: record.sourceIdentity,
      }
    : undefined;
}

/** Parse one actor tag. Identity is recorded, never trusted for authority. */
export function parseReviewActor(value: unknown): ReviewActor | undefined {
  const record = asRecord(value);
  if (
    !record ||
    !hasExactKeys(record, keysWith(["clientId", "kind"], { displayName: record.displayName }))
  ) {
    return undefined;
  }
  return isIdentifier(record.clientId) &&
    isActorKind(record.kind) &&
    (record.displayName === undefined || isIdentifier(record.displayName))
    ? omitAbsentFields<ReviewActor>({
        clientId: record.clientId,
        kind: record.kind,
        displayName: record.displayName,
      })
    : undefined;
}

const REVIEW_SELECTION_SCOPES: readonly unknown[] = Object.keys(REVIEW_SELECTION_WRAP_POLICY);

/** Whether one value is a navigable scope, read from the policy table rather than restated (D5). */
function isSelectionScope(value: unknown): value is ReviewSelectionScope {
  return REVIEW_SELECTION_SCOPES.includes(value);
}

/** Whether one value is a step count, which may be negative. */
function isDelta(value: unknown): value is number {
  return Number.isSafeInteger(value);
}

/**
 * One action body parser per action type, each returning its own action's fields.
 *
 * Keyed by the derived vocabulary, so an intent that becomes wire-reachable without a
 * parser fails to typecheck rather than silently parsing as `unsupported`. The return type is
 * keyed the same way, so a field added to an intent, or given another type, fails to typecheck
 * at the parser that has not checked it.
 */
const ACTION_PARSERS: {
  [Type in ReviewIntentType]: (
    record: Record<string, unknown>,
  ) => ParsedFields<RemoteReviewIntentOf<Type>> | undefined;
} = {
  "selection/select": (record) => {
    const reveal = parseReveal(record.reveal);
    return hasExactKeys(
      record,
      keysWith(["type", "fileKey", "hunkIndex", "reveal"], {
        activeNoteId: record.activeNoteId,
      }),
    ) &&
      isIdentifier(record.fileKey) &&
      isIndex(record.hunkIndex) &&
      (record.activeNoteId === undefined || isIdentifier(record.activeNoteId)) &&
      reveal
      ? {
          type: "selection/select",
          fileKey: record.fileKey,
          hunkIndex: record.hunkIndex,
          reveal,
          activeNoteId: record.activeNoteId,
        }
      : undefined;
  },
  "selection/move": (record) =>
    hasExactKeys(record, ["type", "scope", "delta"]) &&
    isSelectionScope(record.scope) &&
    isDelta(record.delta)
      ? { type: "selection/move", scope: record.scope, delta: record.delta }
      : undefined,
  "selection/select-file": (record) => {
    const reveal = parseReveal(record.reveal);
    return hasExactKeys(record, keysWith(["type", "fileKey"], { reveal: record.reveal })) &&
      isIdentifier(record.fileKey) &&
      !isRefusedField(record.reveal, reveal)
      ? { type: "selection/select-file", fileKey: record.fileKey, reveal }
      : undefined;
  },
  "selection/anchor": (record) =>
    hasExactKeys(record, ["type", "fileKey", "hunkIndex"]) &&
    isIdentifier(record.fileKey) &&
    isIndex(record.hunkIndex)
      ? { type: "selection/anchor", fileKey: record.fileKey, hunkIndex: record.hunkIndex }
      : undefined,
  "filter/set": (record) =>
    hasExactKeys(record, ["type", "filter"]) &&
    typeof record.filter === "string" &&
    utf8ByteLength(record.filter) <= MAX_HUNK_REVIEW_FILTER_BYTES
      ? { type: "filter/set", filter: record.filter }
      : undefined,
  "notes/set-visibility": (record) =>
    hasExactKeys(record, ["type", "visible"]) && typeof record.visible === "boolean"
      ? { type: "notes/set-visibility", visible: record.visible }
      : undefined,
  "notes/start-draft": (record) => {
    const target = parseNoteTarget(record.target);
    const reveal = parseReveal(record.reveal);
    const expandedLineProof = parseReviewExpandedLineProof(record.expandedLineProof);
    return hasExactKeys(
      record,
      keysWith(["type", "fileKey", "hunkIndex"], {
        target: record.target,
        reveal: record.reveal,
        expandedLineProof: record.expandedLineProof,
      }),
    ) &&
      isIdentifier(record.fileKey) &&
      isIndex(record.hunkIndex) &&
      !isRefusedField(record.target, target) &&
      !isRefusedField(record.reveal, reveal) &&
      !isRefusedField(record.expandedLineProof, expandedLineProof) &&
      // Expanded-line proofs remain line-specific; ranges spanning source gaps are not
      // remotely writable until the protocol can attest every covered line.
      (expandedLineProof === undefined || parseLineAddress(record.target) !== undefined)
      ? {
          type: "notes/start-draft",
          fileKey: record.fileKey,
          hunkIndex: record.hunkIndex,
          target,
          reveal,
          expandedLineProof,
        }
      : undefined;
  },
  "notes/start-edit": (record) => {
    const reveal = parseReveal(record.reveal);
    return hasExactKeys(record, keysWith(["type", "noteId"], { reveal: record.reveal })) &&
      isIdentifier(record.noteId) &&
      !isRefusedField(record.reveal, reveal)
      ? { type: "notes/start-edit", noteId: record.noteId, reveal }
      : undefined;
  },
  "notes/start-reply": (record) => {
    const reveal = parseReveal(record.reveal);
    return hasExactKeys(record, keysWith(["type", "noteId"], { reveal: record.reveal })) &&
      isIdentifier(record.noteId) &&
      !isRefusedField(record.reveal, reveal)
      ? { type: "notes/start-reply", noteId: record.noteId, reveal }
      : undefined;
  },
  "notes/update-draft": (record) =>
    hasExactKeys(record, ["type", "body"]) && isNoteBody(record.body)
      ? { type: "notes/update-draft", body: record.body }
      : undefined,
  "notes/cancel-draft": (record) =>
    hasExactKeys(record, ["type"]) ? { type: "notes/cancel-draft" } : undefined,
  "notes/create-user": (record) => {
    const target = parseNoteTarget(record.target);
    const expandedLineProof = parseReviewExpandedLineProof(record.expandedLineProof);
    const namesLine = parseLineAddress(record.target) !== undefined;
    const omitsOwner = record.fileKey === undefined && record.hunkIndex === undefined;
    const namesOwner = record.fileKey !== undefined && record.hunkIndex !== undefined;
    return hasExactKeys(
      record,
      keysWith(["type", "consumeDraft"], {
        target: record.target,
        fileKey: record.fileKey,
        hunkIndex: record.hunkIndex,
        expandedLineProof: record.expandedLineProof,
      }),
    ) &&
      record.consumeDraft === true &&
      !isRefusedField(record.target, target) &&
      (record.fileKey === undefined || isIdentifier(record.fileKey)) &&
      (record.hunkIndex === undefined || isIndex(record.hunkIndex)) &&
      // An owner without a target pins nothing; a range target must name its owner.
      (target === undefined ? omitsOwner : namesOwner || (omitsOwner && namesLine)) &&
      !isRefusedField(record.expandedLineProof, expandedLineProof) &&
      (expandedLineProof === undefined || namesLine)
      ? {
          type: "notes/create-user",
          consumeDraft: record.consumeDraft,
          target,
          fileKey: record.fileKey,
          hunkIndex: record.hunkIndex,
          expandedLineProof,
        }
      : undefined;
  },
  "notes/update-user": (record) =>
    hasExactKeys(record, ["type", "noteId", "consumeDraft"]) &&
    isIdentifier(record.noteId) &&
    record.consumeDraft === true
      ? { type: "notes/update-user", noteId: record.noteId, consumeDraft: record.consumeDraft }
      : undefined,
  "notes/remove-user": (record) =>
    hasExactKeys(record, ["type", "noteId"]) && isIdentifier(record.noteId)
      ? { type: "notes/remove-user", noteId: record.noteId }
      : undefined,
  "notes/remove-live": (record) =>
    hasExactKeys(record, ["type", "noteId"]) && isIdentifier(record.noteId)
      ? { type: "notes/remove-live", noteId: record.noteId }
      : undefined,
  "notes/clear": (record) =>
    hasExactKeys(
      record,
      keysWith(["type"], { fileKey: record.fileKey, includeUser: record.includeUser }),
    ) &&
    (record.fileKey === undefined || isIdentifier(record.fileKey)) &&
    (record.includeUser === undefined || typeof record.includeUser === "boolean")
      ? { type: "notes/clear", fileKey: record.fileKey, includeUser: record.includeUser }
      : undefined,
  "notes/dismiss": (record) =>
    hasExactKeys(record, ["type", "noteId"]) && isIdentifier(record.noteId)
      ? { type: "notes/dismiss", noteId: record.noteId }
      : undefined,
  "notes/restore-dismissed": (record) =>
    hasExactKeys(record, ["type"]) ? { type: "notes/restore-dismissed" } : undefined,
  "notes/add-user": (record) => {
    const target = parseNoteTarget(record.target);
    const expandedLineProof = parseReviewExpandedLineProof(record.expandedLineProof);
    return hasExactKeys(
      record,
      keysWith(["type", "fileKey", "hunkIndex", "body"], {
        target: record.target,
        parentId: record.parentId,
        author: record.author,
        expandedLineProof: record.expandedLineProof,
      }),
    ) &&
      isIdentifier(record.fileKey) &&
      isIndex(record.hunkIndex) &&
      isNoteBody(record.body) &&
      !isRefusedField(record.target, target) &&
      (record.parentId === undefined || isIdentifier(record.parentId)) &&
      (record.parentId === undefined || target === undefined) &&
      (record.author === undefined || isIdentifier(record.author)) &&
      !isRefusedField(record.expandedLineProof, expandedLineProof) &&
      (expandedLineProof === undefined || parseLineAddress(record.target) !== undefined)
      ? {
          type: "notes/add-user",
          fileKey: record.fileKey,
          hunkIndex: record.hunkIndex,
          target,
          parentId: record.parentId,
          body: record.body,
          author: record.author,
          expandedLineProof,
        }
      : undefined;
  },
  "notes/edit-user": (record) =>
    hasExactKeys(record, ["type", "noteId", "body"]) &&
    isIdentifier(record.noteId) &&
    isNoteBody(record.body)
      ? { type: "notes/edit-user", noteId: record.noteId, body: record.body }
      : undefined,
  "files/set-viewed": (record) =>
    hasExactKeys(record, ["type", "fileKey", "viewed"]) &&
    isIdentifier(record.fileKey) &&
    typeof record.viewed === "boolean"
      ? { type: "files/set-viewed", fileKey: record.fileKey, viewed: record.viewed }
      : undefined,
  "expansion/toggle": (record) =>
    hasExactKeys(record, ["type", "fileKey", "gapId"]) &&
    isIdentifier(record.fileKey) &&
    isIdentifier(record.gapId)
      ? { type: "expansion/toggle", fileKey: record.fileKey, gapId: record.gapId }
      : undefined,
};

/**
 * Parse one review action strictly.
 *
 * `unsupported` and `invalid` stay distinct: a client speaking a newer vocabulary should
 * be told its action is unknown here, not that it is malformed, because the two call for
 * different responses (upgrade vs. fix).
 */
export function parseRemoteReviewIntent(value: unknown): ReviewParseResult<RemoteReviewIntent> {
  const record = asRecord(value);
  if (!record || typeof record.type !== "string") {
    return INVALID;
  }
  const type = record.type as ReviewIntentType;
  if (!HUNK_REVIEW_ACTION_TYPES.includes(type)) {
    // Either a vocabulary this build does not have, or one deliberately withheld; both
    // are "we will not do that", not "you said it wrong".
    return UNSUPPORTED;
  }
  const fields = ACTION_PARSERS[type](record);
  return fields ? { ok: true, value: omitAbsentFields<RemoteReviewIntent>(fields) } : INVALID;
}

/**
 * Strip one action back to the intent it lowers to.
 *
 * The wire-only fields are removed here rather than being tolerated by the planner: core
 * refuses unknown fields, and an intent carrying transport residue would be a second
 * shape of the same thing.
 */
export function toReviewIntent(action: RemoteReviewIntent): ReviewIntent {
  if (action.type === "notes/start-draft" || action.type === "notes/add-user") {
    const { expandedLineProof: _proof, ...intent } = action;
    return intent;
  }
  if (action.type === "notes/create-user") {
    const {
      expandedLineProof: _proof,
      target: _target,
      fileKey: _fileKey,
      hunkIndex: _hunkIndex,
      ...intent
    } = action;
    return intent;
  }
  return action;
}

/** Parse one action envelope, then the action inside it. */
export function parseReviewActionEnvelope(value: unknown): ReviewParseResult<ReviewActionEnvelope> {
  const record = asRecord(value);
  const actor = parseReviewActor(record?.actor);
  if (
    !record ||
    !actor ||
    !hasExactKeys(
      record,
      keysWith(["protocolVersion", "generation", "actor", "action"], {
        expectedStateRevision: record.expectedStateRevision,
      }),
    ) ||
    record.protocolVersion !== HUNK_REVIEW_PROTOCOL_VERSION ||
    typeof record.generation !== "string" ||
    parseReviewGeneration(record.generation) === undefined ||
    (record.expectedStateRevision !== undefined && !isIndex(record.expectedStateRevision))
  ) {
    return INVALID;
  }
  const action = parseRemoteReviewIntent(record.action);
  if (!action.ok) return action;

  return {
    ok: true,
    value: omitAbsentFields<ReviewActionEnvelope>({
      protocolVersion: record.protocolVersion,
      generation: record.generation,
      expectedStateRevision: record.expectedStateRevision,
      actor,
      action: action.value,
    }),
  };
}

/** Parse one resource-read envelope; the request itself is core's parser (D5). */
export function parseReviewResourceReadEnvelope(
  value: unknown,
): ReviewParseResult<ReviewResourceReadEnvelope> {
  const record = asRecord(value);
  const actor = parseReviewActor(record?.actor);
  const request = parseReadReviewResourceRequest(record?.request);
  if (
    !record ||
    !actor ||
    !request ||
    !hasExactKeys(record, ["protocolVersion", "actor", "request"]) ||
    record.protocolVersion !== HUNK_REVIEW_PROTOCOL_VERSION
  ) {
    return INVALID;
  }
  return {
    ok: true,
    value: omitAbsentFields<ReviewResourceReadEnvelope>({
      protocolVersion: record.protocolVersion,
      actor,
      request,
    }),
  };
}

// -- Resource catalog transport ---------------------------------------------------------

/** The content type each resource kind is served as, so a parser cannot invent one. */
const RESOURCE_CONTENT_TYPE_BY_KIND: Record<ReviewResourceKind, string> = {
  "canonical-file": REVIEW_CANONICAL_FILE_CONTENT_TYPE,
  patch: REVIEW_PATCH_CONTENT_TYPE,
  source: REVIEW_SOURCE_CONTENT_TYPE,
  bytes: REVIEW_BYTES_CONTENT_TYPE,
};

/**
 * Parse one descriptor's measurement: a whole one, or none.
 *
 * A descriptor with half of one cannot be verified when read, so it is not a descriptor
 * this protocol carries.
 */
function parseResourceMeasurement(
  byteLength: unknown,
  digest: unknown,
): ReviewResourceMeasurementState | undefined {
  if (byteLength === undefined && digest === undefined) {
    return {};
  }
  return isIndex(byteLength) && isReviewSha256Digest(digest) ? { byteLength, digest } : undefined;
}

/**
 * Parse one resource descriptor as a mirror receives it.
 *
 * The id is parsed back into the address it was built from and checked against the kind
 * and side the descriptor claims, so a descriptor whose id and fields disagree is refused
 * rather than mirrored — a mirror that trusted either half alone would serve reads for a
 * resource nobody can produce. Digests are validated with the shared canonical-form check
 * rather than an inline pattern (D5).
 */
export function parseReviewResourceDescriptor(
  value: unknown,
): ReviewResourceDescriptor | undefined {
  const record = asRecord(value);
  if (
    !record ||
    !hasExactKeys(
      record,
      keysWith(["id", "generation", "fileKey", "kind", "contentType"], {
        byteLength: record.byteLength,
        digest: record.digest,
        side: record.side,
        sourceIdentity: record.sourceIdentity,
      }),
    )
  ) {
    return undefined;
  }

  const address = parseReviewResourceId(record.id);
  if (
    !address ||
    address.kind !== record.kind ||
    address.fileKey !== record.fileKey ||
    parseReviewGeneration(record.generation) === undefined ||
    record.contentType !== RESOURCE_CONTENT_TYPE_BY_KIND[address.kind]
  ) {
    return undefined;
  }
  const measurement = parseResourceMeasurement(record.byteLength, record.digest);
  // Sided kinds always parse to an address with a side, and the others never do.
  if (!measurement || record.side !== address.side) {
    return undefined;
  }

  const { kind, fileKey, side } = address;
  const { sourceIdentity } = record;
  // The id and generation were parsed from strings above.
  const base = {
    id: record.id as string,
    generation: record.generation as string,
    fileKey,
    ...measurement,
  };
  if (kind === "source") {
    return side && isIdentifier(sourceIdentity)
      ? { ...base, kind, contentType: REVIEW_SOURCE_CONTENT_TYPE, side, sourceIdentity }
      : undefined;
  }
  if (sourceIdentity !== undefined) {
    return undefined;
  }
  if (kind === "bytes") {
    return side && { ...base, kind, contentType: REVIEW_BYTES_CONTENT_TYPE, side };
  }
  return kind === "patch"
    ? { ...base, kind, contentType: REVIEW_PATCH_CONTENT_TYPE }
    : { ...base, kind, contentType: REVIEW_CANONICAL_FILE_CONTENT_TYPE };
}

/**
 * One producer's published resource catalog, as a mirror holds it.
 *
 * The generation is stated once for the catalog and repeated by every descriptor in it;
 * a descriptor from another generation is not part of this catalog and is refused.
 */
export interface ReviewResourceCatalog {
  generation: string;
  /**
   * Semantic file key by renderer-model id.
   *
   * Present because the session surface still addresses files by the renderer id it has
   * always used, while resources are addressed by the semantic key. Carrying the
   * correspondence is what lets a consumer of that file list ask for a file's patch
   * without guessing; it retires when the surface itself adopts semantic keys.
   */
  fileKeysByRuntimeId: Record<string, string>;
  resources: ReviewResourceDescriptor[];
}

/** Largest number of resources one catalog may declare. */
export const MAX_HUNK_REVIEW_CATALOG_RESOURCES = 15_000;

/** Parse one resource catalog, refusing any descriptor that is not of its generation. */
export function parseReviewResourceCatalog(value: unknown): ReviewResourceCatalog | undefined {
  const record = asRecord(value);
  if (
    !record ||
    !hasExactKeys(record, ["generation", "fileKeysByRuntimeId", "resources"]) ||
    parseReviewGeneration(record.generation) === undefined ||
    !Array.isArray(record.resources) ||
    record.resources.length > MAX_HUNK_REVIEW_CATALOG_RESOURCES
  ) {
    return undefined;
  }

  const resources = record.resources.map(parseReviewResourceDescriptor);
  if (
    resources.some(
      (resource) => resource === undefined || resource.generation !== record.generation,
    )
  ) {
    return undefined;
  }

  const fileKeys = asRecord(record.fileKeysByRuntimeId);
  // Every file offers at least a canonical form and a patch, so the resource count bounds
  // the file count. Deriving the bound rather than declaring a second file limit keeps the
  // two from drifting (D5).
  if (!fileKeys || Object.keys(fileKeys).length > record.resources.length) {
    return undefined;
  }
  if (
    Object.entries(fileKeys).some(
      ([runtimeId, fileKey]) => !isIdentifier(runtimeId) || !isIdentifier(fileKey),
    )
  ) {
    return undefined;
  }

  return {
    generation: record.generation as string,
    fileKeysByRuntimeId: fileKeys as Record<string, string>,
    resources: resources as ReviewResourceDescriptor[],
  };
}

/**
 * One producer's current publication position, as a mirror receives it.
 *
 * Exactly a `ReviewPublicationAddress`: the mirror's whole job is to order these through
 * `classifyReviewPublication`, and a second shape of "where the review is" would be a
 * second chance to compare them by a local rule (C1).
 */
export function parseReviewPublicationAddress(
  value: unknown,
): ReviewPublicationAddress | undefined {
  const record = asRecord(value);
  if (
    !record ||
    !hasExactKeys(record, ["generation", "stateRevision"]) ||
    parseReviewGeneration(record.generation) === undefined ||
    !isIndex(record.stateRevision)
  ) {
    return undefined;
  }
  return record as unknown as ReviewPublicationAddress;
}

/**
 * The scalar validators this module's parsers use, shared with the other browser-safe review
 * modules so they validate identifiers, indexes, lines, and optional-field shapes by one rule
 * (`docs/browser-review-seam-audit.md`, D5).
 */
export {
  isIdentifier as isReviewIdentifier,
  isIndex as isReviewIndex,
  isLineNumber as isReviewLineNumber,
  isSide as isReviewSide,
  keysWith as reviewKeysWith,
};
