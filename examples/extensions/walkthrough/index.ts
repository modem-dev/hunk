/**
 * Adds `hunk walk`: review-style reading of files that have not changed.
 *
 * The command writes the named files as a patch of context lines and delegates to built-in
 * `hunk patch`, so navigation, notes, and `hunk session` commands behave as in any review. It owns
 * the temporary files for as long as the session may reread them.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HunkExtensionUserError, type HunkExtensionAPI } from "hunkdiff/extension";
import { buildWalkPatch, buildWalkSidecar } from "./document";
import { findReviewRoot, loadWalkSources, MAX_FILES } from "./source";
import { parseTour, parseWalkArguments, type Tour } from "./targets";

const HELP = `Usage: hunk walk <path[:START-END]>... [-- <hunk patch options>]
       hunk walk --tour <tour.json> [-- <hunk patch options>]

Read unchanged files as one review, in the order given.

  src/app.ts          the whole file
  src/app.ts:40-90    lines 40 to 90
  src/app.ts:40-      line 40 to the end
  src/session         every tracked file below a directory (up to ${MAX_FILES} files)
  --tour <file>       ordered stops with notes, as JSON
  -- --wrap           options for the review itself

While it is open, agents can use the normal session commands with its session id:
  hunk session list
  hunk session comment add <id> --file src/app.ts --new-line 42 --summary "..."
  hunk session navigate <id> --file src/app.ts --new-line 42
`;

/** Turns a tour title into the file name Hunk shows in the review's title bar. */
export function walkPatchName(title: string | undefined): string {
  const slug = (title ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return slug ? `walkthrough-${slug}` : "walkthrough";
}

/** Reads a tour file, reporting a missing one as the user's problem. */
async function readTour(cwd: string, path: string): Promise<Tour> {
  try {
    return parseTour(await readFile(resolve(cwd, path), "utf8"));
  } catch (error) {
    if (error instanceof HunkExtensionUserError) throw error;
    throw new HunkExtensionUserError(`Cannot read the tour ${path}.`);
  }
}

/** Registers `hunk walk`. */
export default function walkthroughExtension(hunk: HunkExtensionAPI) {
  const directories = new Set<string>();

  hunk.registerCliCommand(
    {
      name: "walk",
      summary: "Read and annotate unchanged files",
      usage: "<path[:START-END]>... | --tour <file>",
    },
    async (args, ctx) => {
      const request = parseWalkArguments(args);
      if (request.help) {
        await ctx.stdout.write(HELP);
        return { kind: "exit" };
      }

      const tour: Tour = request.tourPath
        ? await readTour(ctx.cwd, request.tourPath)
        : { stops: request.stops };
      const { root, isGit } = await findReviewRoot(ctx.cwd, ctx.signal);
      const { files, skipped } = await loadWalkSources(tour.stops, {
        root,
        isGit,
        // A tour is shared by a team, so its paths start at the root wherever it is opened from.
        cwd: request.tourPath ? root : ctx.cwd,
        signal: ctx.signal,
      });
      const patch = buildWalkPatch(files);
      const sidecar = buildWalkSidecar(files, tour.author);
      if (skipped.length > 0) await ctx.stderr.write(`Skipped: ${skipped.join("; ")}.\n`);

      const directory = mkdtempSync(join(tmpdir(), "hunk-walk-"));
      directories.add(directory);
      const patchPath = join(directory, walkPatchName(tour.title));
      await writeFile(patchPath, patch, { flag: "wx", mode: 0o600 });

      const argv = ["patch", patchPath];
      if (sidecar) {
        const sidecarPath = join(directory, "notes.json");
        await writeFile(sidecarPath, sidecar, { flag: "wx", mode: 0o600 });
        argv.push("--agent-context", sidecarPath, "--agent-notes");
      }
      ctx.signal.throwIfAborted();
      return { kind: "delegate", argv: [...argv, ...request.reviewArgs] };
    },
  );

  hunk.on("shutdown", () => {
    for (const directory of directories) rmSync(directory, { recursive: true, force: true });
    directories.clear();
  });
}
