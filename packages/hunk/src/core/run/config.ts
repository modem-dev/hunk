import fs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { sanitizeTerminalLine } from "../../lib/terminalText";
import { BUNDLED_SHIKI_THEME_IDS, LEGACY_THEME_ID_ALIASES } from "../theme/catalog";
import {
  createInvalidThemeIdNotice,
  createThemeCollisionNotice,
  CUSTOM_THEME_COLOR_KEYS,
  describeCustomThemeIdIssue,
  describeThemeColorIssue,
  LEGACY_CUSTOM_THEME_ID,
  normalizeThemeColorValue,
  resolveThemeBase,
} from "../theme/customThemes";
import {
  LEGACY_CUSTOM_SYNTAX_COLOR_KEYS,
  resolveSyntaxScopeOverrides,
} from "../theme/legacySyntaxScopes";
import {
  ADAPTIVE_THEME_SELECTION_KEYS,
  isAdaptiveThemeSelection,
  readThemeSelection,
  themeSelectionsEqual,
  type ThemeSelection,
} from "../theme/selection";
import { HunkUserError } from "./errors";
import { resolveGlobalConfigPath } from "./paths";
import { serializeTomlValue, upsertTomlValue, type TomlWritableValue } from "./tomlSourceEdit";
import { LEGACY_CUSTOM_SYNTAX_NOTICES, type StartupNotice } from "../process/startupNotice";
import {
  DEFAULT_FILE_GAP,
  DEFAULT_HUNK_GAP,
  MAX_REVIEW_GAP,
  MIN_REVIEW_GAP,
  validateReviewGap,
} from "./reviewGap";
import { DEFAULT_SCROLL_OFF, MAX_SCROLL_OFF, MIN_SCROLL_OFF, validateScrollOff } from "./scrollOff";
import { DEFAULT_TAB_WIDTH, validateTabWidth } from "./tabWidth";
import { DEFAULT_WHEEL_SCROLL_LINES, validateWheelScrollLines } from "./wheelScrollLines";
import { canReloadInput } from "./inputReload";
import { findProjectRootCandidate } from "../process/projectRoot";
import { createVcsCatalog, detectVcs } from "../vcs";
import type { VcsCatalog } from "../vcs/types";
import type {
  CustomSyntaxColorsConfig,
  CustomSyntaxScopesConfig,
  NamedCustomThemeConfig,
} from "../../extension-api/types";
import { normalizeExtensionSelectionIds } from "./extensionSelection";
import {
  DEFAULT_AUTO_SPLIT_MIN_WIDTH,
  isLayoutModeInput,
  normalizeLayoutModeInput,
  type CliInput,
  type ConfigurableInput,
  type CommonOptions,
  type CursorLine,
  type LayoutMode,
  type SidebarVisibility,
  type VcsMode,
} from "./commandInputs";

/** Resolved `[extensions]` and `[extension.<id>]` configuration for one invocation. */
export interface ExtensionsConfig {
  /**
   * False when `--no-extensions` or `[extensions] enabled = false` disables loading.
   *
   * Scoped to user extensions. Hunk's bundled tier — the Jujutsu and Sapling
   * backends — always loads: these switches exist to triage extensions you
   * installed, not to drop VCS support.
   */
  enabled: boolean;
  /** Exact extension identities disabled by the user config layer. */
  userDisabled?: readonly string[];
  /** Exact extension identities disabled by the repository config layer. */
  repoDisabled?: readonly string[];
  /** Effective config deny-list, retained for inspection and management UX. */
  disabled?: readonly string[];
  /** Explicit entry paths from the user config layer. */
  paths: string[];
  /** Explicit entry paths contributed by the repo config layer; trust-gated like `.hunk/extensions`. */
  repoPaths: string[];
  /** Per-extension config tables, keyed by extension id. */
  extensionConfigs: Record<string, Record<string, unknown>>;
}

/**
 * One `[keybindings]` entry: the chord(s) to bind a command to, or `false` to unbind it.
 *
 * Command ids are the ones the dispatch table declares — `"hunk.app.quit"`,
 * `"hunk.review.nextHunk"`, or `"<extensionId>.<commandId>"` for an extension
 * command. Resolution against each command's defaults lives in
 * `packages/hunk/src/ui/lib/keymap.ts`.
 */
export type UserKeyBinding = string | readonly string[] | false;

/** The view options a session persists back to config when the reader saves them. */
export interface PersistedViewPreferences {
  mode: LayoutMode;
  theme?: ThemeSelection;
  showLineNumbers: boolean;
  wrapLines: boolean;
  showHunkHeaders: boolean;
  showMenuBar: boolean;
  showAgentNotes: boolean;
  copyDecorations: boolean;
  cursorLine: CursorLine;
}

export const BUILT_IN_THEME_IDS = BUNDLED_SHIKI_THEME_IDS;
// Widen the large literal tuple before formatting it, avoiding TypeScript's deep tuple inference.
const BUILT_IN_THEME_IDS_FOR_MESSAGES: readonly string[] = BUILT_IN_THEME_IDS;
const DEFAULT_THEME_ID = "github-dark-default";
const DEFAULT_CUSTOM_THEME_BASE_ID = "github-dark-default";
const DEFAULT_VIEW_PREFERENCES: PersistedViewPreferences = {
  mode: "auto",
  showLineNumbers: true,
  wrapLines: false,
  showHunkHeaders: true,
  showMenuBar: true,
  showAgentNotes: false,
  copyDecorations: false,
  cursorLine: "row",
};

/** Project resolved launch options into the complete preference shape used by persistence. */
export function persistedViewPreferencesFromOptions(
  options: CommonOptions,
): PersistedViewPreferences {
  return {
    mode: options.mode ?? DEFAULT_VIEW_PREFERENCES.mode,
    ...(options.theme === undefined ? {} : { theme: options.theme }),
    showLineNumbers: options.lineNumbers ?? DEFAULT_VIEW_PREFERENCES.showLineNumbers,
    wrapLines: options.wrapLines ?? DEFAULT_VIEW_PREFERENCES.wrapLines,
    showHunkHeaders: options.hunkHeaders ?? DEFAULT_VIEW_PREFERENCES.showHunkHeaders,
    showMenuBar: options.menuBar ?? DEFAULT_VIEW_PREFERENCES.showMenuBar,
    showAgentNotes: options.agentNotes ?? DEFAULT_VIEW_PREFERENCES.showAgentNotes,
    copyDecorations: options.copyDecorations ?? DEFAULT_VIEW_PREFERENCES.copyDecorations,
    cursorLine: options.cursorLine ?? DEFAULT_VIEW_PREFERENCES.cursorLine,
  };
}

/**
 * Project live view preferences back onto the launch options they came from.
 *
 * The inverse of `persistedViewPreferencesFromOptions`: a review reopened with these options
 * starts with the layout, theme, and toggles the reviewer last had on screen.
 */
export function optionsFromPersistedViewPreferences(
  preferences: PersistedViewPreferences,
): Pick<
  CommonOptions,
  | "mode"
  | "theme"
  | "lineNumbers"
  | "wrapLines"
  | "hunkHeaders"
  | "menuBar"
  | "agentNotes"
  | "copyDecorations"
  | "cursorLine"
> {
  return {
    mode: preferences.mode,
    theme: preferences.theme,
    lineNumbers: preferences.showLineNumbers,
    wrapLines: preferences.wrapLines,
    hunkHeaders: preferences.showHunkHeaders,
    menuBar: preferences.showMenuBar,
    agentNotes: preferences.showAgentNotes,
    copyDecorations: preferences.copyDecorations,
    cursorLine: preferences.cursorLine,
  };
}

const VIEW_PREFERENCES_PROMPT_CONFIG_KEY = "prompt_save_view_preferences";

type PersistedPreferenceValue = string | boolean | ThemeSelection | undefined;

/** Express one preference value in the shape the TOML writer accepts. */
function toWritablePreferenceValue(
  value: Exclude<PersistedPreferenceValue, undefined>,
): TomlWritableValue {
  if (typeof value === "boolean" || typeof value === "string") return value;
  return Object.fromEntries(ADAPTIVE_THEME_SELECTION_KEYS.map((key) => [key, value[key]]));
}

