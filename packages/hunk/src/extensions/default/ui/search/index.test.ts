import { describe, expect, test } from "bun:test";
import type { ExtensionCommandContext, ExtensionDiffFile } from "../../../../extension-api/types";
import type { HunkExtensionAPI } from "../../../../extension-api/types";
import registerBundledSearch, {
  BUNDLED_SEARCH_FIND_COMMAND_ID,
  BUNDLED_SEARCH_NEXT_COMMAND_ID,
  BUNDLED_SEARCH_PREVIOUS_COMMAND_ID,
} from "./index";

/** One reviewed file adding one line that matches `needle`. */
function createTestSearchFile(id: string) {
  return { id, path: `${id}.ts`, patch: "@@ -0,0 +1 @@\n+needle\n" } as ExtensionDiffFile;
}

/** Drive the registered search commands, recording what each asks the host to re-derive. */
async function createTestSearchHarness() {
  const handlers = new Map<string, (ctx: ExtensionCommandContext) => unknown>();
  await registerBundledSearch({
    registerLineHighlighter: () => {},
    registerCommand: (
      command: { id: string },
      handler: (ctx: ExtensionCommandContext) => unknown,
    ) => handlers.set(command.id, handler),
  } as unknown as HunkExtensionAPI);

  let position = { fileId: "a", hunkIndex: 0 };
  return async (commandId: string, files: readonly ExtensionDiffFile[]) => {
    const refreshed: string[] = [];
    await handlers.get(commandId)!({
      prompts: { line: async () => "needle" },
      selection: {
        files,
        file: files.find((file) => file.id === position.fileId) ?? null,
        hunkIndex: position.hunkIndex,
        currentLine: null,
        layout: "unified",
      },
      navigation: {
        revealLine: (fileId: string) => (position = { fileId, hunkIndex: 0 }),
      },
      highlights: {
        refresh: (_id: string, options?: { fileId?: string }) =>
          refreshed.push(options?.fileId ?? "every file"),
      },
      statusLine: { set: () => {}, clear: () => {} },
    } as unknown as ExtensionCommandContext);
    return refreshed;
  };
}

describe("bundled search mark refreshes", () => {
  // Intent: a refresh re-derives marks for each file it names, so refreshing every file on each
  // press made stepping slower the more files a review had.
  test("a repeat refreshes only the files losing and gaining the current mark", async () => {
    const run = await createTestSearchHarness();
    const files = ["a", "b", "c"].map(createTestSearchFile);

    expect(await run(BUNDLED_SEARCH_FIND_COMMAND_ID, files)).toEqual(["every file"]);
    expect(await run(BUNDLED_SEARCH_NEXT_COMMAND_ID, files)).toEqual(["a", "b"]);
    expect(await run(BUNDLED_SEARCH_NEXT_COMMAND_ID, files)).toEqual(["b", "c"]);
    expect(await run(BUNDLED_SEARCH_PREVIOUS_COMMAND_ID, files)).toEqual(["c", "b"]);
  });

  // Intent: reviews in one process share the query, so another list may show an older one's marks.
  test("a repeat over a different file list refreshes every file once", async () => {
    const run = await createTestSearchHarness();
    const files = ["a", "b"].map(createTestSearchFile);
    await run(BUNDLED_SEARCH_FIND_COMMAND_ID, files);

    const reloaded = ["a", "b"].map(createTestSearchFile);
    expect(await run(BUNDLED_SEARCH_NEXT_COMMAND_ID, reloaded)).toEqual(["every file"]);
    expect(await run(BUNDLED_SEARCH_NEXT_COMMAND_ID, reloaded)).not.toContain("every file");
  });
});
