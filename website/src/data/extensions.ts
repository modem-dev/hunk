/**
 * Curated seed for the hunk.dev extension directory.
 *
 * Every entry is a public repository tagged `hunk-extension` on GitHub. The
 * list is hand-maintained while the directory is a preview; the shape below is
 * what an indexer reading the topic would produce, so replacing the literal
 * with generated data is the only change that step needs. Static facts
 * (summary, categories, manifest values) live here so the page renders without
 * a network call; volatile facts (stars, dates) are fetched at build time and
 * simply omitted when the fetch fails.
 */

/** GitHub topic an author adds to be listed. */
export const HUNK_EXTENSION_TOPIC = "hunk-extension";

/**
 * What an extension registers, in the words the docs use for those surfaces.
 *
 * Derived by hand from each extension's entry file today, and declarable by
 * authors later; either way the category names have to stay the ones the
 * authoring guide uses, because they are how a reader maps a listing onto a
 * docs page — and, once the directory is long, the filter they browse by.
 */
export type ExtensionCategory =
  | "Pane"
  | "Theme"
  | "Command"
  | "Keyboard mode"
  | "Line highlighter"
  | "File view"
  | "VCS backend"
  | "Changeset transform"
  | "Language";

/** One directory listing, before build-time repository metadata is merged in. */
export interface ExtensionListing {
  /** `owner/name`, the argument `hunk extension install` takes. */
  repo: string;
  /** Full Git commit for both source inspection and installation, when pinned. */
  commit?: string;
  /** Extension id Hunk derives from the repository name when installed. */
  name: string;
  /** One curated line. Repository descriptions drift and get noisy. */
  summary: string;
  /** Surfaces it registers. */
  categories: readonly ExtensionCategory[];
  /** Manifest `version`, so a card can say what installing gets you. */
  version: string;
  /** `hunk.apiVersion` from its manifest: the Hunk surface it needs. */
  apiVersion: number;
}

/** Repository facts fetched at build time, absent when GitHub is unreachable. */
export interface ExtensionActivity {
  stars?: number;
  pushedAt?: string;
  createdAt?: string;
}

/** One listing as the page renders it. */
export type ExtensionEntry = ExtensionListing & ExtensionActivity;

/**
 * The listed extensions.
 *
 * Order here is only the fallback the page sorts away from, so it stays
 * alphabetical by repository with Hunk's own extension first; readers reorder
 * it with the sort control.
 */
