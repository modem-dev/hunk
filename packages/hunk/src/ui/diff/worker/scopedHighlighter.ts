/**
 * Highlights code for Pierre from memoized, theme-free grammar tokens.
 *
 * Running a TextMate grammar is almost the whole cost of highlighting a file, and its result depends
 * only on the text and the lexical state before it. Shiki discards that result with every call, so
 * the unchanged lines of a diff are tokenized once per side, and previewing a theme or reloading an
 * edited file tokenizes everything again. This module keeps each line's scopes instead and derives
 * colors from them, so only text the grammar has not seen in that state reaches it.
 *
 * `codeToHast` returns the same text runs, colors, and decoration spans as Shiki's. It omits the
 * attributes and font styles that Hunk's terminal projection never reads. Pierre still owns the diff
 * walk, the word-diff ranges, and the choice of what text to highlight.
 */
import type { DiffsHighlighter } from "@pierre/diffs";
import {
  EncodedTokenMetadata,
  INITIAL,
  Theme,
  type IGrammar,
  type StateStack,
} from "shiki/textmate";
import type { HastNode } from "./highlightHast";

/** Bounds the text and token bytes the line memo retains before it starts over. */
export const MAX_SCOPED_LINE_MEMO_BYTES = 8 * 1024 * 1024;

/** Approximate heap costs of what the memo retains, beyond the documents' own text. */
const SCOPED_LINE_BYTES = 160;
const SCOPE_PATH_BYTES = 320;
const SCOPE_STYLE_BYTES = 80;
const RULE_STATE_BYTES = 400;

/**
 * Rules a document may leave open at the end of a line before Shiki highlights it instead.
 *
 * TextMate reports a token's scopes as an array holding every enclosing one, so the cost of a line
 * grows with its nesting. Code stays far below this; thousands of unclosed brackets do not.
 */
const MAX_SCOPED_RULE_DEPTH = 200;

/** Equivalent-state candidates compared per depth and rule, so lookup stays bounded. */
const MAX_STATES_PER_SHAPE = 16;

/** TextMate's "leave the inherited value alone" markers for `EncodedTokenMetadata.set`. */
const KEEP_TOKEN_TYPE = 8;
const KEEP_FONT_STYLE = -1;
const KEEP_COLOR = 0;

/** TextMate's font-style bits for underline and strikethrough, whose const enum is not importable. */
const LINE_DECORATION_FONT_STYLES = 4 | 8;

/** Matches the scope names TextMate classifies into its standard token types. */
const STANDARD_TOKEN_TYPE_PATTERN = /\b(comment|string|regex|meta\.embedded)\b/;
const STANDARD_TOKEN_TYPES: Record<string, number> = {
  comment: 1,
  string: 2,
  regex: 3,
  "meta.embedded": 0,
};

type CodeToHastOptions = Parameters<DiffsHighlighter["codeToHast"]>[1];
type CodeToHastResult = ReturnType<DiffsHighlighter["codeToHast"]>;
/** The one-theme form of Shiki's options, which is the only form the worker's requests produce. */
type SingleThemeOptions = Extract<CodeToHastOptions, { theme: unknown }>;

/** One tokenized line: alternating exclusive end columns and scope-path IDs, then its end state. */
interface ScopedLine {
  tokens: number[];
  endState: StateStack;
}

/** One scope inside the scopes that enclose it. Paths that begin alike share those nodes. */
interface ScopePath {
  id: number;
  parent: ScopePath | null;
  scopeName: string;
  children?: Map<string, ScopePath>;
}

/** The theme-dependent paint of one scope path. */
interface ScopeStyle {
  /** Equal metadata means TextMate would have emitted one token, so neighbors merge on it. */
  metadata: number;
  color: string | undefined;
  underlined: boolean;
}

/** One painted token before decorations split it. */
interface PaintedToken {
  text: string;
  color: string | undefined;
}

/** The fields TextMate keeps on a rule stack and that decide how the next line tokenizes. */
interface RuleStackFields {
  parent: (StateStack & RuleStackFields) | null;
  ruleId: number;
  endRule: string | null;
  beginRuleCapturedEOL: boolean;
  nameScopesList: ScopeListFields | null;
  contentNameScopesList: ScopeListFields | null;
}

interface ScopeListFields {
  equals(other: ScopeListFields | null): boolean;
}

/** Return whether two nullable scope lists carry the same scopes. */
function scopeListsMatch(left: ScopeListFields | null, right: ScopeListFields | null) {
  return left === right || (left !== null && right !== null && left.equals(right));
}

/**
 * Return whether two rule stacks tokenize every following line the same way.
 *
 * `StateStack.equals` ignores whether a rule's begin match consumed the end of its line, which
 * decides where `\G` anchors on the next one, so this compares each frame's own fields.
 */
