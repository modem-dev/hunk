import { createSessionBrokerProtocolParsers } from "@hunk/session-broker";
import { z } from "zod";
import { MAX_REVIEW_NOTE_BYTES } from "../../core/review/noteSize";
import { utf8ByteLength } from "../../core/review/validation";
import { parseSessionRegistration, parseSessionSnapshot } from "./wire";
import {
  HUNK_REVIEW_PROTOCOL_VERSION,
  parseReviewActionEnvelope,
  parseReviewResourceReadEnvelope,
} from "../reviewProtocol";
import type {
  HunkSessionCommandResult,
  HunkSessionInfo,
  HunkSessionServerMessage,
  HunkSessionState,
} from "../types";
import { HUNK_SESSION_DAEMON_VERSION } from "../protocol";
import { cliInputSchema, hasCommentChange, hunkCommandResultSchemas } from "../protocolSchemas";

const selectorFields = {
  sessionId: z.string().min(1).max(128).optional(),
  sessionPath: z.string().min(1).max(4096).optional(),
  repoRoot: z.string().min(1).max(4096).optional(),
  repoBoundary: z.string().min(1).max(4096).optional(),
};
const side = z.enum(["old", "new"]);
const positive = z.int().positive();
const nonnegative = z.int().nonnegative();
const optionalString = z.string().min(1).max(4096).optional();
/**
 * One comment text field, bounded like the snapshot's note text (`parseNoteText` in `wire.ts`).
 *
 * The session measures the whole note and names the limit it exceeded; this bound only keeps a
 * field no legal note could hold off the wire.
 */
const noteText = z
  .string()
  .min(1)
  .refine((value) => utf8ByteLength(value) <= MAX_REVIEW_NOTE_BYTES);

/** Require a brokered comment to name either one parent or one complete root anchor. */
function hasValidCommentTarget(input: {
  filePath?: string;
  hunkIndex?: number;
  side?: "old" | "new";
  line?: number;
  replyTo?: string;
}) {
  if (input.replyTo !== undefined) {
    return (
      input.filePath === undefined &&
      input.hunkIndex === undefined &&
      input.side === undefined &&
      input.line === undefined
    );
  }
  if (input.filePath === undefined) return false;
  // Preserve the existing hunk-first resolution when callers also send line fields.
  return input.hunkIndex !== undefined || (input.side !== undefined && input.line !== undefined);
}

const commentItem = z
  .strictObject({
    filePath: z.string().min(1).max(4096).optional(),
    hunkIndex: nonnegative.optional(),
    side: side.optional(),
    line: positive.optional(),
    replyTo: z.string().min(1).max(128).optional(),
    summary: noteText,
    rationale: noteText.optional(),
    markup: noteText.optional(),
    author: noteText.optional(),
  })
  .refine(hasValidCommentTarget, {
    message: "A comment must be either a reply or one explicitly anchored root note.",
  });

const commandInputs = {
  comment: z
    .strictObject({
      ...selectorFields,
      filePath: z.string().min(1).max(4096).optional(),
      hunkIndex: nonnegative.optional(),
      side: side.optional(),
      line: positive.optional(),
      replyTo: z.string().min(1).max(128).optional(),
      summary: noteText,
      rationale: noteText.optional(),
      markup: noteText.optional(),
      author: noteText.optional(),
      reveal: z.boolean().optional(),
    })
    .refine(hasValidCommentTarget, {
      message: "A comment must be either a reply or one explicitly anchored root note.",
    }),
  comment_batch: z.strictObject({
    ...selectorFields,
    comments: z.array(commentItem),
    revealMode: z.enum(["none", "first"]).optional(),
  }),
  navigate_to_hunk: z.strictObject({
    ...selectorFields,
    filePath: optionalString,
    hunkIndex: nonnegative.optional(),
    side: side.optional(),
    line: positive.optional(),
    commentDirection: z.enum(["next", "prev"]).optional(),
  }),
  reload_session: z.strictObject({
    ...selectorFields,
    nextInput: cliInputSchema,
    sourcePath: optionalString,
  }),
  edit_comment: z
    .strictObject({
      ...selectorFields,
      commentId: z.string().min(1).max(128),
      summary: optionalString,
      // Unlike a new comment's fields these may be empty, which clears the stored value.
      rationale: z.string().max(4096).optional(),
      markup: z.string().max(4096).optional(),
      author: z.string().max(4096).optional(),
    })
    .refine(hasCommentChange, { message: "A comment edit must change at least one field." }),
  remove_comment: z.strictObject({
    ...selectorFields,
    commentId: z.string().min(1).max(128),
  }),
  clear_comments: z.strictObject({
    ...selectorFields,
    filePath: optionalString,
    includeUser: z.boolean().optional(),
  }),
  read_review_resource: z
    .strictObject({
      ...selectorFields,
      protocolVersion: z.literal(HUNK_REVIEW_PROTOCOL_VERSION),
      actor: z.unknown(),
      request: z.unknown(),
    })
    .refine(
      ({ protocolVersion, actor, request }) =>
        parseReviewResourceReadEnvelope({ protocolVersion, actor, request }).ok,
    ),
  // No arguments: what a refresh reopens is the session's own input, never the caller's.
  refresh_review: z.strictObject({ ...selectorFields }),
  apply_review_action: z
    .strictObject({
      ...selectorFields,
      protocolVersion: z.literal(HUNK_REVIEW_PROTOCOL_VERSION),
      generation: z.string(),
      expectedStateRevision: nonnegative.optional(),
      actor: z.unknown(),
      action: z.unknown(),
    })
    .refine(
      ({ protocolVersion, generation, expectedStateRevision, actor, action }) =>
        parseReviewActionEnvelope({
          protocolVersion,
          generation,
          ...(expectedStateRevision === undefined ? {} : { expectedStateRevision }),
          actor,
          action,
        }).ok,
    ),
  highlight: z.strictObject({
    ...selectorFields,
    filePath: z.string().min(1).max(4096),
    side,
    line: positive,
    start: nonnegative,
    end: positive,
    tone: z.enum(["match", "current", "info", "warning", "error", "dim"]).optional(),
    reveal: z.boolean().optional(),
  }),
  clear_highlights: z.strictObject({
    ...selectorFields,
    filePath: optionalString,
  }),
  open_review: z.strictObject({ ...selectorFields, open: z.boolean() }),
} as const;