const PERSISTED_VIEW_PREFERENCE_KEYS: Array<{
  configKey: string;
  value: (preferences: PersistedViewPreferences) => PersistedPreferenceValue;
  equals?: (previous: PersistedPreferenceValue, next: PersistedPreferenceValue) => boolean;
}> = [
  {
    configKey: "theme",
    value: (preferences) => preferences.theme,
    equals: (previous, next) =>
      themeSelectionsEqual(
        previous as ThemeSelection | undefined,
        next as ThemeSelection | undefined,
      ),
  },
  { configKey: "mode", value: (preferences) => preferences.mode },
  { configKey: "line_numbers", value: (preferences) => preferences.showLineNumbers },
  { configKey: "wrap_lines", value: (preferences) => preferences.wrapLines },
  { configKey: "hunk_headers", value: (preferences) => preferences.showHunkHeaders },
  { configKey: "menu_bar", value: (preferences) => preferences.showMenuBar },
  { configKey: "agent_notes", value: (preferences) => preferences.showAgentNotes },
  { configKey: "copy_decorations", value: (preferences) => preferences.copyDecorations },
  { configKey: "cursor_line", value: (preferences) => preferences.cursorLine },
];

export interface ConfigResolutionOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Base catalog available before user extensions load. */
  vcsCatalog?: VcsCatalog;
}

export interface ExtensionBootstrapConfigResolution {
  extensions: ExtensionsConfig;
  projectRoot?: string;
  globalConfigPath?: string;
  repoConfigPath?: string;
  startupNotices?: readonly StartupNotice[];
}

export interface ExtensionBootstrapConfigOptions extends ConfigResolutionOptions {
  /** False when a leading host `--no-extensions` flag hard-disables loading. */
  extensionsEnabled?: boolean;
}

const CONFIG_FALLBACK_VCS_ID = "git";
const EMPTY_CONFIG_VCS_CATALOG = createVcsCatalog([], CONFIG_FALLBACK_VCS_ID, []);

export interface ViewPreferenceScope {
  command?: keyof typeof CONFIG_COMMAND_SECTIONS;
  pager?: boolean;
}

export interface HunkConfigResolution<Input extends ConfigurableInput = CliInput> {
  input: Input & { options: CommonOptions };
  /** Config-defined custom themes in declaration order, user layer before repo layer. */
  customThemes: NamedCustomThemeConfig[];
  extensions: ExtensionsConfig;
  /**
   * The user's `[keybindings]` table: command id to chord(s), or `false` to unbind.
   *
   * User layer only. Keys are a property of the machine a person types on, not
   * of the repository under review, so a checkout cannot rearrange the reader's
   * keyboard.
   */
  keybindings: Record<string, UserKeyBinding>;
  /** False when either config layer sets `[feedback] enabled = false`; absent means offered. */
  feedbackEnabled?: boolean;
  /**
   * The `vcs` id a config layer or CLI flag named, when one did.
   *
   * `input.options.vcs` cannot answer this on its own: an explicit
   * `vcs = "git"` and a detected Git checkout resolve to the same string. Later
   * stages need the difference, because an explicit choice outranks detection
   * while a detected one may be revised once extension backends load.
   */
  explicitVcsId?: string;
  startupNotices?: readonly StartupNotice[];
  globalConfigPath?: string;
  /** Project root selected from `.hunk` or the base VCS catalog. */
  projectRoot?: string;
  repoConfigPath?: string;
  viewPreferencesConfigPath?: string;
  viewPreferenceScope?: ViewPreferenceScope;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Accept only the current-line styles the review stream can draw. */
function normalizeCursorLine(value: unknown): CursorLine | undefined {
  return value === "row" || value === "number" || value === "off" ? value : undefined;
}

/**
 * Accept any backend id a config layer names, provisionally.
 *
 * Config resolution runs before user extensions have been imported, so it
 * cannot yet know whether `vcs = "hg"` names a backend this session will have.
 * Rejecting it here discarded the user's explicit choice silently — the session
 * fell back to detection with nothing said, and an installed Mercurial
 * extension never got used no matter how plainly it was asked for.
 *
 * So unknown ids ride through, and `resolveSessionVcsId` reconciles them
 * against the adapters that actually loaded: it keeps the id when a backend
 * owns it, and otherwise falls back to detection *and says so*.
 */
function normalizeVcsMode(value: unknown): VcsMode | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

/** Accept a plain boolean, or `auto` for responsive behavior. */
function normalizeSidebarVisibility(value: unknown): SidebarVisibility | undefined {
  return typeof value === "boolean" || value === "auto" ? value : undefined;
}

/** Accept only plain booleans from config files. */
function normalizeBoolean(value: unknown) {
  return typeof value === "boolean" ? value : undefined;
}

function normalizeThemeSelection(value: unknown, origin: ConfigValueOrigin = {}) {
  const read = readThemeSelection(value, `${origin.section ?? ""}theme`);
  if (read === undefined) {
    return undefined;
  }

  if ("issue" in read) {
    throw new Error(origin.file ? `${read.issue} (${origin.file})` : read.issue);
  }

  return read.selection;
}

/** Accept only plain strings from config files. */
function normalizeString(value: unknown) {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Accept a bounded integer tab width from TOML configuration. */
function normalizeTabWidth(value: unknown) {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error("Expected tab_width to be an integer from 1 to 16.");
  }

  return validateTabWidth(value, "tab_width");
}

/** Accept a positive integer minimum available diff width for split diffs in `auto` mode. */
function normalizeAutoSplitMinWidth(value: unknown) {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error("Expected auto_split_min_width to be a positive integer.");
  }

  return value;
}

/** Accept a bounded integer file or hunk gap from TOML configuration. */
function normalizeReviewGap(value: unknown, key: "file_gap" | "hunk_gap") {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(
      `Expected ${key} to be an integer from ${MIN_REVIEW_GAP} to ${MAX_REVIEW_GAP}.`,
    );
  }

  return validateReviewGap(value, key);
}

/** Accept a bounded integer scrolloff margin from TOML configuration. */
function normalizeScrollOff(value: unknown) {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(
      `Expected scroll_off to be an integer from ${MIN_SCROLL_OFF} to ${MAX_SCROLL_OFF}.`,
    );
  }

  return validateScrollOff(value, "scroll_off");
}

/** Accept `auto` or a bounded integer wheel step from TOML configuration. */
function normalizeWheelScrollLines(value: unknown) {
  if (value === undefined || value === DEFAULT_WHEEL_SCROLL_LINES) {
    return value;
  }

  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error("Expected wheel_scroll_lines to be auto or an integer from 1 to 10.");
  }

  return validateWheelScrollLines(value, "wheel_scroll_lines");
}

/** One top-level configuration key shared by runtime parsing and generated reference docs. */
export interface ConfigReferenceOption {
  readonly key: string;
  readonly property: keyof CommonOptions;
  readonly type: string;
  readonly accepted: string;
  /** Concrete built-in value consumed by runtime resolution and rendered by generated docs. */
  readonly runtimeDefault?: string | number | boolean;
  /** Human-readable default for dynamic behavior such as VCS detection. */
  readonly defaultValue?: string;
  readonly description: string;
  readonly aliases?: readonly { key: string; deprecated?: boolean }[];
  /** Ordered source keys preserve compatibility precedence where an old alias historically won. */
  readonly runtimeKeys?: readonly string[];
  /** Machine-local input preferences do not resolve from repository config. */
  readonly userOnly?: boolean;
}

/**
 * Authoritative top-level preference catalog. Runtime parsing iterates this table, while the docs
 * generator renders the same keys, accepted values, defaults, aliases, and descriptions.
 */
