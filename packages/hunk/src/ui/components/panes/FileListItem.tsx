import { MouseButton, type MouseEvent as TuiMouseEvent } from "@opentui/core";
import { memo } from "react";
import { reviewFileChangeGlyph } from "../../../core/review/fileLabels";
import type { ExtensionSidebarTheme } from "../../../extension-api/types";
import { diffRailMarker } from "../../diff/rowStyle";
import { fileRowId } from "../../lib/ids";
import {
  sidebarEntryStats,
  type FileDirectoryEntry,
  type FileGroupEntry,
  type FileListEntry,
} from "../../lib/files";
import { fitText, padText } from "../../lib/text";

/**
 * Rows render from the public sidebar theme tokens rather than the full
 * internal theme: the built-in sidebar is a bundled extension consuming the
 * published props, and these rows are what it draws. `AppTheme` satisfies the
 * token slice structurally, so internal callers pass their theme unchanged.
 */

/**
 * Get the change-kind letter and its color for one row.
 *
 * Which letter a change kind shows is the shared `reviewFileChangeGlyph` (audit E1), the
 * same answer the browser sidebar and file headers draw; the sidebar theme supplies the
 * color for the role it names.
 */
function getFileStateIcon(
  entry: FileListEntry,
  theme: ExtensionSidebarTheme,
): { icon: string; color: string } {
  // A change type outside the shared vocabulary (a hand-built sidebar entry) shows no letter.
  const resolved = reviewFileChangeGlyph(entry.changeType, entry.isUntracked) as
    | ReturnType<typeof reviewFileChangeGlyph>
    | undefined;
  return resolved
    ? { icon: resolved.glyph, color: theme[resolved.role] }
    : { icon: "", color: theme.text };
}

/** Render one folder header in the navigation sidebar. */
export function FileGroupHeader({
  entry,
  paddingLeft = 1,
  textWidth,
  theme,
}: {
  entry: FileGroupEntry;
  paddingLeft?: number;
  textWidth: number;
  theme: ExtensionSidebarTheme;
}) {
  return (
    <box
      style={{
        width: "100%",
        height: 1,
        paddingLeft,
        backgroundColor: theme.panel,
      }}
    >
      <text fg={theme.muted}>{fitText(entry.label, Math.max(1, textWidth))}</text>
    </box>
  );
}

/** Columns a sidebar label keeps before hierarchy indentation stops growing. */
const MIN_SIDEBAR_LABEL_WIDTH = 12;

/**
 * Clamp hierarchy indentation so a row always retains a readable label.
 *
 * Deep trees stop indenting once the label would drop below `MIN_SIDEBAR_LABEL_WIDTH`
 * columns (or the whole label area when that is narrower), instead of squeezing the name
 * down to a bare ellipsis.
 */
export function fileSidebarIndentWidth(depth: number, textWidth: number, reservedWidth: number) {
  const labelArea = Math.max(1, textWidth - reservedWidth);
  const minLabelWidth = Math.min(MIN_SIDEBAR_LABEL_WIDTH, labelArea);

  return Math.min(Math.max(0, depth) * 2, labelArea - minLabelWidth);
}

