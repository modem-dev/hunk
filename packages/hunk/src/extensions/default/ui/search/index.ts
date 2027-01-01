/**
 * Registers Hunk's bundled `less`-style content search on `/`, `n`, and `N`.
 *
 * `/` opens the status-line prompt; Enter jumps to the next match of the typed text, and
 * `n` / `N` repeat it in either direction, wrapping. The status row then reports where the
 * review landed, and a registered line highlighter marks every match inside the diff with the
 * landed line as the one `"current"` mark. Every occurrence is its own stop, including several on
 * one line, in on-screen order for the resolved layout, so a press never scrolls upward except on
 * a wrap. The jump itself is `revealLine` on the matching line so a hit deep inside a tall hunk
 * lands on the match rather than the hunk's anchor.
 *
 * The session is process-wide (bundled factories run once), so each command hands it the
 * visible files from `ctx.selection.files`; nothing here shadows the changeset or closes over a
 * review. Marks are a pure derivation of the session's query and current target, so every path
 * that changes either asks the host to re-derive through `ctx.highlights.refresh`.
 */
import type {
  ExtensionCommandContext,
  ExtensionReviewNavigation,
  ExtensionReviewSelection,
} from "../../../../extension-api/types";
import type { ExtensionFactory } from "../../../types";
import type { ReviewSearchDirection, ReviewSearchTarget } from "../../../../core/review/search";
import {
  createSearchSession,
  formatOutcomeSpans,
  type SearchOutcome,
  type SearchPosition,
  type SearchSession,
} from "./session";

export const BUNDLED_SEARCH_HIGHLIGHTER_ID = "search.matches";
export const BUNDLED_SEARCH_STATUS_ITEM_ID = "search.status";
export const BUNDLED_SEARCH_FIND_COMMAND_ID = "search.find";
export const BUNDLED_SEARCH_NEXT_COMMAND_ID = "search.next";
export const BUNDLED_SEARCH_PREVIOUS_COMMAND_ID = "search.previous";

/** Where the review is pointing, as the search compares positions. */
function positionOf(selection: ExtensionReviewSelection): SearchPosition {
  return {
    fileId: selection.file?.id ?? null,
    hunkIndex: selection.hunkIndex,
    currentLine: selection.currentLine,
  };
}

/**
 * Jump to one target: the exact line when the patch numbered it, else the hunk.
 *
 * `revealLine` itself degrades to the containing hunk when the review draws no row for the
 * line, so the fallback here is only for a match the patch never numbered at all.
 */
function performNavigation(navigation: ExtensionReviewNavigation, target: ReviewSearchTarget) {
  if (target.line.lineNumber === null) {
    navigation.selectHunk(target.fileId, target.hunkIndex);
    return;
  }

  navigation.revealLine(target.fileId, target.line.side, target.line.lineNumber);
}

/** Apply one outcome: navigate on a hit and report on the status row. */
function deliver(ctx: ExtensionCommandContext, outcome: SearchOutcome) {
  if (outcome.kind === "moved") {
    performNavigation(ctx.navigation, outcome.target);
  }
  ctx.statusLine.set({
    id: BUNDLED_SEARCH_STATUS_ITEM_ID,
    spans: formatOutcomeSpans(outcome),
    priority: 1,
  });
}

/**
 * Step to the next match and re-derive only the marks that step changed.
 *
 * A repeat keeps the query, so no file's matches move: only the file losing the `"current"` mark
 * and the one gaining it need new marks, however many files the review has. A different file list
 * may carry marks from before the query last changed, because every review in this process shares
 * the session, so its files are all re-derived.
 */
function repeatSearch(
  ctx: ExtensionCommandContext,
  session: SearchSession,
  direction: ReviewSearchDirection,
) {
  const { files, layout } = ctx.selection;
  const sameFiles = session.searched(files);
  const previousFileId = session.currentFileId;
  const outcome = session.repeat(direction, files, positionOf(ctx.selection), layout);
  deliver(ctx, outcome);
  if (!sameFiles) {
    ctx.highlights.refresh(BUNDLED_SEARCH_HIGHLIGHTER_ID);
    return;
  }
  for (const fileId of new Set([previousFileId, session.currentFileId])) {
    if (fileId !== null) ctx.highlights.refresh(BUNDLED_SEARCH_HIGHLIGHTER_ID, { fileId });
  }
}

const registerBundledSearch: ExtensionFactory = (hunk) => {
  const session = createSearchSession({ mode: "literal" });

  hunk.registerLineHighlighter({
    id: BUNDLED_SEARCH_HIGHLIGHTER_ID,
    highlight: ({ file }) => session.marksFor(file),
  });

  hunk.registerCommand(
    { id: BUNDLED_SEARCH_FIND_COMMAND_ID, title: "Search diff content", key: "/" },
    async (ctx) => {
      // The prompt reopens on the last query so Enter repeats it and Escape clears it first.
      const query = await ctx.prompts.line({
        prefix: "/",
        placeholder: "search diff",
        initial: session.query ?? "",
      });
      if (query === null) {
        return;
      }

      if (query.trim().length === 0) {
        // Submitting an emptied prompt is the way out of a search: marks and the
        // status item go with the query rather than reserving the row forever.
        session.clear();
        ctx.highlights.refresh(BUNDLED_SEARCH_HIGHLIGHTER_ID);
        ctx.statusLine.clear(BUNDLED_SEARCH_STATUS_ITEM_ID);
        return;
      }

      // The selection is frozen at `/`, so the search starts from where it was pressed.
      deliver(
        ctx,
        session.search(query, ctx.selection.files, positionOf(ctx.selection), ctx.selection.layout),
      );
      // A new query changes every file's matches.
      ctx.highlights.refresh(BUNDLED_SEARCH_HIGHLIGHTER_ID);
    },
  );

  hunk.registerCommand(
    { id: BUNDLED_SEARCH_NEXT_COMMAND_ID, title: "Next search match", key: "n" },
    (ctx) => repeatSearch(ctx, session, "forward"),
  );

  hunk.registerCommand(
    { id: BUNDLED_SEARCH_PREVIOUS_COMMAND_ID, title: "Previous search match", key: "N" },
    (ctx) => repeatSearch(ctx, session, "backward"),
  );
};

export default registerBundledSearch;