function ruleStacksMatch(left: StateStack, right: StateStack) {
  let a: (StateStack & RuleStackFields) | null = left as StateStack & RuleStackFields;
  let b: (StateStack & RuleStackFields) | null = right as StateStack & RuleStackFields;

  while (a !== b) {
    if (
      !a ||
      !b ||
      a.depth !== b.depth ||
      a.ruleId !== b.ruleId ||
      a.endRule !== b.endRule ||
      a.beginRuleCapturedEOL !== b.beginRuleCapturedEOL ||
      !scopeListsMatch(a.nameScopesList, b.nameScopesList) ||
      !scopeListsMatch(a.contentNameScopesList, b.contentNameScopesList)
    ) {
      return false;
    }
    a = a.parent;
    b = b.parent;
  }
  return true;
}

/** Memoizes one grammar's tokenized lines by the state before the line and the line's text. */
class GrammarLineMemo {
  private readonly linesByState = new Map<StateStack, Map<string, ScopedLine>>();
  private readonly statesByShape = new Map<string, StateStack[]>();

  constructor(
    private readonly grammar: IGrammar,
    private readonly scopePathId: (scopes: string[]) => number,
    private readonly charge: (bytes: number) => void,
  ) {}

  /** Tokenize one line, or return what this grammar produced for it in the same state before. */
  tokenize(text: string, state: StateStack): ScopedLine {
    let lines = this.linesByState.get(state);
    if (!lines) {
      lines = new Map();
      this.linesByState.set(state, lines);
    }
    const known = lines.get(text);
    if (known) return known;

    const result = this.grammar.tokenizeLine(text, state, 0);
    const tokens: number[] = [];
    for (const token of result.tokens) {
      // TextMate appends a newline, so the last token can end one column past the text.
      const end = Math.min(token.endIndex, text.length);
      if (end > token.startIndex) tokens.push(end, this.scopePathId(token.scopes));
    }

    const line = { tokens, endState: this.canonicalState(result.ruleStack) };
    lines.set(text, line);
    this.charge(SCOPED_LINE_BYTES + tokens.length * 8);
    return line;
  }

  /** Reuse one object per equivalent state, so text after an edit finds its memoized lines. */
  private canonicalState(state: StateStack) {
    if (this.linesByState.has(state)) return state;

    const shape = `${state.depth}:${(state as StateStack & RuleStackFields).ruleId}`;
    const states = this.statesByShape.get(shape) ?? [];
    const existing = states.find((candidate) => ruleStacksMatch(candidate, state));
    if (existing) return existing;

    // Hostile text can make thousands of states that differ only in their outermost frame.
    if (states.length >= MAX_STATES_PER_SHAPE) states.shift();
    states.push(state);
    this.statesByShape.set(shape, states);
    this.charge(RULE_STATE_BYTES);
    return state;
  }
}

/** Resolves scope paths to one theme's colors with TextMate's own matching and inheritance. */
class ScopeTheme {
  private readonly theme: Theme;
  private readonly colorMap: string[];
  private readonly styles: ScopeStyle[] = [];

  constructor(
    registration: ReturnType<DiffsHighlighter["getTheme"]>,
    private readonly scopePaths: readonly ScopePath[],
    private readonly charge: (bytes: number) => void,
  ) {
    this.theme = Theme.createFromRawTheme(registration);
    // Shiki swaps non-hex theme colors for placeholders while matching and restores them here.
    this.colorMap = this.theme
      .getColorMap()
      .map((color) => registration.colorReplacements?.[color?.toLowerCase()] ?? color);
  }

  /** Return one scope path's style, folding theme rules from the root scope inward. */
  style(scopePathId: number): ScopeStyle {
    const known = this.styles[scopePathId];
    if (known) return known;

    const unresolved: ScopePath[] = [];
    let path: ScopePath | null = this.scopePaths[scopePathId]!;
    while (path && !this.styles[path.id]) {
      unresolved.push(path);
      path = path.parent;
    }

    let style = path ? this.styles[path.id] : undefined;
    for (const scope of unresolved.reverse()) {
      style = this.innerStyle(scope, style?.metadata ?? this.rootMetadata());
      this.styles[scope.id] = style;
      this.charge(SCOPE_STYLE_BYTES);
    }
    return style!;
  }

  /** Return the metadata TextMate starts from before any scope applies. */
  private rootMetadata() {
    const defaults = this.theme.getDefaults();
    return EncodedTokenMetadata.set(
      0,
      0,
      KEEP_TOKEN_TYPE,
      null,
      defaults.fontStyle,
      defaults.foregroundId,
      defaults.backgroundId,
    );
  }

