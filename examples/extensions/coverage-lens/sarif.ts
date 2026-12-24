import { isAbsolutePath, toForwardSlashes } from "./reportPaths";

export type FindingLevel = "error" | "warning" | "note";

/** One located result, with columns still in the tool's own unit. */
export interface Finding {
  readonly tool: string;
  readonly ruleId: string;
  readonly level: FindingLevel;
  readonly message: string;
  readonly startLine: number;
  readonly endLine: number;
  /** One-based first column, when the tool reported one. */
  readonly startColumn?: number;
  /** One-based column just past the last character. */
  readonly endColumn?: number;
  readonly columnUnit: "utf16" | "codePoint";
}

export interface SarifReport {
  readonly files: ReadonlyMap<string, readonly Finding[]>;
  /** Results with no usable file and line, or whose path lies outside the repository. */
  readonly unplaced: number;
}

type Json = Record<string, unknown>;

/** Return a plain JSON object, or an empty one for any other value. */
function object(value: unknown): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : {};
}

/** Return a JSON array, or an empty one for any other value. */
function array(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Return a string property, or `undefined`. */
function string(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

/** Return a positive whole number, or `undefined`. */
function position(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** Decode a percent-encoded URI path, keeping the original when its escapes are invalid. */
function decode(path: string) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** Turn a `file:` URI, URI reference, or bare Windows path into a path; `null` for other schemes. */
function uriToPath(uri: string): string | null {
  if (isAbsolutePath(toForwardSlashes(uri))) return decode(toForwardSlashes(uri));

  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(uri)?.[1]?.toLowerCase();
  if (scheme === undefined) return decode(uri);
  if (scheme !== "file") return null;

  const path = decode(uri.replace(/^file:(?:\/\/[^/]*)?/i, ""));
  return path.replace(/^\/(?=[A-Za-z]:\/)/, "");
}

/**
 * Resolve an artifact location through its chain of `uriBaseId` roots.
 *
 * Tools commonly leave a base such as `%SRCROOT%` undefined, meaning "wherever the checkout is"; the
 * path is then relative to the repository.
 */
function artifactPath(location: Json, bases: Json, depth = 0): string | null {
  const path = uriToPath(string(location.uri) ?? "");
  if (path === null || isAbsolutePath(path)) return path;

  const baseId = string(location.uriBaseId);
  if (baseId === undefined || depth > 8) return path;
  const base = artifactPath(object(bases[baseId]), bases, depth + 1);
  if (base === null) return null;
  return base === "" ? path : `${base.replace(/\/+$/, "")}/${path}`;
}

/** Substitute `{0}`-style message arguments. */
function formatMessage(template: string, args: readonly unknown[]) {
  return template.replace(/\{(\d+)\}/g, (hole, index) => string(args[Number(index)]) ?? hole);
}

/** Report whether a result is an open problem rather than a pass, a fixed, or a suppressed one. */
function isOpenProblem(result: Json) {
  if ((string(result.kind) ?? "fail") !== "fail") return false;
  if (result.baselineState === "absent") return false;
  return !array(result.suppressions).some(
    (suppression) => (string(object(suppression).status) ?? "accepted") === "accepted",
  );
}

/** Parse a SARIF 2.1.0 log into findings grouped by repository-relative path. */
export function parseSarif(
  text: string,
  resolvePath: (reported: string) => string | null,
): SarifReport {
  const log = object(JSON.parse(text));
  if (!Array.isArray(log.runs)) throw new Error("it has no runs, so it is not a SARIF log");
  if (log.version !== "2.1.0") {
    throw new Error(`it is SARIF ${String(log.version)}; only 2.1.0 is supported`);
  }

  const files = new Map<string, Finding[]>();
  let unplaced = 0;

  for (const run of log.runs.map(object)) {
    const driver = object(object(run.tool).driver);
    const rules = array(driver.rules).map(object);
    const artifacts = array(run.artifacts).map(object);
    const bases = object(run.originalUriBaseIds);
    const columnUnit = run.columnKind === "unicodeCodePoints" ? "codePoint" : "utf16";

    for (const result of array(run.results).map(object)) {
      if (!isOpenProblem(result)) continue;

      const ruleId = string(result.ruleId) ?? string(object(result.rule).id);
      const ruleIndex = result.ruleIndex ?? object(result.rule).index;
      const rule =
        (typeof ruleIndex === "number" ? rules[ruleIndex] : undefined) ??
        rules.find((candidate) => candidate.id === ruleId) ??
        {};
      const level =
        string(result.level) ?? string(object(rule.defaultConfiguration).level) ?? "warning";
      if (level === "none") continue;

      const message = object(result.message);
      const template =
        string(message.text) ??
        string(object(object(rule.messageStrings)[string(message.id) ?? ""]).text) ??
        "";
      const physical = object(object(array(result.locations)[0]).physicalLocation);
      let artifact = object(physical.artifactLocation);
      if (artifact.uri === undefined && typeof artifact.index === "number") {
        artifact = object(artifacts[artifact.index]?.location);
      }

      const region = object(physical.region);
      const startLine = position(region.startLine);
      const reported = artifact.uri === undefined ? null : artifactPath(artifact, bases);
      const path = reported === null ? null : resolvePath(reported);
      if (path === null || startLine === undefined) {
        unplaced += 1;
        continue;
      }

      const findings = files.get(path) ?? [];
      files.set(path, findings);
      findings.push({
        tool: string(driver.name) ?? "SARIF",
        ruleId: ruleId ?? string(rule.id) ?? "",
        level: level === "error" || level === "note" ? level : "warning",
        message: formatMessage(template, array(message.arguments)).replace(/\s+/g, " ").trim(),
        startLine,
        endLine: Math.max(startLine, position(region.endLine) ?? startLine),
        startColumn: position(region.startColumn),
        endColumn: position(region.endColumn),
        columnUnit,
      });
    }
  }

  return { files, unplaced };
}
