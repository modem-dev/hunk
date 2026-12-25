import { describe, expect, spyOn, test } from "bun:test";
import { getHighlighterOptions, getSharedHighlighter } from "@pierre/diffs";
import { createTestDiffFile } from "../../../../../../test/helpers/diff-helpers";
import {
  compactHighlightedDocumentRunsForLine,
  validateCompactHighlightedDiff,
  validateCompactHighlightedDocument,
} from "./highlightCompact";
import { HighlightWorkerCache } from "./highlightWorkerCache";
import { highlightWorkerCacheKey } from "./highlightWorkerIdentity";
import {
  HIGHLIGHT_WORKER_PROTOCOL_VERSION,
  type HighlightWorkerDiffRequest,
  type HighlightWorkerDocumentRequest,
} from "./highlightWorkerProtocol";
import { processHighlightWorkerRequest } from "./highlightWorkerRuntime";

/** Build one complete TypeScript document request with multiline lexical state. */
function documentRequest(
  overrides: Partial<HighlightWorkerDocumentRequest> = {},
): HighlightWorkerDocumentRequest {
  return {
    version: HIGHLIGHT_WORKER_PROTOCOL_VERSION,
    id: 1,
    kind: "document",
    appearance: "dark",
    language: "typescript",
    path: "example.ts",
    text: "const live = true;\n/* comment starts\nconst looksLikeCode = false;\ncomment ends */\n",
    theme: "pierre-dark",
    ...overrides,
  };
}

/** Build one existing diff request to guard its worker behavior. */
function diffRequest(
  overrides: Partial<HighlightWorkerDiffRequest> = {},
): HighlightWorkerDiffRequest {
  return {
    version: HIGHLIGHT_WORKER_PROTOCOL_VERSION,
    id: 2,
    kind: "diff",
    aliasContext: false,
    appearance: "dark",
    language: "typescript",
    metadata: createTestDiffFile().metadata,
    theme: "pierre-dark",
    ...overrides,
  };
}