export const CONFIG_REFERENCE_OPTIONS: readonly ConfigReferenceOption[] = [
  {
    key: "mode",
    property: "mode",
    type: "string",
    accepted: "`auto`, `split`, `unified`, or deprecated alias `stack`",
    runtimeDefault: DEFAULT_VIEW_PREFERENCES.mode,
    description:
      "Choose diff layout. `auto` uses split on wide terminals and unified on narrow ones; `split` and `unified` force that layout.",
  },
  {
    key: "auto_split_min_width",
    property: "autoSplitMinWidth",
    type: "integer",
    accepted: "a positive number of terminal columns",
    runtimeDefault: DEFAULT_AUTO_SPLIT_MIN_WIDTH,
    description:
      "Minimum available diff width, in columns, for split diffs in `auto` mode, after side panes and outer padding; narrower diff areas show unified diffs.",
  },
  {
    key: "cursor_line",
    property: "cursorLine",
    type: "string",
    accepted: "`row`, `number`, or `off`",
    runtimeDefault: DEFAULT_VIEW_PREFERENCES.cursorLine,
    description:
      "Mark the current line as a full-row highlight or on its line number. `off` restores plain `j`/`k` scrolling.",
  },
  {
    key: "vcs",
    property: "vcs",
    type: "string",
    accepted: "`git`, `jj`, `sl`, or an id a loaded extension backend registers",
    defaultValue: "detected from the checkout (Git fallback)",
    description:
      "Select the version-control adapter explicitly. An explicit id outranks detection; an id no loaded backend owns falls back to detection with a startup notice.",
  },
  {
    key: "theme",
    property: "theme",
    type: "string or table",
    accepted:
      "`terminal`, `auto`, a built-in theme id, a custom theme id, or a `[theme]` table setting `dark` and `light` (plus an optional `fallback`)",
    runtimeDefault: DEFAULT_THEME_ID,
    description:
      "Select the color theme, or one theme per terminal background. `terminal` follows the terminal palette; `auto` chooses a light or dark GitHub theme from the terminal background (dark fallback). A `[theme]` table follows the terminal between its `dark` and `light` ids, using `fallback` (else `dark`) when the terminal does not report a background.",
  },
  {
    key: "watch",
    property: "watch",
    type: "boolean",
    accepted: "`true` or `false`",
    runtimeDefault: false,
    description: "Reload supported review inputs when their source changes.",
  },
  {
    key: "exclude_untracked",
    property: "excludeUntracked",
    type: "boolean",
    accepted: "`true` or `false`",
    runtimeDefault: false,
    description: "Hide untracked files from working-tree reviews.",
  },
  {
    key: "line_numbers",
    property: "lineNumbers",
    type: "boolean",
    accepted: "`true` or `false`",
    runtimeDefault: DEFAULT_VIEW_PREFERENCES.showLineNumbers,
    description: "Show old and new line-number columns.",
  },
  {
    key: "tab_width",
    property: "tabWidth",
    type: "integer",
    accepted: "1 through 16",
    runtimeDefault: DEFAULT_TAB_WIDTH,
    description: "Set terminal-cell tab stops used for display and wrapping.",
  },
  {
    key: "file_gap",
    property: "fileGap",
    type: "integer",
    accepted: `${MIN_REVIEW_GAP} through ${MAX_REVIEW_GAP}`,
    runtimeDefault: DEFAULT_FILE_GAP,
    description:
      "Rows between files in the review stream, including the `─` rule. `1` keeps the current rule; `0` hides it; larger values add blank rows above it.",
  },
  {
    key: "hunk_gap",
    property: "hunkGap",
    type: "integer",
    accepted: `${MIN_REVIEW_GAP} through ${MAX_REVIEW_GAP}`,
    runtimeDefault: DEFAULT_HUNK_GAP,
    description: "Blank rows before each hunk after the first in a file.",
  },
  {
    key: "scroll_off",
    property: "scrollOff",
    type: "integer",
    accepted: `${MIN_SCROLL_OFF} through ${MAX_SCROLL_OFF}`,
    runtimeDefault: DEFAULT_SCROLL_OFF,
    description:
      "Keep the current line at least this many rows clear of the viewport top/bottom edge while stepping through a diff, like Vim's `scrolloff`.",
  },
  {
    key: "wheel_scroll_lines",
    property: "wheelScrollLines",
    type: "string or integer",
    accepted: "`auto` or 1 through 10",
    runtimeDefault: DEFAULT_WHEEL_SCROLL_LINES,
    description:
      "Set review rows per vertical wheel event. `auto` keeps cadence-based acceleration from one to three rows.",
    userOnly: true,
  },
  {
    key: "wrap_lines",
    property: "wrapLines",
    type: "boolean",
    accepted: "`true` or `false`",
    runtimeDefault: DEFAULT_VIEW_PREFERENCES.wrapLines,
    description: "Wrap long diff lines instead of keeping one visual row.",
  },
  {
    key: "hunk_headers",
    property: "hunkHeaders",
    type: "boolean",
    accepted: "`true` or `false`",
    runtimeDefault: DEFAULT_VIEW_PREFERENCES.showHunkHeaders,
    description: "Show hunk metadata rows in the review stream.",
  },
  {
    key: "menu_bar",
    property: "menuBar",
    type: "boolean",
    accepted: "`true` or `false`",
    runtimeDefault: DEFAULT_VIEW_PREFERENCES.showMenuBar,
    description: "Show the top application menu bar.",
  },
  {
    key: "animations",
    property: "animations",
    type: "boolean",
    accepted: "`true` or `false`",
    runtimeDefault: true,
    description: "Animate panes as they open and close.",
  },
  {
    key: "sidebar",
    property: "sidebar",
    type: "string or boolean",
    accepted: '`"auto"`, `true`, or `false`',
    runtimeDefault: "auto",
    description:
      "Show the files pane if it fits, keep it closed, or let the responsive layout decide. Pager sessions always open with the files pane closed.",
  },
  {
    key: "agent_notes",
    property: "agentNotes",
    type: "boolean",
    accepted: "`true` or `false`",
    runtimeDefault: DEFAULT_VIEW_PREFERENCES.showAgentNotes,
    description: "Show agent notes when a review opens.",
  },
  {
    key: "copy_decorations",
    property: "copyDecorations",
    type: "boolean",
    accepted: "`true` or `false`",
    runtimeDefault: DEFAULT_VIEW_PREFERENCES.copyDecorations,
    description: "Include diff signs and line numbers in copied selections.",
  },
  {
    key: VIEW_PREFERENCES_PROMPT_CONFIG_KEY,
    property: "promptSaveViewPreferences",
    type: "boolean",
    accepted: "`true` or `false`",
    runtimeDefault: true,
    description: "Ask before discarding view changes that can be persisted.",
  },
  {
    key: "transparent_background",
    property: "transparentBackground",
    type: "boolean",
    accepted: "`true` or `false`",
    runtimeDefault: false,
    description: "Let the terminal background show through Hunk surfaces.",
    aliases: [{ key: "transparentBackground", deprecated: true }],
    runtimeKeys: ["transparentBackground", "transparent_background"],
  },
  {
    key: "color_moved",
    property: "colorMoved",
    type: "boolean",
    accepted: "`true` or `false`",
    defaultValue: "not set; Git uses its diff.colorMoved setting",
    description:
      "Request moved-line coloring for Git reviews. `true` requests zebra coloring when Git has no diff.colorMoved setting; an explicit Git setting takes precedence, even when this preference is false.",
  },
] as const;

/** Command-specific TOML tables accepted by the runtime resolver. */
export const CONFIG_COMMAND_SECTIONS = {
  open: "complete documents and directory browsing (`hunk open`)",
  vcs: "working-tree and target reviews (`hunk diff`)",
  show: "commit and target display reviews (`hunk show`)",
  "stash-show": "stash reviews (`hunk stash show`)",
  diff: "two-file comparisons (`hunk diff --files <left> <right>`)",
  patch: "patch-file reviews (`hunk patch`)",
  difftool: "Git difftool pair reviews (`hunk difftool`)",
} as const satisfies Record<ConfigurableInput["kind"], string>;

/** Reference metadata for the root-only custom-theme tables. */
export const CONFIG_REFERENCE_CUSTOM_THEME = {
  table: "custom_theme",
  baseValues: BUILT_IN_THEME_IDS,
  defaultBase: DEFAULT_CUSTOM_THEME_BASE_ID,
  legacyBaseAliases: LEGACY_THEME_ID_ALIASES,
  colorKeys: CUSTOM_THEME_COLOR_KEYS,
  legacySyntaxColorKeys: LEGACY_CUSTOM_SYNTAX_COLOR_KEYS,
  syntaxScopesTable: "custom_theme.syntax_scopes",
  legacySyntaxTable: "custom_theme.syntax",
  /** Multi-theme tables; each `[themes.<id>]` accepts the same keys as `[custom_theme]`. */
  namedThemeTable: "themes",
} as const;

/** One TOML key inside a named section table, shared by runtime parsing and generated docs. */
export interface ConfigReferenceSectionKey {
  readonly key: string;
  readonly type: string;
  readonly accepted: string;
  readonly defaultValue?: string;
  readonly description: string;
}

/**
 * Reference metadata for the extension tables `readExtensionsLayer` parses.
 *
 * These live outside `CONFIG_REFERENCE_OPTIONS` because they are section tables
 * rather than layered `CommonOptions` preference keys, but they are cataloged
 * here for the same reason: the generated reference and the parser should never
 * be able to disagree about which extension settings exist.
 */
export const CONFIG_REFERENCE_EXTENSIONS = {
  table: "extensions",
  perExtensionTable: "extension",
  keys: [
    {
      key: "extensions.enabled",
      type: "boolean",
      accepted: "`true` or `false`",
      defaultValue: "`true`",
      description:
        "Load user extensions. `--no-extensions` forces this off for one run, and bundled VCS backends stay loaded either way.",
    },
    {
      key: "extensions.paths",
      type: "array of strings",
      accepted: "entry file or directory paths",
      defaultValue: "`[]`",
      description:
        "Extension entry points loaded at startup. Paths a repository config contributes are trust-gated before they run.",
    },
    {
      key: "extensions.disabled",
      type: "array of strings",
      accepted: "exact extension identities",
      defaultValue: "`[]`",
      description:
        "Disable selectable bundled or user extensions before their factories or modules execute. User and repository lists combine as a union.",
    },
  ] as const satisfies readonly ConfigReferenceSectionKey[],
} as const;