const failure = z.strictObject({
  ok: z.literal(false),
  code: z.enum([
    "unknown-resource",
    "resource-unavailable",
    "resource-too-large",
    "resource-integrity",
    "invalid-range",
    "stale-generation",
    "invalid-request",
    "file-not-found",
    "hunk-not-found",
    "gap-not-found",
    "draft-missing",
    "draft-active",
    "draft-mode-mismatch",
    "note-not-found",
    "note-not-editable",
    "note-has-replies",
    "note-id-conflict",
    "invalid-note-parent",
    "blank-note",
    "note-too-large",
    "too-many-notes",
    "missing-fact",
    "selection-is-local",
    "draft-is-local",
  ]),
  message: z.string(),
  currentGeneration: z.string(),
});
const results = {
  comment: hunkCommandResultSchemas.comment,
  comment_batch: hunkCommandResultSchemas.comment_batch,
  navigate_to_hunk: hunkCommandResultSchemas.navigate_to_hunk,
  reload_session: hunkCommandResultSchemas.reload_session,
  edit_comment: hunkCommandResultSchemas.edit_comment,
  remove_comment: hunkCommandResultSchemas.remove_comment,
  clear_comments: hunkCommandResultSchemas.clear_comments,
  read_review_resource: z.union([
    failure,
    z.strictObject({
      ok: z.literal(true),
      chunk: z.strictObject({
        generation: z.string(),
        resourceId: z.string(),
        offset: nonnegative,
        byteLength: nonnegative,
        encoding: z.literal("base64"),
        data: z.string(),
        contentDigest: z.string(),
        contentSize: nonnegative,
        eof: z.boolean(),
      }),
    }),
  ]),
  refresh_review: z.union([
    z.strictObject({
      ok: z.literal(false),
      code: z.enum(["refresh-unavailable", "refresh-failed"]),
      message: z.string(),
    }),
    z.strictObject({ ok: z.literal(true), generation: z.string(), stateRevision: nonnegative }),
  ]),
  apply_review_action: z.union([
    failure,
    z.strictObject({
      ok: z.literal(true),
      generation: z.string(),
      stateRevision: nonnegative,
    }),
  ]),
  highlight: hunkCommandResultSchemas.highlight,
  clear_highlights: hunkCommandResultSchemas.clear_highlights,
  open_review: hunkCommandResultSchemas.open_review,
} as const;

/** Parse with one strict Hunk schema while keeping Zod diagnostics inside the app boundary. */
function schemaParser(schema: z.ZodType) {
  return (value: unknown): unknown | null => {
    const parsed = schema.safeParse(value);
    return parsed.success ? parsed.data : null;
  };
}

/** Fixed Hunk app parser registry shared by the daemon and every producer connection. */
export const hunkSessionProtocolParsers = createSessionBrokerProtocolParsers<
  HunkSessionInfo,
  HunkSessionState,
  HunkSessionServerMessage,
  HunkSessionCommandResult
>({
  appRevision: HUNK_SESSION_DAEMON_VERSION,
  features: [],
  parseRegistration: parseSessionRegistration,
  parseSnapshot: parseSessionSnapshot,
  commands: (Object.keys(commandInputs) as Array<keyof typeof commandInputs>).map((command) => ({
    command,
    version: HUNK_REVIEW_PROTOCOL_VERSION,
    parseInput: schemaParser(commandInputs[command]),
    parseResult: (value: unknown): HunkSessionCommandResult | null => {
      const parsed = results[command].safeParse(value);
      return parsed.success ? (parsed.data as HunkSessionCommandResult) : null;
    },
  })),
});