/** Render one mouse-toggleable directory row in the navigation sidebar. */
export function FileDirectoryRow({
  collapsed,
  entry,
  onToggleDirectory,
  paddingLeft = 1,
  statsWidth = 0,
  textWidth,
  theme,
}: {
  collapsed: boolean;
  entry: FileDirectoryEntry;
  onToggleDirectory: (path: string) => void;
  paddingLeft?: number;
  statsWidth?: number;
  textWidth: number;
  theme: ExtensionSidebarTheme;
}) {
  const statsSectionWidth = statsWidth > 0 ? statsWidth + 1 : 0;
  const countText = collapsed
    ? `${entry.descendantFileCount} ${entry.descendantFileCount === 1 ? "file" : "files"}`
    : null;
  const trailingWidth = countText ? Math.max(statsSectionWidth, countText.length + 1) : 0;
  const disclosureWidth = 2;
  const indentWidth = fileSidebarIndentWidth(
    entry.depth,
    textWidth,
    disclosureWidth + trailingWidth + 1,
  );
  const labelWidth = Math.max(1, textWidth - 1 - disclosureWidth - trailingWidth - indentWidth);

  return (
    <box
      style={{
        width: "100%",
        height: 1,
        flexDirection: "row",
        backgroundColor: theme.panel,
      }}
      onMouseUp={(event: TuiMouseEvent) => {
        if (event.button === MouseButton.LEFT) {
          onToggleDirectory(entry.path);
        }
      }}
    >
      <box style={{ width: 1, height: 1, backgroundColor: theme.panel }} />
      <box
        style={{
          flexGrow: 1,
          height: 1,
          paddingLeft: paddingLeft + indentWidth,
          flexDirection: "row",
          backgroundColor: theme.panel,
        }}
      >
        <text fg={theme.muted}>{collapsed ? "› " : "⌄ "}</text>
        <text fg={theme.muted}>{padText(fitText(entry.label, labelWidth), labelWidth)}</text>
        {countText && (
          <box
            style={{
              width: trailingWidth,
              height: 1,
              flexDirection: "row",
              justifyContent: "flex-end",
              backgroundColor: theme.panel,
            }}
          >
            <text fg={theme.muted}>{countText}</text>
          </box>
        )}
      </box>
    </box>
  );
}

/** Render one file row in the navigation sidebar. */
export const FileListItem = memo(function FileListItem({
  entry,
  paddingLeft = 1,
  selected,
  statsWidth,
  textWidth,
  theme,
  onSelectFile,
}: {
  entry: FileListEntry;
  paddingLeft?: number;
  selected: boolean;
  statsWidth: number;
  textWidth: number;
  theme: ExtensionSidebarTheme;
  onSelectFile: (fileId: string) => void;
}) {
  const rowBackground = selected ? theme.panelAlt : theme.panel;
  const stats = sidebarEntryStats(entry);
  const { icon, color } = getFileStateIcon(entry, theme);
  const iconWidth = icon ? 2 : 0; // icon + space
  const statsSectionWidth = statsWidth > 0 ? statsWidth + 1 : 0;
  const indentWidth = fileSidebarIndentWidth(
    entry.depth,
    textWidth,
    iconWidth + statsSectionWidth + 1,
  );
  const nameWidth = Math.max(1, textWidth - 1 - iconWidth - statsSectionWidth - indentWidth);

  return (
    <box
      id={fileRowId(entry.id)}
      style={{
        width: "100%",
        height: 1,
        backgroundColor: rowBackground,
        flexDirection: "row",
      }}
      onMouseUp={() => onSelectFile(entry.id)}
    >
      <text fg={selected ? theme.accent : rowBackground} bg={rowBackground}>
        {selected ? diffRailMarker() : " "}
      </text>
      <box
        style={{
          flexGrow: 1,
          height: 1,
          paddingLeft: paddingLeft + indentWidth,
          flexDirection: "row",
          backgroundColor: rowBackground,
        }}
      >
        {icon && <text fg={color}>{icon} </text>}
        <text fg={theme.text}>{padText(fitText(entry.name, nameWidth, "…"), nameWidth)}</text>
        {statsSectionWidth > 0 && (
          <box
            style={{
              width: statsSectionWidth,
              height: 1,
              flexDirection: "row",
              justifyContent: "flex-end",
              backgroundColor: rowBackground,
            }}
          >
            {stats.map((stat, index) => (
              <box
                key={`${entry.id}:${stat.kind}`}
                style={{ height: 1, flexDirection: "row", backgroundColor: rowBackground }}
              >
                {index > 0 && <text fg={selected ? theme.text : theme.muted}> </text>}
                <text
                  fg={
                    stat.kind === "agent-comment"
                      ? theme.noteBorder
                      : stat.kind === "addition"
                        ? theme.badgeAdded
                        : theme.badgeRemoved
                  }
                >
                  {stat.text}
                </text>
              </box>
            ))}
          </box>
        )}
      </box>
    </box>
  );
});