/** Reference metadata for the `[feedback]` table `readFeedbackEnabled` parses. */
export const CONFIG_REFERENCE_FEEDBACK = {
  table: "feedback",
  keys: [
    {
      key: "feedback.enabled",
      type: "boolean",
      accepted: "`true` or `false`",
      defaultValue: "`true`",
      description:
        "Offer Help → Send feedback and `hunk feedback`. Feedback is never sent without confirming it; `false` removes the entry entirely. A repository config can turn it off but not back on.",
    },
  ] as const satisfies readonly ConfigReferenceSectionKey[],
} as const;

/**
 * Accept only #rrggbb theme colors and report the failing TOML key path.
 *
 * The rule itself lives in `./theme/customThemes` so config tables and extension
 * `registerTheme` calls cannot drift apart; only the error wording — which
 * names the TOML key the user actually wrote — belongs to this layer.
 */
function normalizeThemeColor(value: unknown, keyPath: string) {
  if (value === undefined) {
    return undefined;
  }

  if (describeThemeColorIssue(value)) {
    throw new Error(`Expected ${keyPath} to be a hex color like #112233.`);
  }

  return normalizeThemeColorValue(value as string);
}

/** Accept only built-in theme ids as the base one config-defined theme inherits from. */
function normalizeCustomThemeBase(value: unknown, keyPath: string) {
  if (value === undefined) {
    return undefined;
  }

  const resolved = resolveThemeBase(value);
  if ("issue" in resolved) {
    throw new Error(
      `Expected ${keyPath}.base to be a built-in theme id. Known themes: ${BUILT_IN_THEME_IDS_FOR_MESSAGES.join(", ")}.`,
    );
  }

  return resolved.base;
}

/** Read the deprecated semantic colors retained for one compatibility release window. */
function readLegacyCustomSyntaxColors(
  source: Record<string, unknown>,
  keyPath: string,
): CustomSyntaxColorsConfig | undefined {
  const syntax: CustomSyntaxColorsConfig = {};

  for (const key of LEGACY_CUSTOM_SYNTAX_COLOR_KEYS) {
    const value = normalizeThemeColor(source[key], `${keyPath}.syntax.${key}`);
    if (value !== undefined) {
      syntax[key] = value;
    }
  }

  return Object.keys(syntax).length > 0 ? syntax : undefined;
}

/** Read exact Shiki/TextMate scope colors from a theme's `syntax_scopes` TOML table. */
function readCustomSyntaxScopes(
  source: Record<string, unknown>,
  keyPath: string,
): CustomSyntaxScopesConfig | undefined {
  const syntaxScopes: CustomSyntaxScopesConfig = {};

  for (const [scope, rawColor] of Object.entries(source)) {
    if (scope.trim().length === 0) {
      throw new Error(`Expected ${keyPath}.syntax_scopes keys to be non-empty Shiki scopes.`);
    }

    const color = normalizeThemeColor(rawColor, `${keyPath}.syntax_scopes.${scope}`);
    if (color !== undefined) {
      syntaxScopes[scope] = color;
    }
  }

  return Object.keys(syntaxScopes).length > 0 ? syntaxScopes : undefined;
}

interface CustomThemeTable {
  theme: NamedCustomThemeConfig;
  usesLegacySyntax: boolean;
}

/**
 * Read one custom theme TOML table into a named theme.
 *
 * `keyPath` is the table's own path (`custom_theme` or `themes.<id>`) so every
 * validation error names the key the user actually wrote.
 */
function readCustomThemeTable(
  source: Record<string, unknown>,
  id: string,
  keyPath: string,
): CustomThemeTable {
  const legacySyntaxSource = source.syntax;
  if (legacySyntaxSource !== undefined && !isRecord(legacySyntaxSource)) {
    throw new Error(`Expected ${keyPath}.syntax to contain a TOML table.`);
  }

  const syntaxScopesSource = source.syntax_scopes;
  if (syntaxScopesSource !== undefined && !isRecord(syntaxScopesSource)) {
    throw new Error(`Expected ${keyPath}.syntax_scopes to contain a TOML table.`);
  }

  const theme: NamedCustomThemeConfig = {
    id,
    base: normalizeCustomThemeBase(source.base, keyPath),
  };
  const label = normalizeString(source.label);
  if (label !== undefined) {
    theme.label = label;
  }

  for (const key of CUSTOM_THEME_COLOR_KEYS) {
    const value = normalizeThemeColor(source[key], `${keyPath}.${key}`);
    if (value !== undefined) {
      theme[key] = value;
    }
  }

  const legacySyntax = isRecord(legacySyntaxSource)
    ? readLegacyCustomSyntaxColors(legacySyntaxSource, keyPath)
    : undefined;
  const exactSyntaxScopes = isRecord(syntaxScopesSource)
    ? readCustomSyntaxScopes(syntaxScopesSource, keyPath)
    : undefined;
  const syntaxScopes = resolveSyntaxScopeOverrides(legacySyntax, exactSyntaxScopes);
  if (syntaxScopes) {
    // Normalize legacy config at the boundary so every runtime highlighter uses raw scopes only.
    theme.syntaxScopes = syntaxScopes;
  }

  return {
    theme,
    usesLegacySyntax: Boolean(legacySyntax),
  };
}

interface CustomThemeLayer {
  /** `[custom_theme]` first, then `[themes.<id>]` tables in file order. */
  themes: NamedCustomThemeConfig[];
  usesLegacySyntax: boolean;
  notices: StartupNotice[];
}

/** Read every custom theme one config layer declares, skipping unusable ids with a notice. */
function readCustomThemes(source: Record<string, unknown>): CustomThemeLayer {
  const themes: NamedCustomThemeConfig[] = [];
  const notices: StartupNotice[] = [];
  let usesLegacySyntax = false;

  const legacyThemeSource = source.custom_theme;
  if (legacyThemeSource !== undefined && !isRecord(legacyThemeSource)) {
    throw new Error("Expected custom_theme to contain a TOML table.");
  }

  if (isRecord(legacyThemeSource)) {
    const read = readCustomThemeTable(legacyThemeSource, LEGACY_CUSTOM_THEME_ID, "custom_theme");
    themes.push(read.theme);
    usesLegacySyntax ||= read.usesLegacySyntax;
  }

  const namedThemeSource = source.themes;
  if (namedThemeSource !== undefined && !isRecord(namedThemeSource)) {
    throw new Error("Expected themes to contain named TOML tables.");
  }

  if (isRecord(namedThemeSource)) {
    for (const [id, table] of Object.entries(namedThemeSource)) {
      if (!isRecord(table)) {
        throw new Error(`Expected [themes.${id}] to contain a TOML table.`);
      }

      const issue = describeCustomThemeIdIssue(id);
      if (issue) {
        notices.push(createInvalidThemeIdNotice("config", id, issue));
        continue;
      }

      // The original single-slot table keeps the `custom` id it has always owned.
      if (themes.some((theme) => theme.id === id)) {
        notices.push(createThemeCollisionNotice("config", id, "[custom_theme]"));
        continue;
      }

      const read = readCustomThemeTable(table, id, `themes.${id}`);
      themes.push(read.theme);
      usesLegacySyntax ||= read.usesLegacySyntax;
    }
  }

  return { themes, usesLegacySyntax, notices };
}

/** Merge two layers of one theme while keeping exact syntax scope overrides field-based. */
function mergeCustomTheme(
  base: NamedCustomThemeConfig,
  overrides: NamedCustomThemeConfig,
): NamedCustomThemeConfig {
  return {
    ...base,
    ...overrides,
    id: base.id,
    base: overrides.base ?? base.base ?? DEFAULT_CUSTOM_THEME_BASE_ID,
    label: overrides.label ?? base.label,
    syntaxScopes:
      base.syntaxScopes || overrides.syntaxScopes
        ? {
            ...base.syntaxScopes,
            ...overrides.syntaxScopes,
          }
        : undefined,
  };
}

/**
 * Layer one config layer's themes over the themes resolved so far.
 *
 * Same-id themes merge field by field with the later layer winning, exactly
 * like every other layered option; new ids keep their declaration order.
 */