export const EXTENSION_CATALOG: readonly ExtensionListing[] = [
  {
    repo: "modem-dev/hunk-hg",
    name: "hunk-hg",
    summary:
      "Adds Mercurial support, so Hunk reviews an hg working copy the way it reviews a Git one.",
    categories: ["VCS backend"],
    version: "0.1.0",
    apiVersion: 4,
  },
  {
    repo: "modem-dev/hunk-lens",
    name: "hunk-lens",
    summary: "Keeps the current split-diff line in view, and paints its context beside the review.",
    categories: ["Pane", "Command"],
    version: "0.1.0",
    apiVersion: 4,
  },
  {
    repo: "astwys/hunk-adaptive-theme",
    name: "hunk-adaptive-theme",
    summary: "Picks a Hunk theme to match your terminal background at startup.",
    categories: ["Theme"],
    version: "0.1.0",
    apiVersion: 6,
  },
  {
    repo: "astwys/hunk-diff-context",
    name: "hunk-diff-context",
    summary:
      "Pins the selected file's complete diff in a sidebar pane, so it stays visible beside the review.",
    categories: ["Pane", "Command"],
    version: "0.1.0",
    apiVersion: 6,
  },
  {
    repo: "astwys/hunk-exclude-files",
    name: "hunk-exclude-files",
    summary: "Hides files matching configured glob rules from the review stream.",
    categories: ["Changeset transform"],
    version: "0.1.0",
    apiVersion: 6,
  },
  {
    repo: "astwys/hunk-file-order",
    name: "hunk-file-order",
    summary: "Chooses the file order in Hunk reviews, including Lazygit's mixed order.",
    categories: ["Changeset transform"],
    version: "0.1.0",
    apiVersion: 6,
  },
  {
    repo: "babhishek21/hunk-goodies",
    name: "hunk-goodies",
    summary:
      "Marks files as viewed, folds them away, stages files and hunks, and syncs viewed marks with GitHub pull requests.",
    categories: ["Pane", "File view", "Command"],
    version: "0.1.1",
    apiVersion: 32,
  },
  {
    repo: "bottercode/hunk-semantic-search",
    commit: "401b67b35943ca4e0229e2e7a33449cbcd375df5",
    name: "hunk-semantic-search",
    summary:
      "Searches a review by meaning: ask a question and jump to the hunks that answer it, using a local Ollama embedding model.",
    categories: ["Command", "Line highlighter"],
    version: "0.1.0",
    apiVersion: 27,
  },
  {
    repo: "bottercode/hunk-why",
    name: "hunk-why",
    summary:
      "Adds a `why` command that opens the working-tree review with notes explaining why Claude Code wrote each hunk, read from its local transcripts.",
    categories: ["Command"],
    version: "0.1.0",
    apiVersion: 10,
  },
  {
    repo: "brettinternet/hunk-guide",
    name: "hunk-guide",
    summary:
      "Walks a changeset as a guided tour of ordered sections in a pane, with exact-line navigation and review progress kept per session.",
    categories: ["Pane", "Command"],
    version: "0.1.0",
    apiVersion: 30,
  },
  {
    repo: "danmestas/hunk-fossil",
    commit: "95d495b56f1599beeff9fda2cca33c2286a6a6aa",
    name: "hunk-fossil",
    summary:
      "Adds Fossil and zit support, so hunk diff and hunk show work inside a checkout of either.",
    categories: ["VCS backend"],
    version: "0.1.0",
    apiVersion: 1,
  },
  {
    repo: "dorshinar/hunk-checkpoint",
    name: "hunk-checkpoint",
    summary:
      "Runs incremental review rounds: checkpoint the working tree when a review is done, then diff only what the agent changed since.",
    categories: ["Command"],
    version: "0.1.0",
    apiVersion: 28,
  },
  {
    repo: "evantravers/hunk-mark-as-reviewed",
    name: "hunk-mark-as-reviewed",
    summary:
      "Marks hunks and files as reviewed, tracks progress in a review pane, and can hide what you've finished.",
    categories: ["Pane", "Command", "Line highlighter", "Changeset transform"],
    version: "0.1.0",
    apiVersion: 8,
  },
  {
    repo: "evantravers/hunk-notes-to-markdown",
    name: "hunk-notes-to-markdown",
    summary: "Yanks every review note into the clipboard as formatted Markdown with one key (Y).",
    categories: ["Command"],
    version: "0.1.0",
    apiVersion: 6,
  },
  {
    repo: "gentilfp/hunk-codeowners",
    name: "hunk-codeowners",
    summary: "Shows CODEOWNERS context for the current changeset and selected file.",
    categories: ["Pane", "Command"],
    version: "0.1.0",
    apiVersion: 6,
  },
  {
    repo: "GopinathMR/hunk-workspace",
    name: "hunk-workspace",
    summary:
      "Reviews every changed repo in a folder of git repos as one changeset, with a Repos pane to jump or scope between them.",
    categories: ["VCS backend", "Pane", "Command"],
    version: "0.1.0",
    apiVersion: 31,
  },
  {
    repo: "jacegodk/hunk-viewed",
    name: "hunk-viewed",
    summary:
      "GitLab-style viewed marks: fold viewed files, browse one at a time, and skip what's already reviewed, with marks kept between runs.",
    categories: ["Pane", "File view", "Command", "Keyboard mode"],
    version: "0.1.0",
    apiVersion: 16,
  },
  {
    repo: "JoseanAyala/hunk-glab-review",
    name: "hunk-glab-review",
    summary:
      "Turns Hunk into a GitLab review client: browse merge request threads, leave notes, then submit them as a Comment or Approve review.",
    categories: ["Pane", "Command"],
    version: "0.1.0",
    apiVersion: 6,
  },
  {
    repo: "joshedler/hunk-git-lite",
    name: "hunk-git-lite",
    summary:
      "Adds a git status pane with stage/unstage commands, so you can act on a review without leaving it.",
    categories: ["Pane", "Command"],
    version: "0.1.0",
    apiVersion: 6,
  },
  {
    repo: "LandonSchropp/hunk-backup",
    name: "hunk-backup",
    summary:
      "Saves every review's comments as you write them, so closing Hunk never loses them, and lists and shows the backups with `hunk backup`.",
    categories: ["Command"],
    version: "0.1.0",
    apiVersion: 25,
  },
  {
    repo: "LandonSchropp/hunk-verdict",
    name: "hunk-verdict",
    summary:
      "Approves, denies, or comments on a diff from inside Hunk, and hands the decision to a listening agent.",
    categories: ["Pane", "Keyboard mode", "Command"],
    version: "0.3.0",
    apiVersion: 25,
  },
  {
    repo: "mcuste/hunk-markdown-preview",
    name: "hunk-markdown-preview",
    summary:
      "Opens working-tree Markdown in a browser preview and keeps it synchronized with Hunk refreshes.",
    categories: ["Command"],
    version: "1.0.0",
    apiVersion: 33,
  },
  {
    repo: "mcuste/hunk-stage",
    name: "hunk-stage",
    summary:
      "Stages individual Git hunks, composes commits, and opens Lazygit without leaving the terminal.",
    categories: ["Pane", "Command"],
    version: "1.0.0",
    apiVersion: 33,
  },
  {
    repo: "meldron/hunk-mark-read",
    name: "hunk-mark-read",
    summary:
      "Marks files as read, dims what you've reviewed, and jumps to the next unread file, with marks kept between runs.",
    categories: ["Pane", "Command", "Line highlighter"],
    version: "0.1.0",
    apiVersion: 28,
  },
  {
    repo: "mikeclarke/hunk-reviewed",
    commit: "622743cd970f521126979ff03738f8f30cf6987874aef5d666a165d8198beb7c",
    name: "hunk-reviewed",
    summary: "Tracks reviewed files and hunks across sessions and rebases.",
    categories: ["Pane", "Command", "Line highlighter"],
    version: "0.1.0",
    apiVersion: 27,
  },
  {
    repo: "mikeclarke/hunk-tutor",
    name: "hunk-tutor",
    summary: "An interactive tour of Hunk, taught inside a practice review.",
    categories: ["Pane", "Theme", "Line highlighter", "Command", "VCS backend"],
    version: "0.1.0",
    apiVersion: 5,
  },
  {
    repo: "morinokami/hunk-triage",
    name: "hunk-triage",
    summary:
      "Classifies changed files with TypeSafe's Jev and regroups the file pane by review priority, from core changes down to generated and unclassified.",
    categories: ["Pane", "Changeset transform"],
    version: "0.1.0",
    apiVersion: 25,
  },
  {
    repo: "muzomer/hunk-commit",
    name: "hunk-commit",
    summary:
      "Marks hunks while you review, then stages, commits, or folds them into an earlier commit — in git or Jujutsu, leaving files on disk untouched.",
    categories: ["Command", "Line highlighter"],
    version: "0.1.0",
    apiVersion: 8,
  },
  {
    repo: "phl28/hunk-gh-review",
    name: "hunk-gh-review",
    summary:
      "Turns Hunk into a GitHub review client: browse and reply to PR threads, then submit notes as a review.",
    categories: ["Pane", "Keyboard mode", "Command"],
    version: "0.1.0",
    apiVersion: 6,
  },
  {
    repo: "prepin/hunk-sort-by-path",
    name: "hunk-sort-by-path",
    summary: "Sorts every file in the review by path, untracked files included, in one list.",
    categories: ["Changeset transform"],
    version: "0.1.0",
    apiVersion: 6,
  },
  {
    repo: "rschoch/hunk-compact-filenav",
    name: "hunk-compact-filenav",
    summary:
      "A smart alternative files pane for Hunk that shows compact file paths, useful when viewing deeply nested file and package structures.",
    categories: ["Pane", "Command"],
    version: "0.1.0",
    apiVersion: 16,
  },
  {
    repo: "RubenFricke/hunk-glab",
    name: "hunk-glab",
    summary:
      "Reviews GitLab merge requests, commits and comparisons in Hunk from the command line, the way hunk gh reviews GitHub pull requests.",
    categories: ["Command"],
    version: "0.1.0",
    apiVersion: 31,
  },
  {
    repo: "RubenFricke/hunk-viewed",
    name: "hunk-viewed",
    summary:
      "GitHub-style viewed marks: press x to mark a hunk viewed, X for the whole file, fold what you have seen, and see progress toward what is left.",
    categories: ["File view", "Line highlighter", "Command"],
    version: "0.3.1",
    apiVersion: 31,
  },
  {
    repo: "rupakhetibinit/hunk-review-comments-extension",
    name: "hunk-review-comments-extension",
    summary:
      "Tracks review notes as open, resolved, or disputed comments an agent works through from the CLI, with a status pane and line marks.",
    categories: ["Pane", "Command", "Line highlighter"],
    version: "0.1.2",
    apiVersion: 33,
  },
  {
    repo: "sadick254/hunk-commit-log",
    name: "hunk-commit-log",
    summary:
      "Reviews a branch commit by commit: the series beside the diff, the message above it, and keys to step between them.",
    categories: ["Pane", "Command", "Changeset transform"],
    version: "0.1.0",
    apiVersion: 6,
  },
  {
    repo: "siargenius/hunk-review-sidebar",
    name: "hunk-review-sidebar",
    summary:
      "Combines file review progress and compact note threads in one pane, with latest-reply authors and colored change metadata. Fork of evantravers/hunk-mark-as-reviewed.",
    categories: ["Pane", "Command", "Line highlighter", "Changeset transform"],
    version: "0.3.0",
    apiVersion: 32,
  },
  {
    repo: "TreeHappy/hunkydory",
    name: "hunkydory",
    summary:
      "Exports a review's diffs and notes to Markdown and JSON, and re-imports comments from an export into a live session.",
    categories: ["Command"],
    version: "0.1.0",
    apiVersion: 1,
  },
  {
    repo: "tverlaan/hunk-branch-toggle",
    name: "hunk-branch-toggle",
    summary:
      "Toggles a review between all uncommitted changes and the full branch diff against a chosen base branch.",
    categories: ["Command"],
    version: "0.1.0",
    apiVersion: 26,
  },
  {
    repo: "victor-software-house/hunk-history",
    name: "hunk-history",
    summary:
      "Browses live Git history in Files/History tabs, with immediate commit review, double-click ranges, and staged or unstaged comparisons.",
    categories: ["Pane", "Command", "Changeset transform"],
    version: "0.0.4",
    apiVersion: 16,
  },
  {
    repo: "prepin/hunk-go-review-filter",
    name: "hunk-go-review-filter",
    summary:
      "Hides generated Go code, API artifacts, go.sum, and test files from a review with one toggle (Alt+G).",
    categories: ["Command", "Changeset transform"],
    version: "0.1.0",
    apiVersion: 18,
  },
];