  /** Apply the theme rule of one scope to what its enclosing scopes resolved to. */
  private innerStyle(path: ScopePath, enclosingMetadata: number): ScopeStyle {
    // A path has the two fields TextMate reads while matching parent selectors.
    const rule = this.theme.match(path as unknown as Parameters<Theme["match"]>[0]);
    const tokenType = STANDARD_TOKEN_TYPE_PATTERN.exec(path.scopeName)?.[1];
    const metadata = EncodedTokenMetadata.set(
      enclosingMetadata,
      0,
      tokenType === undefined ? KEEP_TOKEN_TYPE : STANDARD_TOKEN_TYPES[tokenType]!,
      null,
      rule?.fontStyle ?? KEEP_FONT_STYLE,
      rule?.foregroundId ?? KEEP_COLOR,
      rule?.backgroundId ?? KEEP_COLOR,
    );

    return {
      metadata,
      color: this.colorMap[EncodedTokenMetadata.getForeground(metadata)],
      underlined: (EncodedTokenMetadata.getFontStyle(metadata) & LINE_DECORATION_FONT_STYLES) !== 0,
    };
  }
}

/** Paint one line's tokens, folding whitespace into its right neighbor as Shiki does. */
function paintLine(text: string, tokens: readonly number[], theme: ScopeTheme): PaintedToken[] {
  const painted: PaintedToken[] = [];
  let start = 0;
  let whitespaceStart = -1;

  for (let index = 0; index < tokens.length; ) {
    const style = theme.style(tokens[index + 1]!);
    let end = tokens[index]!;
    index += 2;
    while (index < tokens.length && theme.style(tokens[index + 1]!).metadata === style.metadata) {
      end = tokens[index]!;
      index += 2;
    }

    if (!style.underlined && index < tokens.length && text.slice(start, end).trim() === "") {
      if (whitespaceStart === -1) whitespaceStart = start;
    } else {
      if (whitespaceStart !== -1 && style.underlined) {
        painted.push({ text: text.slice(whitespaceStart, start), color: undefined });
        whitespaceStart = -1;
      }
      painted.push({
        text: text.slice(whitespaceStart === -1 ? start : whitespaceStart, end),
        color: style.color,
      });
      whitespaceStart = -1;
    }
    start = end;
  }
  return painted;
}

/** Build the HAST node for one stretch of text with one color. */
function tokenNode(text: string, color: string | undefined): HastNode {
  return {
    type: "element",
    tagName: "span",
    properties: color ? { style: `color:${color}` } : {},
    children: [{ type: "text", value: text }],
  };
}

/** One decoration's columns within its line. */
interface DecorationRange {
  start: number;
  end: number;
  properties: Record<string, unknown> | undefined;
}

/** Build one line's HAST, wrapping the text each decoration covers in a node of its own. */
function lineNode(painted: readonly PaintedToken[], decorations: readonly DecorationRange[]) {
  const children: HastNode[] = [];
  let decorationIndex = 0;
  let wrapper: HastNode[] | undefined;
  let column = 0;

  for (const token of painted) {
    let offset = 0;
    while (offset < token.text.length) {
      const decoration = decorations[decorationIndex];
      if (decoration && !wrapper && column + offset === decoration.start) {
        wrapper = [];
        children.push({
          type: "element",
          tagName: "span",
          properties: decoration.properties,
          children: wrapper,
        });
      }

      const boundary = decoration ? (wrapper ? decoration.end : decoration.start) : Infinity;
      const end = Math.min(token.text.length, boundary - column);
      (wrapper ?? children).push(tokenNode(token.text.slice(offset, end), token.color));
      offset = end;
      if (wrapper && column + offset === decoration!.end) {
        wrapper = undefined;
        decorationIndex += 1;
      }
    }
    column += token.text.length;
  }
  return { type: "element", tagName: "span", children } satisfies HastNode;
}

/** Group Pierre's single-line decorations by line, in column order. */
function decorationsByLine(decorations: CodeToHastOptions["decorations"]) {
  const byLine = new Map<number, DecorationRange[]>();
  for (const { start, end, properties } of decorations ?? []) {
    if (typeof start === "number" || typeof end === "number" || start.line !== end.line) {
      throw new Error("Scoped highlighting supports only single-line decorations.");
    }
    if (end.character <= start.character) continue;
    const ranges = byLine.get(start.line) ?? [];
    ranges.push({ start: start.character, end: end.character, properties });
    byLine.set(start.line, ranges);
  }
  for (const ranges of byLine.values()) ranges.sort((a, b) => a.start - b.start);
  return byLine;
}

const NO_DECORATIONS: readonly DecorationRange[] = [];

/** Owns the grammar line memo and presents it to Pierre as a highlighter. */
export class ScopedHighlighter {
  private readonly maxBytes: number;
  private retainedBytes = 0;
  private scopePaths: ScopePath[] = [];
  private rootScopePaths = new Map<string, ScopePath>();
  private memos = new Map<IGrammar, GrammarLineMemo>();
  private themes = new WeakMap<object, ScopeTheme>();