function mergeCustomThemeLayer(
  base: NamedCustomThemeConfig[],
  overrides: readonly NamedCustomThemeConfig[],
): NamedCustomThemeConfig[] {
  const merged = [...base];

  for (const override of overrides) {
    const index = merged.findIndex((theme) => theme.id === override.id);
    if (index < 0) {
      merged.push(override);
      continue;
    }

    merged[index] = mergeCustomTheme(merged[index]!, override);
  }

  return merged;
}

/**
 * Combine config-sourced startup notices.
 *
 * Returns the shared legacy-notice array identity when nothing else needs
 * reporting, so unchanged config reloads do not restart the notice queue.
 */
function buildConfigStartupNotices(
  usesLegacyCustomSyntax: boolean,
  configNotices: readonly StartupNotice[],
): readonly StartupNotice[] | undefined {
  if (configNotices.length === 0) {
    return usesLegacyCustomSyntax ? LEGACY_CUSTOM_SYNTAX_NOTICES : undefined;
  }

  return usesLegacyCustomSyntax
    ? [...LEGACY_CUSTOM_SYNTAX_NOTICES, ...configNotices]
    : [...configNotices];
}

/** One config layer's extension settings, before user/repo layers are merged. */
interface ExtensionsLayer {
  enabled?: boolean;
  paths: string[];
  disabled: string[];
  extensionConfigs: Record<string, Record<string, unknown>>;
}

/** Accept only non-empty strings from a TOML string array, ignoring other entries. */
function normalizeStringArray(value: unknown) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
}

/**
 * Read one config layer's `[extensions]` section and its `[extension.<id>]` tables.
 *
 * Per-extension tables stay opaque `Record<string, unknown>` payloads: they
 * belong to the extension, not to Hunk, so unknown keys pass straight through.
 */
function readExtensionsLayer(source: Record<string, unknown>): ExtensionsLayer {
  const extensionsSource = source.extensions;
  if (extensionsSource !== undefined && !isRecord(extensionsSource)) {
    throw new Error("Expected extensions to contain a TOML table.");
  }

  const perExtensionSource = source.extension;
  if (perExtensionSource !== undefined && !isRecord(perExtensionSource)) {
    throw new Error("Expected extension to contain per-extension TOML tables.");
  }

  const extensionConfigs: Record<string, Record<string, unknown>> = {};
  if (isRecord(perExtensionSource)) {
    for (const [extensionId, table] of Object.entries(perExtensionSource)) {
      if (!isRecord(table)) {
        throw new Error(`Expected [extension.${extensionId}] to contain a TOML table.`);
      }

      extensionConfigs[extensionId] = table;
    }
  }

  return {
    enabled: isRecord(extensionsSource) ? normalizeBoolean(extensionsSource.enabled) : undefined,
    paths: isRecord(extensionsSource) ? normalizeStringArray(extensionsSource.paths) : [],
    disabled: isRecord(extensionsSource)
      ? normalizeExtensionSelectionIds(normalizeStringArray(extensionsSource.disabled))
      : [],
    extensionConfigs,
  };
}

/** One config layer's `[keybindings]` table, with the entries it could not use. */
interface KeybindingsLayer {
  bindings: Record<string, UserKeyBinding>;
  /** Command ids whose value was neither a chord, a list of chords, nor `false`. */
  unusableIds: string[];
}

/**
 * Read one config layer's `[keybindings]` table.
 *
 * Values stay close to what TOML can express: a chord, a list of chords, or
 * `false` to unbind. Whether the ids name real commands is not knowable here —
 * extension commands do not exist until extensions load — so id validation
 * belongs to keymap resolution, and this layer only rejects shapes.
 */
function readKeybindingsLayer(source: Record<string, unknown>): KeybindingsLayer {
  const keybindingsSource = source.keybindings;
  if (keybindingsSource !== undefined && !isRecord(keybindingsSource)) {
    throw new Error("Expected keybindings to contain a TOML table.");
  }

  const bindings: Record<string, UserKeyBinding> = {};
  const unusableIds: string[] = [];
  if (!isRecord(keybindingsSource)) {
    return { bindings, unusableIds };
  }

  for (const [commandId, value] of Object.entries(keybindingsSource)) {
    if (value === false || typeof value === "string") {
      bindings[commandId] = value;
      continue;
    }

    if (Array.isArray(value) && value.every((entry) => typeof entry === "string")) {
      bindings[commandId] = value as string[];
      continue;
    }

    unusableIds.push(commandId);
  }

  return { bindings, unusableIds };
}

/** Report `[keybindings]` entries whose value Hunk could not read as a binding. */
function createUnusableKeybindingNotice(unusableIds: readonly string[]): StartupNotice | undefined {
  if (unusableIds.length === 0) {
    return undefined;
  }

  const listed = sanitizeTerminalLine([...unusableIds].sort().join(", "));
  return {
    key: `keybindings:unusable:${listed}`,
    message:
      `Ignored [keybindings] entries with unsupported values: ${listed}. ` +
      "Use a chord string, a list of chords, or false to unbind.",
  };
}

/**
 * Report the extensions whose settings the repository under review contributes.
 *
 * `[extension.<id>]` tables merge repo-over-user by id, with no notion of where
 * the extension itself was installed from, so a repository can steer the
 * configuration of a globally installed extension. Repo-level tuning of a
 * shared extension is a legitimate team workflow, so this is surfaced rather
 * than blocked — but it is surfaced, because that config can carry
 * exec-adjacent values such as binary paths.
 */
function createRepoExtensionConfigNotice(
  repoExtensionConfigs: Record<string, Record<string, unknown>>,
): StartupNotice | undefined {
  const ids = Object.entries(repoExtensionConfigs)
    .filter(([, table]) => Object.keys(table).length > 0)
    .map(([extensionId]) => extensionId)
    .sort();
  if (ids.length === 0) {
    return undefined;
  }

  // Table names come from the repo, so they are untrusted terminal-bound text.
  const listed = sanitizeTerminalLine(ids.join(", "));
  return {
    key: `extension:repo-config:${listed}`,
    message: `Repo config overrides settings for extension(s): ${listed}`,
  };
}

/** Merge two per-extension config maps so repo tables override user tables key by key. */
function mergeExtensionConfigs(
  base: Record<string, Record<string, unknown>>,
  overrides: Record<string, Record<string, unknown>>,
) {
  const merged: Record<string, Record<string, unknown>> = { ...base };
  for (const [extensionId, table] of Object.entries(overrides)) {
    merged[extensionId] = { ...merged[extensionId], ...table };
  }

  return merged;
}

/** Merge user and repo extension layers while honoring the invocation hard-off switch. */
function resolveExtensionsConfig(
  userLayer: ExtensionsLayer,
  repoLayer: ExtensionsLayer,
  extensionsEnabled: boolean | undefined,
): ExtensionsConfig {
  const disabled = normalizeExtensionSelectionIds([...userLayer.disabled, ...repoLayer.disabled]);
  return {
    enabled: extensionsEnabled === false ? false : (repoLayer.enabled ?? userLayer.enabled ?? true),
    ...(userLayer.disabled.length > 0 ? { userDisabled: userLayer.disabled } : {}),
    ...(repoLayer.disabled.length > 0 ? { repoDisabled: repoLayer.disabled } : {}),
    ...(disabled.length > 0 ? { disabled } : {}),
    paths: userLayer.paths,
    repoPaths: repoLayer.paths,
    extensionConfigs: mergeExtensionConfigs(userLayer.extensionConfigs, repoLayer.extensionConfigs),
  };
}

interface ConfigValueOrigin {
  file?: string;
  section?: string;
}

/** Normalize one cataloged config value according to its runtime property. */
function normalizeConfigReferenceValue(
  property: keyof CommonOptions,
  value: unknown,
  origin: ConfigValueOrigin = {},
) {
  switch (property) {
    case "mode":
      return isLayoutModeInput(value) ? normalizeLayoutModeInput(value) : undefined;
    case "autoSplitMinWidth":
      return normalizeAutoSplitMinWidth(value);
    case "cursorLine":
      return normalizeCursorLine(value);
    case "vcs":
      return normalizeVcsMode(value);
    case "theme":
      return normalizeThemeSelection(value, origin);
    case "tabWidth":
      return normalizeTabWidth(value);
    case "fileGap":
      return normalizeReviewGap(value, "file_gap");
    case "hunkGap":
      return normalizeReviewGap(value, "hunk_gap");
    case "scrollOff":
      return normalizeScrollOff(value);
    case "wheelScrollLines":
      return normalizeWheelScrollLines(value);
    case "sidebar":
      return normalizeSidebarVisibility(value);
    default:
      return normalizeBoolean(value);
  }
}