describe("highlight worker runtime", () => {
  test("highlights the same file in another theme without running its grammar again", async () => {
    const cache = new HighlightWorkerCache();
    const first = await processHighlightWorkerRequest(diffRequest({ theme: "nord" }), cache);
    const grammar = (
      await getSharedHighlighter({
        ...getHighlighterOptions("typescript", { theme: "nord" }),
        preferredHighlighter: "shiki-wasm",
      })
    ).getLanguage("typescript");
    const grammarRuns = [spyOn(grammar, "tokenizeLine"), spyOn(grammar, "tokenizeLine2")];

    try {
      const second = await processHighlightWorkerRequest(diffRequest({ theme: "dracula" }), cache);

      expect(first.ok && second.ok).toBe(true);
      expect(second).not.toEqual(first);
      expect(grammarRuns.flatMap((run) => run.mock.calls)).toEqual([]);
    } finally {
      for (const run of grammarRuns) run.mockRestore();
    }
  });

  test("highlights complete documents with multiline lexical context", async () => {
    const response = await processHighlightWorkerRequest(
      documentRequest(),
      new HighlightWorkerCache(),
    );

    expect(response).toMatchObject({
      version: HIGHLIGHT_WORKER_PROTOCOL_VERSION,
      id: 1,
      kind: "document",
      ok: true,
    });
    if (!response.ok || response.kind !== "document") throw new Error("Expected document result");
    validateCompactHighlightedDocument(response.code, [18, 17, 28, 15]);

    const ordinaryCode = compactHighlightedDocumentRunsForLine(response.code, 0);
    const commentCode = compactHighlightedDocumentRunsForLine(response.code, 2);
    expect(ordinaryCode.length).toBeGreaterThan(1);
    expect(commentCode).toHaveLength(1);
    expect(commentCode[0]?.fg).toBe(compactHighlightedDocumentRunsForLine(response.code, 1)[0]?.fg);
    expect(response.code.document.flags.every((flag) => flag === 0)).toBe(true);
    expect(JSON.stringify(response.code)).not.toContain("looksLikeCode");
  });

  test("preserves existing diff jobs through the shared protocol and cache", async () => {
    const response = await processHighlightWorkerRequest(diffRequest(), new HighlightWorkerCache());
    expect(response).toMatchObject({ kind: "diff", ok: true, id: 2 });
    if (!response.ok || response.kind !== "diff") throw new Error("Expected diff result");
    validateCompactHighlightedDiff(response.code);
    expect(response.code.deletion.lineOffsets.length).toBeGreaterThan(0);
    expect(response.code.addition.lineOffsets.length).toBeGreaterThan(0);
  });

  test("keeps bundled themes with shorthand or alpha hex tokens on the worker path", async () => {
    const themes = [
      ["ayu-dark", "dark"],
      ["ayu-light", "light"],
      ["ayu-mirage", "dark"],
      ["horizon", "dark"],
      ["laserwave", "dark"],
      ["min-light", "light"],
      ["red", "dark"],
      ["synthwave-84", "dark"],
      ["vesper", "dark"],
    ] as const;
    const cache = new HighlightWorkerCache();

    for (const [theme, appearance] of themes) {
      const response = await processHighlightWorkerRequest(
        diffRequest({
          id: themes.findIndex(([id]) => id === theme) + 10,
          theme,
          appearance,
        }),
        cache,
      );
      expect(response.ok, `${theme}: ${response.ok ? "" : response.message}`).toBe(true);
      if (!response.ok || response.kind !== "diff") throw new Error(`Expected ${theme} diff`);
      validateCompactHighlightedDiff(response.code);
      expect(response.code.foregroundPalette.length).toBeGreaterThan(0);
    }
  });

  test("rejects overlong lexical-state lines instead of corrupting following highlights", async () => {
    const response = await processHighlightWorkerRequest(
      documentRequest({
        text: `${"/*".padEnd(1_000, "x")}\nconst looksLikeCode = false;`,
      }),
      new HighlightWorkerCache(),
    );

    expect(response.ok).toBe(false);
    if (response.ok) throw new Error("Expected overlong document failure");
    expect(response).toMatchObject({ code: "invalid-request", retryable: false });
    expect(response.message).toContain("shorter than 1000");
  });

  test("preloads a grammar so the first render request skips grammar compilation", async () => {
    const cache = new HighlightWorkerCache();
    const preload = {
      version: HIGHLIGHT_WORKER_PROTOCOL_VERSION,
      id: 7,
      kind: "preload" as const,
      language: "typescript",
      theme: "pierre-dark",
    };
    expect(await processHighlightWorkerRequest(preload, cache)).toEqual({
      version: HIGHLIGHT_WORKER_PROTOCOL_VERSION,
      id: 7,
      kind: "preload",
      ok: true,
    });
    expect(cache.getEntryCount()).toBe(0);
    expect(
      await processHighlightWorkerRequest({ ...preload, id: 8, language: "text" }, cache),
    ).toMatchObject({ id: 8, kind: "preload", ok: true });
    expect(
      await processHighlightWorkerRequest({ ...preload, id: 9, language: "not-a-grammar" }, cache),
    ).toMatchObject({ id: 9, kind: "preload", ok: false, code: "unsupported-language" });
    expect(
      await processHighlightWorkerRequest({ ...preload, id: 10, language: "" }, cache),
    ).toMatchObject({ id: 10, kind: "preload", ok: false, code: "invalid-request" });

    const rendered = await processHighlightWorkerRequest(documentRequest({ id: 11 }), cache);
    expect(rendered).toMatchObject({ id: 11, kind: "document", ok: true });
  });

  test("returns protocol failures for wrong versions and malformed jobs", async () => {
    const cache = new HighlightWorkerCache();
    const wrongVersion = await processHighlightWorkerRequest(
      { ...documentRequest(), version: 3 },
      cache,
    );
    expect(wrongVersion).toMatchObject({
      version: HIGHLIGHT_WORKER_PROTOCOL_VERSION,
      id: 1,
      kind: "document",
      ok: false,
    });
    if (wrongVersion.ok) throw new Error("Expected failure");
    expect(wrongVersion).toMatchObject({ code: "invalid-request", retryable: false });
    expect(wrongVersion.message).toContain("Unsupported");

    const malformed = await processHighlightWorkerRequest(
      { ...documentRequest(), text: "not\rnormalized" },
      cache,
    );
    expect(malformed.ok).toBe(false);
    if (malformed.ok) throw new Error("Expected failure");
    expect(malformed).toMatchObject({ code: "invalid-request", retryable: false });
    expect(malformed.message).toContain("normalized LF");

    for (const metadata of [null, [], "diff", 42]) {
      const malformedDiff = await processHighlightWorkerRequest(
        { ...diffRequest(), metadata },
        cache,
      );
      expect(malformedDiff.ok).toBe(false);
      if (malformedDiff.ok) throw new Error("Expected malformed diff failure");
      expect(malformedDiff).toMatchObject({ code: "invalid-request", retryable: false });
      expect(malformedDiff.message).toContain("malformed");
    }
  });

  test("classifies unsupported syntax inputs without string parsing by consumers", async () => {
    const unsupportedLanguage = await processHighlightWorkerRequest(
      documentRequest({ language: "definitely-not-a-language" }),
      new HighlightWorkerCache(),
    );
    expect(unsupportedLanguage).toMatchObject({
      ok: false,
      code: "unsupported-language",
      retryable: false,
    });

    const unsupportedTheme = await processHighlightWorkerRequest(
      documentRequest({ theme: "definitely-not-a-theme" }),
      new HighlightWorkerCache(),
    );
    expect(unsupportedTheme).toMatchObject({
      ok: false,
      code: "unsupported-theme",
      retryable: false,
    });
  });

  test("classifies unexpected highlighting failures as retryable", async () => {
    class FailingHighlightWorkerCache extends HighlightWorkerCache {
      override get(): undefined {
        throw new Error("transient cache failure");
      }
    }

    const response = await processHighlightWorkerRequest(
      documentRequest(),
      new FailingHighlightWorkerCache(),
    );
    expect(response).toMatchObject({
      ok: false,
      code: "highlight-failed",
      retryable: true,
      message: "transient cache failure",
    });
  });

  test("returns independent cached clones and leaves oversized payloads uncached", async () => {
    const request = documentRequest({ text: "const answer = 42;\n" });
    const cache = new HighlightWorkerCache();
    const first = await processHighlightWorkerRequest(request, cache);
    const second = await processHighlightWorkerRequest({ ...request, id: 9 }, cache);
    if (!first.ok || first.kind !== "document" || !second.ok || second.kind !== "document") {
      throw new Error("Expected cached document results");
    }
    expect(first.code.document.starts).not.toBe(second.code.document.starts);
    expect(first.code.document.starts).toEqual(second.code.document.starts);

    const tinyCache = new HighlightWorkerCache(1);
    const uncached = await processHighlightWorkerRequest(request, tinyCache);
    expect(uncached.ok).toBe(true);
    const { id: _id, version: _version, ...identity } = request;
    expect(tinyCache.get(highlightWorkerCacheKey(identity))).toBeUndefined();
    expect(tinyCache.getCachedBytes()).toBe(0);
  });
});