  /** Count bytes the memo now retains toward its bound. */
  private readonly charge = (bytes: number) => {
    this.retainedBytes += bytes;
  };

  constructor(maxBytes = MAX_SCOPED_LINE_MEMO_BYTES) {
    this.maxBytes = maxBytes;
  }

  /** Return a view of Shiki's highlighter that serves `codeToHast` from this memo. */
  attach(highlighter: DiffsHighlighter): DiffsHighlighter {
    return {
      ...highlighter,
      codeToHast: (code, options) =>
        this.codeToHast(highlighter, code, options as SingleThemeOptions),
    };
  }

  /** Report the memo's charged bytes for its bound's test. */
  getRetainedBytes() {
    return this.retainedBytes;
  }

  /** Highlight one side of a diff, or one document, in one theme. */
  private codeToHast(
    highlighter: DiffsHighlighter,
    code: string,
    options: SingleThemeOptions,
  ): CodeToHastResult {
    const { lang, theme: themeName, decorations, tokenizeMaxLineLength = 0 } = options;
    // Escape-colored text carries its own colors, so it has no grammar to memoize.
    if (lang === "ansi") return highlighter.codeToHast(code, options);

    const attachMemo = () => {
      const memo = lang === "text" ? undefined : this.memo(highlighter.getLanguage(lang));
      return { memo, theme: memo && this.theme(highlighter.getTheme(themeName)) };
    };
    let { memo, theme } = attachMemo();
    const decorated = decorationsByLine(decorations);
    const lines: HastNode[] = [];
    let retainsText = false;
    let state = INITIAL;

    for (const text of code.split(/\r?\n/)) {
      let painted: PaintedToken[];
      if (!memo || !theme || (tokenizeMaxLineLength > 0 && text.length >= tokenizeMaxLineLength)) {
        painted = text === "" ? [] : [{ text, color: undefined }];
      } else if (text === "") {
        painted = [];
      } else {
        if (state.depth > MAX_SCOPED_RULE_DEPTH) {
          if (retainsText) this.retainText(code);
          return highlighter.codeToHast(code, options);
        }

        const bytesBefore = this.retainedBytes;
        const line = memo.tokenize(text, state);
        if (this.retainedBytes > bytesBefore) retainsText = true;
        state = line.endState;
        painted = paintLine(text, line.tokens, theme);

        // Painted lines hold no memo references, so one document can start it over partway through.
        if (this.retainedBytes > this.maxBytes) {
          this.reset();
          ({ memo, theme } = attachMemo());
          retainsText = false;
        }
      }
      lines.push(lineNode(painted, decorated.get(lines.length) ?? NO_DECORATIONS));
    }

    if (retainsText) this.retainText(code);
    return {
      type: "root",
      children: [{ type: "element", tagName: "code", properties: {}, children: lines }],
    } as CodeToHastResult;
  }

  /** Charge one document whose memoized lines are slices that keep all of its text alive. */
  private retainText(code: string) {
    this.retainedBytes += code.length * 2;
    if (this.retainedBytes > this.maxBytes) this.reset();
  }

  /** Return the memo of one compiled grammar; Shiki recompiles one when its embeds change. */
  private memo(grammar: IGrammar) {
    let memo = this.memos.get(grammar);
    if (!memo) {
      memo = new GrammarLineMemo(grammar, (scopes) => this.scopePathId(scopes), this.charge);
      this.memos.set(grammar, memo);
    }
    return memo;
  }

  /** Return the scope colors of one loaded theme. */
  private theme(registration: ReturnType<DiffsHighlighter["getTheme"]>) {
    let theme = this.themes.get(registration);
    if (!theme) {
      theme = new ScopeTheme(registration, this.scopePaths, this.charge);
      this.themes.set(registration, theme);
    }
    return theme;
  }

  /** Intern one scope path so each distinct path resolves its color once per theme. */
  private scopePathId(scopes: readonly string[]) {
    let parent: ScopePath | null = null;
    for (const scopeName of scopes) {
      const siblings: Map<string, ScopePath> = parent
        ? (parent.children ??= new Map())
        : this.rootScopePaths;
      let path = siblings.get(scopeName);
      if (!path) {
        path = { id: this.scopePaths.length, parent, scopeName };
        this.scopePaths.push(path);
        siblings.set(scopeName, path);
        this.charge(SCOPE_PATH_BYTES);
      }
      parent = path;
    }
    return parent!.id;
  }

  /** Drop every retained line, state, and scope path together, because they refer to each other. */
  private reset() {
    this.retainedBytes = 0;
    this.scopePaths = [];
    this.rootScopePaths = new Map();
    this.memos = new Map();
    this.themes = new WeakMap();
  }
}
