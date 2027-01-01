/**
 * Colors the code blocks of drawn note cards with the page's syntax theme.
 *
 * Uses the Shiki highlighter Pierre already loads for the diff, so a note's language is one more
 * lazily fetched grammar. Colors go onto text that is already on the page: a block's characters
 * and size never change, and an unknown language or a failed load leaves it plain.
 */
import { getSharedHighlighter } from "@pierre/diffs";
import { DOCUMENT_HIGHLIGHT_MAX_LINE_LENGTH } from "../../core/documents/highlightRenderOptions";
import { stmlCodeGrammar, type StmlCodeBlock } from "../../core/review/stml";
import { revealHiddenCharactersIn } from "../format/RevealedText";

interface DrawnCodeBlock {
  block: StmlCodeBlock;
  /** The syntax theme last requested, so a slower load for an earlier theme is dropped. */
  requestedTheme?: string;
}

const drawnCodeBlocks = new WeakMap<Element, DrawnCodeBlock>();

/** Register one drawn block for highlighting; its text must be the block's lines. */
export function registerStmlCodeElement(element: HTMLElement, block: StmlCodeBlock) {
  if (!stmlCodeGrammar(block)) return;
  element.dataset.lang = block.language;
  drawnCodeBlocks.set(element, { block });
}

/** Tokenize one block and replace its plain text with colored spans of the same characters. */
async function highlightElement(element: Element, drawn: DrawnCodeBlock, syntaxTheme: string) {
  const lang = stmlCodeGrammar(drawn.block) as "typescript";
  const highlighter = await getSharedHighlighter({ themes: [syntaxTheme], langs: [lang] });
  if (drawn.requestedTheme !== syntaxTheme || !element.isConnected) return;

  const lines = highlighter.codeToTokensBase(drawn.block.lines.join("\n"), {
    lang,
    theme: syntaxTheme as "pierre-dark",
    tokenizeMaxLineLength: DOCUMENT_HIGHLIGHT_MAX_LINE_LENGTH,
  });
  const content = document.createDocumentFragment();
  lines.forEach((tokens, index) => {
    if (index > 0) content.append("\n");
    for (const token of tokens) {
      const run = document.createElement("span");
      if (token.color) run.style.color = token.color;
      run.textContent = token.content;
      content.append(run);
    }
  });
  element.replaceChildren(content);
  // The card's hidden-character markers were part of the replaced text.
  revealHiddenCharactersIn(element, { unitSelector: ".stml-code" });
}

/** Highlight every registered block under one root that is not already in this theme. */
export function highlightStmlCodeIn(root: ParentNode, syntaxTheme: string) {
  for (const element of Array.from(root.querySelectorAll(".stml-code[data-lang]"))) {
    const drawn = drawnCodeBlocks.get(element);
    if (!drawn || drawn.requestedTheme === syntaxTheme) continue;
    drawn.requestedTheme = syntaxTheme;
    void highlightElement(element, drawn, syntaxTheme).catch(() => {
      // An unknown language or an unavailable grammar chunk: the block stays plain.
    });
  }
}
