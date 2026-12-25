/** @jsxImportSource react */
/**
 * Shows what the review is of, above the summary strip: a pull request, a commit, or a
 * comparison, from the descriptor the terminal's review-info pane shows too.
 *
 * A pull request shows its state, number, and title, which links to its page, then its author,
 * repository, and branches. A commit shows its title, author, age, and a short revision that
 * copies the full one. A comparison shows its refs and its commits: up to two directly, more
 * behind a button, since the list would push the diff down. A review whose source described
 * nothing (a working tree, a plain patch) has no header and gives up no room.
 *
 * Every string is provider or repository text, so all of it is drawn through `RevealedText`.
 * The link's address was checked to be HTTPS, without credentials, when the shared state was
 * parsed.
 */
import { useEffect, useId, useState } from "react";
import { revealReviewHiddenText } from "../../core/review/hiddenText";
import {
  formatReviewRelativeTime,
  reviewInfoDisplayRevision,
  reviewInfoState,
  type ReviewInfoStateKind,
} from "../../core/review/reviewInfo";
import type {
  ExtensionComparisonCommitDescriptor,
  ExtensionReviewDescriptor,
} from "../../extension-api/types";
import { useCopyFeedback } from "../app/ReviewControls";
import { RevealedText } from "../format/RevealedText";
import { Icon } from "../icons/Icon";

const STATE_LABELS: Record<ReviewInfoStateKind, string> = {
  draft: "Draft",
  open: "Open",
  closed: "Closed",
  merged: "Merged",
};

/** The most commits a comparison lists without being asked. */
const INLINE_COMMITS = 2;

/** How often ages are brought up to date. */
const AGE_REFRESH_MS = 60_000;

/** Shorten a ref that is a whole object id; a branch or tag name stays as it is. */
function shortRef(ref: string) {
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(ref) ? ref.slice(0, 8) : ref;
}

/** The time of this render, rendering again each minute so ages stay true on an open page. */
function useMinuteClock() {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((count) => count + 1), AGE_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  return Date.now();
}

/** How long ago a commit was authored, with the exact time as its tooltip. */
function Age({ authoredAt, now }: { authoredAt: string; now: number }) {
  return (
    <time dateTime={authoredAt} title={new Date(authoredAt).toLocaleString()}>
      {formatReviewRelativeTime(authoredAt, now)}
    </time>
  );
}

/** A short revision that copies the full one and says how that went. */
function Revision({ revision, displayed }: { revision: string; displayed: string }) {
  const { copied, copyLabel, copy } = useCopyFeedback(async () => {
    try {
      await navigator.clipboard.writeText(revision);
      return true;
    } catch {
      return false;
    }
  }, "Copy revision");
  return (
    <button
      type="button"
      className="review-info-revision"
      data-testid="review-info-revision"
      title={`Copy ${revealReviewHiddenText(revision)}`}
      onClick={copy}
    >
      <code>
        <RevealedText text={displayed} />
      </code>
      <Icon
        name={copied === "copied" ? "check" : copied === "failed" ? "cross" : "copy"}
        size={13}
      />
      <span className={copied === "idle" ? "visually-hidden" : "copy-feedback"} aria-live="polite">
        {copyLabel}
      </span>
    </button>
  );
}

/** The refs a review joins, target first, as `base ← head`. */
function Refs({ base, head }: { base?: string; head?: string }) {
  if (!base || !head) return null;
  return (
    <span
      className="review-info-refs"
      title={`${revealReviewHiddenText(base)} ← ${revealReviewHiddenText(head)}`}
    >
      <code>
        <RevealedText text={shortRef(base)} />
      </code>{" "}
      <span aria-hidden="true">←</span>
      <span className="visually-hidden">from</span>{" "}
      <code>
        <RevealedText text={shortRef(head)} />
      </code>
    </span>
  );
}

/** The commits a comparison carries, newest first, and how many it left out. */
function CommitList({
  id,
  commits,
  total,
  now,
}: {
  id: string;
  commits: readonly ExtensionComparisonCommitDescriptor[];
  total: number;
  now: number;
}) {
  const omitted = total - commits.length;
  return (
    <ul id={id} className="review-info-commits" aria-label="Commits, newest first">
      {commits.map((commit) => (
        <li key={commit.revision}>
          <span className="review-info-commit-title" title={revealReviewHiddenText(commit.title)}>
            <RevealedText text={commit.title} />
          </span>
          <span className="review-info-commit-meta">
            {commit.author ? <RevealedText text={commit.author} /> : null}
            {commit.author && commit.authoredAt ? " · " : null}
            {commit.authoredAt ? <Age authoredAt={commit.authoredAt} now={now} /> : null}
          </span>
          <Revision revision={commit.revision} displayed={commit.displayRevision} />
        </li>
      ))}
      {omitted > 0 ? <li>{`${omitted} more ${omitted === 1 ? "commit" : "commits"}`}</li> : null}
    </ul>
  );
}

/** The header for one described review. */
export function ReviewInfo({ review }: { review: ExtensionReviewDescriptor }) {
  const now = useMinuteClock();
  const commitsId = useId();
  const [commitsOpen, setCommitsOpen] = useState(false);
  const state = review.kind === "change-request" ? reviewInfoState(review) : undefined;
  const commits = review.kind === "comparison" ? (review.commits ?? []) : [];
  const collapsible = commits.length > INLINE_COMMITS;

  const title = (
    <>
      <RevealedText text={review.title} />
      {review.kind === "change-request" ? (
        <span className="review-info-id">
          {" "}
          <RevealedText text={review.id} />
        </span>
      ) : null}
    </>
  );

  return (
    <section className="review-info" aria-label="About this review" data-testid="review-info">
      <div className="review-info-heading">
        {state ? (
          <span className="review-info-state" data-state={state}>
            {STATE_LABELS[state]}
          </span>
        ) : null}
        <h2 className="review-info-title" title={revealReviewHiddenText(review.title)}>
          {review.url ? (
            <a href={review.url} target="_blank" rel="noopener noreferrer">
              {title}
              <span className="visually-hidden">
                {` (opens ${revealReviewHiddenText(review.provider)} in a new tab)`}
              </span>
            </a>
          ) : (
            title
          )}
        </h2>
      </div>
      <div className="review-info-facts">
        {review.kind !== "comparison" && review.author ? (
          <span>
            <RevealedText text={review.author} />
          </span>
        ) : null}
        {review.kind === "change-request" && review.repository ? (
          <span>
            <RevealedText text={review.repository} />
          </span>
        ) : null}
        {review.kind === "commit" ? (
          <>
            {review.authoredAt ? <Age authoredAt={review.authoredAt} now={now} /> : null}
            <Revision revision={review.revision} displayed={reviewInfoDisplayRevision(review)} />
          </>
        ) : (
          <Refs base={review.base} head={review.head} />
        )}
        {collapsible ? (
          <button
            type="button"
            className="review-info-toggle"
            aria-expanded={commitsOpen}
            aria-controls={commitsOpen ? commitsId : undefined}
            onClick={() => setCommitsOpen((open) => !open)}
          >
            <Icon name={commitsOpen ? "chevron-down" : "chevron-right"} size={12} />
            {commitsOpen ? "Hide commits" : "Show commits"}
          </button>
        ) : null}
      </div>
      {commits.length > 0 && (!collapsible || commitsOpen) ? (
        <CommitList
          id={commitsId}
          commits={commits}
          total={(review.kind === "comparison" ? review.commitCount : undefined) ?? commits.length}
          now={now}
        />
      ) : null}
    </section>
  );
}