/** GitHub account that publishes one listing. */
export function ownerOf(listing: ExtensionListing) {
  return listing.repo.split("/")[0] ?? listing.repo;
}

/** Repository page for one listing. */
export function repositoryUrl(listing: ExtensionListing) {
  const url = `https://github.com/${listing.repo}`;
  return listing.commit ? `${url}/tree/${listing.commit}` : url;
}

/** Owner avatar, sized for a card and served by GitHub itself. */
export function avatarUrl(listing: ExtensionListing, size: number) {
  return `https://github.com/${encodeURIComponent(ownerOf(listing))}.png?size=${size}`;
}

/** The command a reader copies to install one listing. */
export function installCommand(listing: ExtensionListing) {
  const ref = listing.commit ? `@${listing.commit}` : "";
  return `hunk extension install ${listing.repo}${ref}`;
}

/**
 * Categories present in one set of entries, with how many carry each.
 *
 * The filter offers only categories something is actually tagged with, so the
 * directory never shows a chip that leads to an empty grid.
 */
export function categoryFacets(entries: readonly ExtensionListing[]) {
  const counts = new Map<ExtensionCategory, number>();
  for (const entry of entries) {
    for (const category of entry.categories) {
      counts.set(category, (counts.get(category) ?? 0) + 1);
    }
  }

  return [...counts]
    .map(([category, count]) => ({ category, count }))
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));
}