/** Read the view preferences stored at one TOML object level. */
interface ReadConfigPreferencesOptions extends ConfigValueOrigin {
  /** Whether keys that only the user config may set are honored at this level. */
  includeUserOnly?: boolean;
}

function readConfigPreferences(
  source: Record<string, unknown>,
  { includeUserOnly = true, ...origin }: ReadConfigPreferencesOptions = {},
): CommonOptions {
  const preferences: CommonOptions = {};
  const mutable = preferences as Record<string, unknown>;

  for (const option of CONFIG_REFERENCE_OPTIONS) {
    if (option.userOnly && !includeUserOnly) {
      continue;
    }

    const runtimeKeys = option.runtimeKeys ?? [
      option.key,
      ...(option.aliases?.map(({ key }) => key) ?? []),
    ];
    let normalized: unknown;
    for (const key of runtimeKeys) {
      normalized = normalizeConfigReferenceValue(option.property, source[key], origin);
      if (normalized !== undefined) {
        break;
      }
    }
    mutable[option.property] = normalized;
  }

  return preferences;
}

/** Build concrete preference defaults from the same catalog rendered by generated docs. */
function buildDefaultConfigPreferences(cwd: string, vcsCatalog: VcsCatalog): CommonOptions {
  const defaults: CommonOptions = { vcs: detectRepoVcsMode(cwd, vcsCatalog) };
  const mutable = defaults as Record<string, unknown>;
  for (const option of CONFIG_REFERENCE_OPTIONS) {
    if (option.runtimeDefault !== undefined) {
      mutable[option.property] = option.runtimeDefault;
    }
  }
  return defaults;
}

/** Merge partial preference layers with right-hand overrides taking precedence. */
function mergeOptions(base: CommonOptions, overrides: CommonOptions): CommonOptions {
  return {
    ...base,
    mode: overrides.mode ?? base.mode,
    autoSplitMinWidth: overrides.autoSplitMinWidth ?? base.autoSplitMinWidth,
    cursorLine: overrides.cursorLine ?? base.cursorLine,
    vcs: overrides.vcs ?? base.vcs,
    theme: overrides.theme ?? base.theme,
    agentContext: overrides.agentContext ?? base.agentContext,
    pager: overrides.pager ?? base.pager,
    watch: overrides.watch ?? base.watch,
    experimental: overrides.experimental ?? base.experimental,
    excludeUntracked: overrides.excludeUntracked ?? base.excludeUntracked,
    lineNumbers: overrides.lineNumbers ?? base.lineNumbers,
    tabWidth: overrides.tabWidth ?? base.tabWidth,
    fileGap: overrides.fileGap ?? base.fileGap,
    hunkGap: overrides.hunkGap ?? base.hunkGap,
    scrollOff: overrides.scrollOff ?? base.scrollOff,
    wheelScrollLines: overrides.wheelScrollLines ?? base.wheelScrollLines,
    wrapLines: overrides.wrapLines ?? base.wrapLines,
    hunkHeaders: overrides.hunkHeaders ?? base.hunkHeaders,
    menuBar: overrides.menuBar ?? base.menuBar,
    animations: overrides.animations ?? base.animations,
    sidebar: overrides.sidebar ?? base.sidebar,
    agentNotes: overrides.agentNotes ?? base.agentNotes,
    copyDecorations: overrides.copyDecorations ?? base.copyDecorations,
    promptSaveViewPreferences:
      overrides.promptSaveViewPreferences ?? base.promptSaveViewPreferences,
    transparentBackground: overrides.transparentBackground ?? base.transparentBackground,
    colorMoved: overrides.colorMoved ?? base.colorMoved,
    extensions: overrides.extensions ?? base.extensions,
    extensionPaths: overrides.extensionPaths ?? base.extensionPaths,
    extensionSelectionOverrides:
      overrides.extensionSelectionOverrides ?? base.extensionSelectionOverrides,
  };
}

/** Apply one parsed config object, including command/pager sections, to the current invocation. */
function resolveConfigLayer(
  source: Record<string, unknown>,
  input: ConfigurableInput,
  { file, includeUserOnly = true }: { file?: string; includeUserOnly?: boolean } = {},
): CommonOptions {
  let resolved = readConfigPreferences(source, { file, includeUserOnly });

  const commandSection = CONFIG_COMMAND_SECTIONS[input.kind] ? source[input.kind] : undefined;
  if (isRecord(commandSection)) {
    resolved = mergeOptions(
      resolved,
      readConfigPreferences(commandSection, { file, includeUserOnly, section: `${input.kind}.` }),
    );
  }

  const pagerSection = source.pager;
  if (input.options.pager && isRecord(pagerSection)) {
    resolved = mergeOptions(
      resolved,
      readConfigPreferences(pagerSection, { file, includeUserOnly, section: "pager." }),
    );
  }

  return resolved;
}

/** Return false only when one config layer explicitly sets `[feedback] enabled = false`. */
function readFeedbackLayerDisabled(source: Record<string, unknown> | undefined) {
  const table = source?.feedback;
  return isRecord(table) && table.enabled === false;
}

/**
 * Resolve whether feedback is offered. Either layer can turn it off and neither can force it on,
 * so a repository can opt its contributors out but cannot override a person's own `false`.
 */
function readFeedbackEnabled(sources: ConfigSources) {
  return (
    !readFeedbackLayerDisabled(sources.userConfig) && !readFeedbackLayerDisabled(sources.repoConfig)
  );
}

/** Resolve only the `[feedback]` table, for `hunk feedback`, which needs no review config. */
export function resolveFeedbackEnabled({
  cwd = process.cwd(),
  env = process.env,
  vcsCatalog = EMPTY_CONFIG_VCS_CATALOG,
}: ConfigResolutionOptions = {}) {
  return readFeedbackEnabled(readConfigSources(cwd, env, vcsCatalog));
}

/** Choose the VCS backend that best matches the discovered checkout. */
function detectRepoVcsMode(cwd: string, vcsCatalog: VcsCatalog): VcsMode {
  return detectVcs(cwd, vcsCatalog)?.id ?? vcsCatalog.defaultAdapterId;
}

/** Parse one TOML config file into a plain object. */
function readTomlRecord(path: string) {
  if (!fs.existsSync(path)) {
    return {};
  }

  const parsed = Bun.TOML.parse(fs.readFileSync(path, "utf8"));
  if (!isRecord(parsed)) {
    throw new Error(`Expected ${path} to contain a TOML object.`);
  }

  return parsed;
}

/** Read a config file if it already exists. */
function readConfigSource(configPath: string) {
  return fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "";
}

/** Resolve the config file path used for interactive persistence. */
function resolveWritableConfigPath(configuredPath: string | undefined, env: NodeJS.ProcessEnv) {
  const configPath = configuredPath ?? resolveGlobalConfigPath(env);
  if (!configPath) {
    throw new Error("Could not resolve a config path because HOME/XDG_CONFIG_HOME is unset.");
  }

  return configPath;
}

/** Follow a config symlink chain to the file a save should replace, even when the final target is missing. */
function resolveConfigWriteTarget(configPath: string) {
  let target = configPath;
  for (let hops = 0; hops < 40; hops += 1) {
    let stats: fs.Stats;
    try {
      stats = fs.lstatSync(target);
    } catch {
      return target;
    }
    if (!stats.isSymbolicLink()) return target;
    target = resolve(dirname(target), fs.readlinkSync(target));
  }
  throw new HunkUserError(`Could not update ${configPath} because its symlinks form a loop.`);
}

/**
 * Write an updated config source through a sibling temp file so a crash never leaves it
 * half-written. Saves write through a symlinked config to its target, and the replacement keeps the
 * existing file's permission bits; the temp file stays owner-only until it has those bits, so a
 * private config is never readable by others mid-save.
 */
