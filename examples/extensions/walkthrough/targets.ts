/**
 * Parses what to walk through, from command-line tokens or a tour file, into ordered stops.
 *
 * Pure: nothing here touches the filesystem. `source.ts` resolves stops against real files.
 */
import { HunkExtensionUserError } from "hunkdiff/extension";

/** One inclusive, 1-based line span. An `end` of `Infinity` means "to the last line". */
export interface LineRange {
  readonly start: number;
  readonly end: number;
}

/** One place to visit, in walk order. Without `range` it is the whole file or directory. */
export interface WalkStop {
  readonly path: string;
  readonly range?: LineRange;
  readonly note?: string;
  readonly detail?: string;
}

/** A parsed `hunk walk` invocation. */
export interface WalkArguments {
  readonly help: boolean;
  readonly tourPath?: string;
  readonly stops: readonly WalkStop[];
  /** Tokens after `--`, handed to built-in `hunk patch` unchanged. */
  readonly reviewArgs: readonly string[];
}

/** An ordered walkthrough loaded from JSON. */
export interface Tour {
  readonly title?: string;
  readonly author?: string;
  readonly stops: readonly WalkStop[];
}

/** Parses `40-90` or `40-` and rejects spans that cannot name a line. */
export function parseLineRange(text: string): LineRange {
  const match = /^(\d+)-(\d*)$/.exec(text);
  const start = Number(match?.[1]);
  const end = match?.[2] ? Number(match[2]) : Infinity;

  if (!match || start < 1 || end < start) {
    throw new HunkExtensionUserError(`Cannot read the line range "${text}".`, {
      suggestions: ["Write it as START-END or START-, such as src/app.ts:40-90 or src/app.ts:40-."],
    });
  }
  return { start, end };
}

/** Splits one `path[:range]` token. A Windows drive letter is not mistaken for a range. */
export function parseTarget(token: string): WalkStop {
  const match = /^(.+):(\d[\d-]*)$/.exec(token);
  return match ? { path: match[1]!, range: parseLineRange(match[2]!) } : { path: token };
}

/** Parses the tokens below `hunk walk`. */
export function parseWalkArguments(args: readonly string[]): WalkArguments {
  const separator = args.indexOf("--");
  const own = separator === -1 ? args : args.slice(0, separator);
  const reviewArgs = separator === -1 ? [] : args.slice(separator + 1);
  const stops: WalkStop[] = [];
  let help = false;
  let tourPath: string | undefined;

  for (let index = 0; index < own.length; index += 1) {
    const token = own[index]!;
    if (token === "--help" || token === "-h") {
      help = true;
    } else if (token === "--tour") {
      tourPath = own[(index += 1)];
      if (!tourPath) throw new HunkExtensionUserError("--tour needs the path of a tour file.");
    } else if (token.startsWith("-")) {
      throw new HunkExtensionUserError(`Unknown option ${token}.`, {
        suggestions: ["Put review options after --, such as hunk walk src/app.ts -- --wrap."],
      });
    } else {
      stops.push(parseTarget(token));
    }
  }

  if (!help && !tourPath && stops.length === 0) {
    throw new HunkExtensionUserError("Name at least one file to walk through.", {
      suggestions: ["Try hunk walk src/app.ts, or hunk walk --help."],
    });
  }
  if (tourPath && stops.length > 0) {
    throw new HunkExtensionUserError("Pass either --tour or file paths, not both.");
  }
  return { help, tourPath, stops, reviewArgs };
}

/** Reads one optional string field of a tour, naming where a wrong type sits. */
function optionalText(value: unknown, where: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new HunkExtensionUserError(`The tour's ${where} must be non-empty text.`);
  }
  return value;
}

/** Parses a tour file: `{ title?, author?, stops: [{ file, lines?, note?, detail? }] }`. */
export function parseTour(json: string): Tour {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    throw new HunkExtensionUserError(`The tour is not valid JSON: ${(error as Error).message}`);
  }

  const tour = parsed as { title?: unknown; author?: unknown; stops?: unknown } | null;
  if (!tour || !Array.isArray(tour.stops) || tour.stops.length === 0) {
    throw new HunkExtensionUserError('The tour needs a non-empty "stops" list.');
  }

  const stops = tour.stops.map((entry: unknown, index): WalkStop => {
    const where = `stops[${index}]`;
    const stop = (entry ?? {}) as Record<string, unknown>;
    const path = optionalText(stop.file, `${where}.file`);
    const lines = optionalText(stop.lines, `${where}.lines`);
    const note = optionalText(stop.note, `${where}.note`);
    const detail = optionalText(stop.detail, `${where}.detail`);

    if (!path) throw new HunkExtensionUserError(`The tour's ${where} needs a "file".`);
    if (detail && !note) {
      throw new HunkExtensionUserError(`The tour's ${where} has a "detail" but no "note".`);
    }
    return { path, range: lines ? parseLineRange(lines) : undefined, note, detail };
  });

  return {
    title: optionalText(tour.title, "title"),
    author: optionalText(tour.author, "author"),
    stops,
  };
}
