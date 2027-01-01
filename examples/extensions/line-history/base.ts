import type { ExtensionReviewDescriptor } from "hunkdiff/extension";

/** A revision that may hold the review's old side, before its content has been checked. */
export type BaseCandidate =
  | { kind: "revision"; revision: string }
  | { kind: "merge-base"; left: string; right: string };

export interface ReviewSource {
  /** Repository root for Git reviews; a descriptive label for patch and file reviews. */
  sourceLabel: string;
  title: string;
  review: ExtensionReviewDescriptor | null;
}

/** Splits the range Hunk prints in a Git review title. */
function rangeCandidate(range: string): BaseCandidate {
  const symmetric = range.indexOf("...");
  if (symmetric !== -1) {
    return {
      kind: "merge-base",
      left: range.slice(0, symmetric) || "HEAD",
      right: range.slice(symmetric + 3) || "HEAD",
    };
  }
  const direct = range.indexOf("..");
  return {
    kind: "revision",
    revision: direct === -1 ? range : range.slice(0, direct) || "HEAD",
  };
}

/** Reads the old-side revision implied by Hunk's title for an ordinary Git review. */
function titleCandidate(title: string, sourceLabel: string): BaseCandidate | null {
  const repoName = sourceLabel.split(/[\\/]/u).findLast(Boolean);
  if (!repoName || !title.startsWith(`${repoName} `)) return null;

  const subject = title.slice(repoName.length + 1);
  if (subject === "working tree" || subject === "staged changes") {
    return { kind: "revision", revision: "HEAD" };
  }
  if (subject === "stash") return { kind: "revision", revision: "stash@{0}^1" };
  const revision = /^(?:show|stash) (.+)$/u.exec(subject);
  return revision ? { kind: "revision", revision: `${revision[1]}^1` } : rangeCandidate(subject);
}

/**
 * Orders the revisions worth checking for a review's old side.
 *
 * The extension API does not report the comparison itself, so these are guesses. The caller must
 * accept one only when its blob matches the blob id recorded in the patch.
 */
export function baseCandidates({ sourceLabel, title, review }: ReviewSource): BaseCandidate[] {
  const candidates: BaseCandidate[] = [];

  if (review?.kind === "commit") {
    candidates.push({ kind: "revision", revision: `${review.revision}^1` });
  } else if (review?.base) {
    candidates.push({ kind: "revision", revision: review.base });
    if (review.kind === "change-request") {
      candidates.push({ kind: "revision", revision: `origin/${review.base}` });
    }
  }

  const fromTitle = titleCandidate(title, sourceLabel);
  if (fromTitle) candidates.push(fromTitle);
  candidates.push({ kind: "revision", revision: "HEAD" });

  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = JSON.stringify(candidate);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