function writeConfigSource(configPath: string, source: string) {
  const targetPath = resolveConfigWriteTarget(configPath);
  fs.mkdirSync(dirname(targetPath), { recursive: true });
  const existingMode = fs.existsSync(targetPath)
    ? fs.statSync(targetPath).mode & 0o7777
    : undefined;

  const stagingPath = `${targetPath}.${process.pid}.tmp`;
  fs.rmSync(stagingPath, { force: true });
  try {
    const fd = fs.openSync(stagingPath, "wx", existingMode === undefined ? 0o666 : 0o600);
    try {
      if (existingMode !== undefined) fs.fchmodSync(fd, existingMode);
      fs.writeFileSync(fd, source);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(stagingPath, targetPath);
  } finally {
    fs.rmSync(stagingPath, { force: true });
  }
}

interface ConfigEdit {
  configKey: string;
  value: TomlWritableValue;
}

/**
 * Pick the table whose `key` the current invocation actually reads, so a save updates an effective
 * `[pager]` or command-scoped value instead of adding a root value it would still override. Scope
 * comes from the parsed config, so dotted (`diff.theme = …`) and inline (`diff = { … }`) forms are
 * found too; the source writer then rejects the forms it cannot rewrite.
 */
function chooseConfigEditTable(
  parsed: Record<string, unknown>,
  scope: ViewPreferenceScope | undefined,
  key: string,
) {
  const candidates: string[][] = [
    ...(scope?.pager ? [["pager"]] : []),
    ...(scope?.command ? [[scope.command]] : []),
  ];
  return (
    candidates.find((table) => {
      const section = parsed[table[0]!];
      return isRecord(section) && Object.hasOwn(section, key);
    }) ?? []
  );
}

function expectedParsedValue(value: TomlWritableValue): unknown {
  if (typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}

/** Set one nested key on a parsed TOML object, creating intermediate tables. */
function setParsedValue(target: Record<string, unknown>, path: readonly string[], value: unknown) {
  let cursor = target;
  for (const segment of path.slice(0, -1)) {
    const next = cursor[segment];
    if (!isRecord(next)) {
      cursor[segment] = {};
    }
    cursor = cursor[segment] as Record<string, unknown>;
  }
  cursor[path[path.length - 1]!] = value;
}

/** Apply config edits to the file at `configPath` and write the result only after proving it. */
function writeConfigEdits(
  configPath: string,
  edits: readonly ConfigEdit[],
  scope: ViewPreferenceScope | undefined,
) {
  const source = readConfigSource(configPath);
  let expected: Record<string, unknown>;
  try {
    const parsed = source.length > 0 ? Bun.TOML.parse(source) : {};
    if (!isRecord(parsed)) throw new Error("Expected a TOML table.");
    expected = structuredClone(parsed);
  } catch (error) {
    throw new HunkUserError(`Could not update ${configPath} because it is not valid TOML.`, [
      error instanceof Error ? error.message : String(error),
    ]);
  }

  const unsafe = (keyPath: string) =>
    new HunkUserError(
      `Could not update ${keyPath} in ${configPath} without changing the rest of the file, so it was left as it was.`,
      [`Set ${keyPath} in ${configPath} by hand.`],
    );
  let next = source;
  for (const edit of edits) {
    const table = chooseConfigEditTable(expected, scope, edit.configKey);
    const keyPath = [...table, edit.configKey].join(".");
    const updated = upsertTomlValue(next, table, edit.configKey, edit.value);
    if (updated === null) throw unsafe(keyPath);
    next = updated;
    setParsedValue(expected, [...table, edit.configKey], expectedParsedValue(edit.value));
  }
  if (next === source) return;

  let reparsed: unknown;
  try {
    reparsed = Bun.TOML.parse(next);
  } catch {
    throw unsafe(edits.map((edit) => edit.configKey).join(", "));
  }
  if (!Bun.deepEquals(reparsed, expected, true)) {
    throw unsafe(edits.map((edit) => edit.configKey).join(", "));
  }
  writeConfigSource(configPath, next);
}

/** One view preference the quit prompt would rewrite, as TOML assignment text. */
export interface ViewPreferenceChange {
  configKey: string;
  previousValue: string;
  nextValue: string;
}

/**
 * Diff two view-preference snapshots into the TOML assignments
 * `saveGlobalViewPreferences` would rewrite, so prompt UI and persistence
 * stay derived from the same key table.
 */
export function diffPersistedViewPreferences(
  previous: PersistedViewPreferences,
  next: PersistedViewPreferences,
): ViewPreferenceChange[] {
  const changes: ViewPreferenceChange[] = [];
  for (const key of PERSISTED_VIEW_PREFERENCE_KEYS) {
    const previousValue = key.value(previous);
    const nextValue = key.value(next);
    const unchanged = key.equals
      ? key.equals(previousValue, nextValue)
      : previousValue === nextValue;
    if (unchanged) {
      continue;
    }

    changes.push({
      configKey: key.configKey,
      previousValue:
        previousValue === undefined
          ? "unset"
          : serializeTomlValue(toWritablePreferenceValue(previousValue)),
      nextValue:
        nextValue === undefined
          ? "unset"
          : serializeTomlValue(toWritablePreferenceValue(nextValue)),
    });
  }

  return changes;
}

export interface SaveViewPreferencesOptions extends Pick<ConfigResolutionOptions, "env"> {
  configPath?: string;
  baseline?: PersistedViewPreferences;
  scope?: ViewPreferenceScope;
}

/** Persist accepted in-app view preferences to the selected Hunk config file. */
export function saveGlobalViewPreferences(
  preferences: PersistedViewPreferences,
  {
    configPath: configuredPath,
    env = process.env,
    baseline,
    scope,
  }: SaveViewPreferencesOptions = {},
) {
  const configPath = resolveWritableConfigPath(configuredPath, env);
  const edits: ConfigEdit[] = [];
  for (const key of PERSISTED_VIEW_PREFERENCE_KEYS) {
    const value = key.value(preferences);
    if (value === undefined) continue;
    if (baseline) {
      const previous = key.value(baseline);
      if (key.equals ? key.equals(previous, value) : previous === value) continue;
    }
    edits.push({ configKey: key.configKey, value: toWritablePreferenceValue(value) });
  }

  writeConfigEdits(configPath, edits, scope);
  return configPath;
}

/** Persist whether Hunk should prompt before discarding changed view preferences. */
export function saveViewPreferencesPromptPreference(
  promptSaveViewPreferences: boolean,
  {
    configPath: configuredPath,
    env = process.env,
  }: Pick<ConfigResolutionOptions, "env"> & { configPath?: string } = {},
) {
  const configPath = resolveWritableConfigPath(configuredPath, env);
  writeConfigEdits(
    configPath,
    [{ configKey: VIEW_PREFERENCES_PROMPT_CONFIG_KEY, value: promptSaveViewPreferences }],
    undefined,
  );
  return configPath;
}

interface ConfigSources {
  projectRoot?: string;
  globalConfigPath?: string;
  repoConfigPath?: string;
  userConfig?: Record<string, unknown>;
  repoConfig?: Record<string, unknown>;
}

/** Read the user and selected-project config sources once for one resolution pass. */
function readConfigSources(
  cwd: string,
  env: NodeJS.ProcessEnv,
  vcsCatalog: VcsCatalog,
): ConfigSources {
  const projectRoot = findProjectRootCandidate(cwd, vcsCatalog);
  const repoConfigPath = projectRoot ? join(projectRoot, ".hunk", "config.toml") : undefined;
  const globalConfigPath = resolveGlobalConfigPath(env);
  return {
    projectRoot,
    globalConfigPath,
    repoConfigPath,
    userConfig: globalConfigPath ? readTomlRecord(globalConfigPath) : undefined,
    repoConfig: repoConfigPath ? readTomlRecord(repoConfigPath) : undefined,
  };
}

/** Resolve only the config needed to discover an unknown extension CLI command. */
export function resolveExtensionBootstrapConfig({
  cwd = process.cwd(),
  env = process.env,
  vcsCatalog = EMPTY_CONFIG_VCS_CATALOG,
  extensionsEnabled,
}: ExtensionBootstrapConfigOptions = {}): ExtensionBootstrapConfigResolution {
  const sources = readConfigSources(cwd, env, vcsCatalog);
  const userLayer = sources.userConfig
    ? readExtensionsLayer(sources.userConfig)
    : { paths: [], disabled: [], extensionConfigs: {} };
  const repoLayer = sources.repoConfig
    ? readExtensionsLayer(sources.repoConfig)
    : { paths: [], disabled: [], extensionConfigs: {} };
  const repoNotice = createRepoExtensionConfigNotice(repoLayer.extensionConfigs);

  return {
    extensions: resolveExtensionsConfig(userLayer, repoLayer, extensionsEnabled),
    projectRoot: sources.projectRoot,
    globalConfigPath: sources.globalConfigPath,
    repoConfigPath: sources.repoConfigPath,
    startupNotices: repoNotice ? [repoNotice] : undefined,
  };
}

/** Resolve review inputs while preserving the existing review bootstrap contract. */
export function resolveConfiguredCliInput(
  input: CliInput,
  options: ConfigResolutionOptions = {},
): HunkConfigResolution {
  return resolveConfiguredInput(input, options);
}

/** Resolve view-capable inputs against global and repo-local config files. */
export function resolveConfiguredInput<Input extends ConfigurableInput>(
  input: Input,
  {
    cwd = process.cwd(),
    env = process.env,
    vcsCatalog = EMPTY_CONFIG_VCS_CATALOG,
  }: ConfigResolutionOptions = {},
): HunkConfigResolution<Input> {
  const sources = readConfigSources(cwd, env, vcsCatalog);
  const repoRoot = sources.projectRoot;
  const repoConfigPath = sources.repoConfigPath;
  const userConfigPath = sources.globalConfigPath;
  let resolvedCustomThemes: NamedCustomThemeConfig[] = [];
  let usesLegacyCustomSyntax = false;
  const themeNotices = new Map<string, StartupNotice>();
  let userExtensionsLayer: ExtensionsLayer = { paths: [], disabled: [], extensionConfigs: {} };
  let repoExtensionsLayer: ExtensionsLayer = { paths: [], disabled: [], extensionConfigs: {} };
  // Keybindings are read from the user layer only; see `HunkConfigResolution`.
  let keybindingsLayer: KeybindingsLayer = { bindings: {}, unusableIds: [] };

  let resolvedOptions: CommonOptions = {
    ...buildDefaultConfigPreferences(cwd, vcsCatalog),
    agentContext: input.options.agentContext,
    pager: input.options.pager ?? false,
    experimental: false,
    ...(input.options.pager ? { menuBar: false } : {}),
  };

  /** Fold one parsed config layer's themes into the resolved list and notice set. */
  const applyCustomThemeLayer = (layer: CustomThemeLayer) => {
    resolvedCustomThemes = mergeCustomThemeLayer(resolvedCustomThemes, layer.themes);
    usesLegacyCustomSyntax ||= layer.usesLegacySyntax;
    for (const notice of layer.notices) {
      themeNotices.set(notice.key, notice);
    }
  };

  // The merged `vcs` value loses track of who chose it, so record every layer
  // that names one explicitly, in the same last-layer-wins order options merge.
  let explicitVcsId: string | undefined;
  // Likewise for `watch`: the merged value starts at its built-in `false`, so `--web` can only
  // tell "config said false" from "nobody said" by recording which layers named it.
  let explicitConfigWatch: boolean | undefined;

  if (userConfigPath && sources.userConfig) {
    const userConfig = sources.userConfig;
    const userLayer = resolveConfigLayer(userConfig, input, { file: userConfigPath });
    explicitVcsId = userLayer.vcs ?? explicitVcsId;
    explicitConfigWatch = userLayer.watch ?? explicitConfigWatch;
    resolvedOptions = mergeOptions(resolvedOptions, userLayer);
    applyCustomThemeLayer(readCustomThemes(userConfig));
    userExtensionsLayer = readExtensionsLayer(userConfig);
    keybindingsLayer = readKeybindingsLayer(userConfig);
  }

  if (repoConfigPath && sources.repoConfig) {
    const repoConfig = sources.repoConfig;
    const repoLayer = resolveConfigLayer(repoConfig, input, {
      file: repoConfigPath,
      includeUserOnly: false,
    });
    explicitVcsId = repoLayer.vcs ?? explicitVcsId;
    explicitConfigWatch = repoLayer.watch ?? explicitConfigWatch;
    resolvedOptions = mergeOptions(resolvedOptions, repoLayer);
    applyCustomThemeLayer(readCustomThemes(repoConfig));
    repoExtensionsLayer = readExtensionsLayer(repoConfig);
  }

  explicitVcsId = input.options.vcs ?? explicitVcsId;
  resolvedOptions = mergeOptions(resolvedOptions, input.options);
  resolvedOptions = {
    ...resolvedOptions,
    agentContext: input.options.agentContext,
    pager: input.options.pager ?? false,
    // Precedence: CLI flag, then config `watch`, then `--web`'s implied watch (only for an input
    // that can be reopened), then off. A config `watch = false` therefore keeps `--web` unwatched.
    watch:
      input.options.watch ??
      explicitConfigWatch ??
      (input.options.web === true && input.kind !== "open" && canReloadInput(input)),
    // Launch-only, like `--pager`: no config layer can select a headless web review.
    ...(input.options.web ? { web: true } : {}),
    ...(input.options.open === false ? { open: false } : {}),
    experimental: input.options.experimental ?? false,
    excludeUntracked: resolvedOptions.excludeUntracked ?? false,
    theme: resolvedOptions.theme,
    vcs: resolvedOptions.vcs ?? vcsCatalog.defaultAdapterId,
    mode: resolvedOptions.mode ?? DEFAULT_VIEW_PREFERENCES.mode,
    autoSplitMinWidth: resolvedOptions.autoSplitMinWidth ?? DEFAULT_AUTO_SPLIT_MIN_WIDTH,
    lineNumbers: resolvedOptions.lineNumbers ?? DEFAULT_VIEW_PREFERENCES.showLineNumbers,
    tabWidth: resolvedOptions.tabWidth ?? DEFAULT_TAB_WIDTH,
    fileGap: resolvedOptions.fileGap ?? DEFAULT_FILE_GAP,
    hunkGap: resolvedOptions.hunkGap ?? DEFAULT_HUNK_GAP,
    scrollOff: resolvedOptions.scrollOff ?? DEFAULT_SCROLL_OFF,
    wheelScrollLines: resolvedOptions.wheelScrollLines ?? DEFAULT_WHEEL_SCROLL_LINES,
    wrapLines: resolvedOptions.wrapLines ?? DEFAULT_VIEW_PREFERENCES.wrapLines,
    hunkHeaders: resolvedOptions.hunkHeaders ?? DEFAULT_VIEW_PREFERENCES.showHunkHeaders,
    menuBar: resolvedOptions.menuBar ?? DEFAULT_VIEW_PREFERENCES.showMenuBar,
    animations: resolvedOptions.animations ?? true,
    sidebar: resolvedOptions.sidebar ?? "auto",
    agentNotes: resolvedOptions.agentNotes ?? DEFAULT_VIEW_PREFERENCES.showAgentNotes,
    copyDecorations: resolvedOptions.copyDecorations ?? DEFAULT_VIEW_PREFERENCES.copyDecorations,
    promptSaveViewPreferences: resolvedOptions.promptSaveViewPreferences ?? true,
    transparentBackground: resolvedOptions.transparentBackground ?? false,
    colorMoved: resolvedOptions.colorMoved,
  };

  // Only the legacy `custom` id is a hard error: every other unknown id may still name a theme an
  // extension contributes later, so those fall back to the default theme instead of failing startup.
  const themeSelection = resolvedOptions.theme;
  const selectedThemeIds = isAdaptiveThemeSelection(themeSelection)
    ? ADAPTIVE_THEME_SELECTION_KEYS.map((key) => themeSelection[key])
    : [themeSelection];
  if (
    selectedThemeIds.includes(LEGACY_CUSTOM_THEME_ID) &&
    !resolvedCustomThemes.some((theme) => theme.id === LEGACY_CUSTOM_THEME_ID)
  ) {
    throw new Error('Expected a [custom_theme] table when config selects theme = "custom".');
  }

  const extensions = resolveExtensionsConfig(
    userExtensionsLayer,
    repoExtensionsLayer,
    input.options.extensions,
  );
  const repoExtensionConfigNotice = createRepoExtensionConfigNotice(
    repoExtensionsLayer.extensionConfigs,
  );
  const repoExtensionConfigNotices = repoExtensionConfigNotice ? [repoExtensionConfigNotice] : [];
  const unusableKeybindingNotice = createUnusableKeybindingNotice(keybindingsLayer.unusableIds);
  const keybindingNotices = unusableKeybindingNotice ? [unusableKeybindingNotice] : [];

  return {
    input: {
      ...input,
      options: resolvedOptions,
    },
    customThemes: resolvedCustomThemes,
    extensions,
    keybindings: keybindingsLayer.bindings,
    feedbackEnabled: readFeedbackEnabled(sources),
    explicitVcsId,
    startupNotices: buildConfigStartupNotices(usesLegacyCustomSyntax, [
      ...themeNotices.values(),
      ...repoExtensionConfigNotices,
      ...keybindingNotices,
    ]),
    globalConfigPath: userConfigPath,
    projectRoot: repoRoot,
    repoConfigPath,
    // Persist in the repo config only when the repo already has one; otherwise keep personal view
    // choices user-scoped so Hunk does not create project policy files from an interactive prompt.
    viewPreferencesConfigPath:
      repoConfigPath && fs.existsSync(repoConfigPath) ? repoConfigPath : userConfigPath,
    viewPreferenceScope: {
      ...(CONFIG_COMMAND_SECTIONS[input.kind] ? { command: input.kind } : {}),
      ...(resolvedOptions.pager ? { pager: true } : {}),
    },
  };
}
