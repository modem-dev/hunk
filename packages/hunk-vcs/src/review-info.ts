/** Commit fields shared by provider history records and direct review metadata. */
export interface VcsReviewCommit {
  revisionId: string;
  displayId: string;
  subject: string;
  /** Commit message content after the subject, preserving paragraph breaks. */
  body?: string;
  authorName: string;
  authorEmail?: string;
  authoredAt: string;
}

/** Remove terminal controls and collapse one provider field to a display-safe line. */
function sanitizeReviewText(value: string) {
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Truncate one field without splitting Unicode code points or exceeding transport bytes. */
function truncateReviewText(value: string, maxBytes: number) {
  const encoder = new TextEncoder();
  let result = "";
  let bytes = 0;
  for (const character of sanitizeReviewText(value)) {
    const characterBytes = encoder.encode(character).byteLength;
    if (bytes + characterBytes > maxBytes) break;
    result += character;
    bytes += characterBytes;
  }
  return result;
}

/** Resolve the same offline account-like author label used by interactive history. */
export function vcsReviewAuthorLabel(commit: VcsReviewCommit) {
  const email = commit.authorEmail?.trim();
  if (email) {
    const github = email.match(/^(?:\d+\+)?([^@+]+)@users\.noreply\.github\.com$/i);
    if (github?.[1]) return github[1];
    const separator = email.indexOf("@");
    if (separator > 0) return email.slice(0, separator);
  }
  return commit.authorName;
}

const COMMIT_BODY_MAX_BYTES = 8 * 1024;
const COMMIT_BODY_TRUNCATION_MARKER = "\n…";

/**
 * Normalize a commit body into bounded display text that keeps its original line breaks.
 *
 * Tabs expand to spaces, other terminal controls are dropped, trailing whitespace and the
 * surrounding blank lines are trimmed, and an oversized body ends with an ellipsis line.
 * Returns undefined when nothing visible remains, so subject-only commits carry no body.
 */
export function commitReviewBody(body: string | undefined) {
  if (!body) return undefined;
  const lines = body
    .replace(/\r\n?/gu, "\n")
    .replaceAll("\t", "    ")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]+/gu, "")
    .split("\n")
    .map((line) => line.trimEnd());
  while (lines[0] === "") lines.shift();
  while (lines.at(-1) === "") lines.pop();
  const normalized = lines.join("\n");
  if (!normalized) return undefined;

  const encoder = new TextEncoder();
  if (encoder.encode(normalized).byteLength <= COMMIT_BODY_MAX_BYTES) return normalized;
  const budget = COMMIT_BODY_MAX_BYTES - encoder.encode(COMMIT_BODY_TRUNCATION_MARKER).byteLength;
  let result = "";
  let bytes = 0;
  for (const character of normalized) {
    const characterBytes = encoder.encode(character).byteLength;
    if (bytes + characterBytes > budget) break;
    result += character;
    bytes += characterBytes;
  }
  return `${result.trimEnd()}${COMMIT_BODY_TRUNCATION_MARKER}`;
}

/** Build bounded metadata for one directly reviewed commit. */
export function commitReviewInfo(provider: string, commit: VcsReviewCommit) {
  const authoredAt = Number.isNaN(Date.parse(commit.authoredAt)) ? undefined : commit.authoredAt;
  const body = commitReviewBody(commit.body);
  return {
    kind: "commit" as const,
    provider: truncateReviewText(provider, 256),
    title: truncateReviewText(commit.subject, 2 * 1024) || "(no commit message)",
    revision: truncateReviewText(commit.revisionId, 512),
    displayRevision: truncateReviewText(commit.displayId, 64),
    author: truncateReviewText(vcsReviewAuthorLabel(commit), 512) || "Unknown author",
    ...(authoredAt === undefined ? {} : { authoredAt }),
    ...(body === undefined ? {} : { body }),
  };
}

/** Build bounded newest-first metadata for one direct revision comparison. */
export function comparisonReviewInfo(
  provider: string,
  base: string,
  head: string,
  commits: readonly VcsReviewCommit[],
  commitCount?: number,
) {
  const rows = commits.slice(0, 8).map((commit) => ({
    title: truncateReviewText(commit.subject, 128) || "(no commit message)",
    author: truncateReviewText(vcsReviewAuthorLabel(commit), 64) || "Unknown author",
    ...(Number.isNaN(Date.parse(commit.authoredAt)) ? {} : { authoredAt: commit.authoredAt }),
    revision: truncateReviewText(commit.revisionId, 512),
    displayRevision: truncateReviewText(commit.displayId, 64),
  }));
  return {
    kind: "comparison" as const,
    provider: truncateReviewText(provider, 256),
    title:
      commitCount === undefined
        ? "Commit comparison"
        : `${commitCount} commit${commitCount === 1 ? "" : "s"}`,
    base: truncateReviewText(base, 512),
    head: truncateReviewText(head, 512),
    ...(commitCount === undefined ? {} : { commitCount }),
    ...(rows.length === 0 ? {} : { commits: rows }),
  };
}