/** Phrase one ISO timestamp as the coarse recency a directory card wants. */
export function formatUpdated(pushedAt: string, now = new Date()) {
  const days = Math.floor((now.getTime() - new Date(pushedAt).getTime()) / 86_400_000);
  if (!Number.isFinite(days) || days < 0) return undefined;
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} month${months === 1 ? "" : "s"} ago`;
  const years = Math.floor(days / 365);
  return `${years} year${years === 1 ? "" : "s"} ago`;
}

/** Headers GitHub wants, with the build's token when it has one. */
function githubHeaders() {
  const token = process.env.GITHUB_TOKEN;
  return {
    Accept: "application/vnd.github+json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

/** Read one repository's volatile facts out of a GitHub API repository object. */
export function readActivity(value: unknown): ExtensionActivity {
  if (typeof value !== "object" || value === null) return {};
  const repository = value as Record<string, unknown>;
  return {
    stars:
      typeof repository.stargazers_count === "number" ? repository.stargazers_count : undefined,
    pushedAt: typeof repository.pushed_at === "string" ? repository.pushed_at : undefined,
    createdAt: typeof repository.created_at === "string" ? repository.created_at : undefined,
  };
}

/**
 * Index one topic-search response by lowercased `owner/name`.
 *
 * The search is the same query the future indexer runs, so one request covers
 * every tagged repository however long the catalog gets — where a request per
 * listing would exhaust an unauthenticated build's hourly budget well before a
 * hundred listings and lose every star count at once.
 */
export function indexActivityByRepo(payload: unknown): Map<string, ExtensionActivity> {
  const items =
    typeof payload === "object" && payload !== null
      ? (payload as { items?: unknown }).items
      : undefined;
  if (!Array.isArray(items)) return new Map();

  const byRepo = new Map<string, ExtensionActivity>();
  for (const item of items) {
    const fullName =
      typeof item === "object" && item !== null
        ? (item as { full_name?: unknown }).full_name
        : undefined;
    if (typeof fullName !== "string") continue;
    byRepo.set(fullName.toLowerCase(), readActivity(item));
  }

  return byRepo;
}

/** Search the topic for every tagged repository's current metadata. */
async function fetchTopicActivity(): Promise<Map<string, ExtensionActivity>> {
  const query = encodeURIComponent(`topic:${HUNK_EXTENSION_TOPIC} is:public`);
  try {
    const response = await fetch(
      `https://api.github.com/search/repositories?q=${query}&per_page=100`,
      { headers: githubHeaders(), signal: AbortSignal.timeout(8000) },
    );
    if (!response.ok) {
      console.warn(
        `Extension directory: GitHub topic search returned ${response.status}; rendering without stars.`,
      );
      return new Map();
    }

    return indexActivityByRepo(await response.json());
  } catch (error) {
    console.warn(
      `Extension directory: GitHub topic search failed (${error instanceof Error ? error.message : String(error)}); rendering without stars.`,
    );
    return new Map();
  }
}

