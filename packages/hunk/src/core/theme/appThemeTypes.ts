export interface AppTheme {
  id: string;
  label: string;
  appearance: "light" | "dark";
  background: string;
  panel: string;
  panelAlt: string;
  border: string;
  accent: string;
  accentMuted: string;
  /** Bright foreground for clickable copy affordances. */
  copyAction: string;
  text: string;
  muted: string;
  addedBg: string;
  removedBg: string;
  movedAddedBg: string;
  movedRemovedBg: string;
  /** Line background for both sides of a split-view replacement; unset keeps added/removed. */
  modifiedBg?: string;
  contextBg: string;
  addedContentBg: string;
  removedContentBg: string;
  /** Changed-text background within split-view replacements; unset keeps added/removed. */
  modifiedContentBg?: string;
  contextContentBg: string;
  /** Positive foreground; status uses this for staged changes, independent of change type. */
  addedSignColor: string;
  /** Negative foreground; status uses this for unstaged/untracked changes, not just deletions. */
  removedSignColor: string;
  lineNumberBg: string;
  lineNumberFg: string;
  selectedHunk: string;
  badgeAdded: string;
  badgeRemoved: string;
  badgeNeutral: string;
  fileNew: string;
  fileDeleted: string;
  fileRenamed: string;
  fileModified: string;
  fileUntracked: string;
  noteBorder: string;
  noteBackground: string;
  noteTitleBackground: string;
  noteTitleText: string;
  /** Optional Shiki/Pierre base theme name for source-accurate code highlighting. */
  syntaxTheme?: string;
  /** Exact Shiki/TextMate scope colors layered onto the base syntax theme. */
  syntaxScopeOverrides?: Record<string, string>;
  /** Drop the base syntax theme's own scope rules so only the overrides color code. */
  syntaxScopesReplaceBase?: boolean;
  syntaxColors: SyntaxColors;
}

export type SyntaxColors = {
  default: string;
  keyword: string;
  string: string;
  comment: string;
  number: string;
  function: string;
  property: string;
  type: string;
  variable?: string;
  operator?: string;
  punctuation: string;
};

export type ThemeBase = Omit<AppTheme, "syntaxColors">;
