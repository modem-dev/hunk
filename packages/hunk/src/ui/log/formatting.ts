import type { ExtensionVcsHistoryCommit } from "../../extension-api/types";

let dayFormatter: Intl.DateTimeFormat | undefined;

/**
 * Return the shared day-heading formatter, built on first use.
 *
 * Constructing an `Intl.DateTimeFormat` loads locale data, which costs several milliseconds; the
 * review surface imports this module on every launch but only history views format a day.
 */
function historyDayFormatter() {
  dayFormatter ??= new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  return dayFormatter;
}

/** Return a local-calendar key used to keep adjacent commits in the same day group. */
export function historyDayKey(authoredAt: string) {
  const date = new Date(authoredAt);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** Format one GitHub-style local-calendar heading for a commit day. */
export function formatHistoryDay(authoredAt: string) {
  return `Commits on ${historyDayFormatter().format(new Date(authoredAt))}`;
}

/** Resolve an offline account-like handle from provider-supplied commit identity. */
export function resolveHistoryAuthorLabel(commit: ExtensionVcsHistoryCommit) {
  const email = commit.authorEmail?.trim();
  if (email) {
    const github = email.match(/^(?:\d+\+)?([^@+]+)@users\.noreply\.github\.com$/i);
    if (github?.[1]) return github[1];
    const separator = email.indexOf("@");
    if (separator > 0) return email.slice(0, separator);
  }
  return commit.authorName;
}