/** Read one listing the topic search did not return, so it still gets metadata. */
async function fetchListingActivity(listing: ExtensionListing): Promise<ExtensionActivity> {
  try {
    const response = await fetch(`https://api.github.com/repos/${listing.repo}`, {
      headers: githubHeaders(),
      signal: AbortSignal.timeout(5000),
    });
    return response.ok ? readActivity(await response.json()) : {};
  } catch {
    // A directory that renders without stars beats a build that fails on them.
    return {};
  }
}

/**
 * Resolve every listing with whatever repository activity the build can reach.
 *
 * One topic search covers everything tagged; anything the catalog lists that
 * the search did not return is read directly and named in the build log, since
 * a listing missing from its own topic is a catalog bug — it will vanish the
 * day this list is generated from the topic instead of maintained by hand.
 */
export async function loadExtensionEntries(): Promise<ExtensionEntry[]> {
  const tagged = await fetchTopicActivity();
  const untagged = EXTENSION_CATALOG.filter((listing) => !tagged.has(listing.repo.toLowerCase()));
  if (tagged.size > 0 && untagged.length > 0) {
    console.warn(
      `Extension directory: ${untagged.map((listing) => listing.repo).join(", ")} ` +
        `${untagged.length === 1 ? "is" : "are"} listed but not tagged \`${HUNK_EXTENSION_TOPIC}\`.`,
    );
  }

  const direct = new Map(
    await Promise.all(
      untagged.map(async (listing) => [listing.repo, await fetchListingActivity(listing)] as const),
    ),
  );

  return EXTENSION_CATALOG.map((listing) => ({
    ...listing,
    ...(tagged.get(listing.repo.toLowerCase()) ?? direct.get(listing.repo)),
  }));
}
