import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { StmlCodeBlock } from "../../../core/review/stml";
import {
  documentHighlightCacheKey,
  loadDocumentHighlight,
  type DocumentHighlightResult,
} from "../../syntax/documentHighlightService";
import { waitForHighlightRetry } from "../../syntax/highlightRetry";
import type { AppTheme } from "../../themes";
import { stmlCodeHighlightInput, type StmlCodeHighlights } from "./codeHighlight";
import { collectStmlCodeBlocks, type StmlLine } from "./layout";

const STML_HIGHLIGHT_MAX_RETRIES = 1;
const STML_HIGHLIGHT_RETRY_DELAY_MS = 25;
const NO_BLOCKS: readonly StmlCodeBlock[] = [];

interface StmlCodeHighlightState {
  identity: string;
  /** Results in block order; blocks not reached yet are past the end. */
  results: readonly DocumentHighlightResult[];
}

/**
 * Highlights a mounted note's code blocks in the active theme as results arrive.
 *
 * Cards mount only near the viewport, so off-screen notes request nothing. Requests are keyed by
 * content, language, and theme rather than by layout, so resizing a note keeps its colors.
 */
export function useStmlCodeHighlights(
  lines: readonly StmlLine[] | null,
  theme: AppTheme,
  load: typeof loadDocumentHighlight = loadDocumentHighlight,
): StmlCodeHighlights {
  const blocks = useMemo(() => (lines ? collectStmlCodeBlocks(lines) : NO_BLOCKS), [lines]);
  const identity = useMemo(
    () =>
      blocks.map((block) => documentHighlightCacheKey(stmlCodeHighlightInput(block, theme))).join(),
    [blocks, theme],
  );
  const [state, setState] = useState<StmlCodeHighlightState | null>(null);
  const requestRef = useRef({ blocks, theme });
  requestRef.current = { blocks, theme };

  useLayoutEffect(() => {
    if (!identity) return;
    const request = requestRef.current;
    const controller = new AbortController();

    void (async () => {
      const results: DocumentHighlightResult[] = [];
      for (const block of request.blocks) {
        const input = {
          ...stmlCodeHighlightInput(block, request.theme),
          signal: controller.signal,
        };
        let result = await load(input);
        for (let retry = 0; result.retryable && retry < STML_HIGHLIGHT_MAX_RETRIES; retry += 1) {
          await waitForHighlightRetry(STML_HIGHLIGHT_RETRY_DELAY_MS, controller.signal);
          result = await load(input);
        }
        if (controller.signal.aborted) return;
        results.push(result);
        if (result.status === "highlighted") setState({ identity, results: [...results] });
      }
    })().catch(() => {
      // Aborted, or the highlighter failed outright: the remaining blocks stay plain.
    });

    return () => controller.abort();
  }, [identity, load]);

  return useMemo(() => {
    const highlights = new Map<StmlCodeBlock, DocumentHighlightResult>();
    if (state?.identity !== identity) return highlights;
    state.results.forEach((result, index) => highlights.set(blocks[index]!, result));
    return highlights;
  }, [blocks, identity, state]);
}
