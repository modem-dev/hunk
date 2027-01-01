import type { MouseEvent as TuiMouseEvent } from "@opentui/core";
import { useEffect, useRef, useState } from "react";
import { listWindowStart } from "../../lib/listWindow";
import { fitText, padText } from "../../lib/text";
import type { AppTheme } from "../../themes";
import { ModalFrame } from "./ModalFrame";

/** The light or dark group a theme is listed under. */
export type ThemeSelectorSection = "dark" | "light";

export interface ThemeSelectorItem {
  id: string;
  label: string;
  description: string;
  active: boolean;
  /** Absent for themes listed above every section, such as the terminal theme. */
  section?: ThemeSelectorSection;
}

const THEME_SELECTOR_SECTION_TITLES: Record<ThemeSelectorSection, string> = {
  dark: "Dark",
  light: "Light",
};

/** One painted selector line: a section title, or the item at `index`. */
type ThemeSelectorRow =
  | { kind: "section"; section: ThemeSelectorSection }
  | { kind: "item"; index: number };

/** Interleave a title before the first item of each section. */
function themeSelectorRows(items: ThemeSelectorItem[]) {
  const rows: ThemeSelectorRow[] = [];
  items.forEach((item, index) => {
    if (item.section && item.section !== items[index - 1]?.section) {
      rows.push({ kind: "section", section: item.section });
    }
    rows.push({ kind: "item", index });
  });
  return rows;
}

const THEME_HOVER_PREVIEW_DELAY_MS = 200;

interface ThemeSelectorWindowState {
  rowCount: number;
  selectedRow: number;
  visibleRows: number;
  windowStart: number;
}

/**
 * Keep the selected theme visible when selector geometry or selection changes.
 *
 * Scrolling up stops at `revealFrom`, so the first theme of a section keeps its title in view
 * when the window has room for both.
 */
function synchronizeThemeSelectorWindow(
  current: ThemeSelectorWindowState,
  selectedRow: number,
  rowCount: number,
  visibleRows: number,
  revealFrom = selectedRow,
): ThemeSelectorWindowState {
  if (
    current.selectedRow === selectedRow &&
    current.rowCount === rowCount &&
    current.visibleRows === visibleRows
  ) {
    return current;
  }

  const maxWindowStart = Math.max(0, rowCount - visibleRows);
  const clamped = Math.min(Math.max(current.windowStart, 0), maxWindowStart);
  // The title only joins the selected theme when both fit; the theme itself always stays visible.
  const top = selectedRow - revealFrom < visibleRows ? revealFrom : selectedRow;
  const windowStart =
    top < clamped
      ? Math.max(0, top)
      : selectedRow >= clamped + visibleRows
        ? Math.min(maxWindowStart, selectedRow - visibleRows + 1)
        : clamped;

  return { rowCount, selectedRow, visibleRows, windowStart };
}

/** Render an opencode-style selector for Hunk themes. */
export function ThemeSelectorDialog({
  items,
  selectedIndex,
  terminalHeight,
  terminalWidth,
  theme,
  onAcceptItem,
  onClose,
  onPreviewItem,
}: {
  items: ThemeSelectorItem[];
  selectedIndex: number;
  terminalHeight: number;
  terminalWidth: number;
  theme: AppTheme;
  onAcceptItem: (index: number) => void;
  onClose: () => void;
  onPreviewItem: (index: number) => void;
}) {
  const width = Math.max(1, Math.min(82, Math.max(56, terminalWidth - 8), terminalWidth - 2));
  const modalHeight = Math.max(
    1,
    Math.min(28, Math.max(12, terminalHeight - 4), terminalHeight - 2),
  );
  const bodyWidth = Math.max(1, width - 4);
  // ModalFrame contributes border/title/padding; reserve help/footer rows inside the body.
  const visibleRows = Math.max(
    1,
    Math.min(Math.max(4, modalHeight - 7), Math.max(1, modalHeight - 5)),
  );
  const rows = themeSelectorRows(items);
  const selectedRow = Math.max(
    0,
    rows.findIndex((row) => row.kind === "item" && row.index === selectedIndex),
  );
  const revealFrom = rows[selectedRow - 1]?.kind === "section" ? selectedRow - 1 : selectedRow;
  const [windowState, setWindowState] = useState<ThemeSelectorWindowState>(() => ({
    rowCount: rows.length,
    selectedRow,
    visibleRows,
    windowStart: listWindowStart(selectedRow, rows.length, visibleRows),
  }));
  const previewTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxWindowStart = Math.max(0, rows.length - visibleRows);
  const synchronizedWindowState = synchronizeThemeSelectorWindow(
    windowState,
    selectedRow,
    rows.length,
    visibleRows,
    revealFrom,
  );

  // Adjust during render so the selected row cannot paint outside a stale window. React restarts
  // this component immediately, avoiding the passive-effect update loop that rapid key repeat hit.
  if (synchronizedWindowState !== windowState) {
    setWindowState(synchronizedWindowState);
  }
  const windowStart = synchronizedWindowState.windowStart;

  /** Cancel a hover preview that has not reached its dwell threshold. */
  const cancelPendingPreview = () => {
    if (previewTimeoutRef.current !== null) {
      clearTimeout(previewTimeoutRef.current);
      previewTimeoutRef.current = null;
    }
  };

  /** Preview a theme only after the pointer remains over its row. */
  const schedulePreview = (index: number) => {
    cancelPendingPreview();
    previewTimeoutRef.current = setTimeout(() => {
      previewTimeoutRef.current = null;
      onPreviewItem(index);
    }, THEME_HOVER_PREVIEW_DELAY_MS);
  };

  // Selection, catalog, or geometry changes supersede a pointer dwell without another render.
  useEffect(cancelPendingPreview, [items, selectedIndex, visibleRows]);

  useEffect(
    () => () => {
      cancelPendingPreview();
    },
    [],
  );

  const visibleRowsInWindow = rows.slice(windowStart, windowStart + visibleRows);
  const itemsBelowWindow = rows
    .slice(windowStart + visibleRows)
    .filter((row) => row.kind === "item").length;
  const markerWidth = Math.min(3, bodyWidth);
  const descriptionWidth = bodyWidth >= 28 ? 12 : 0;
  const labelWidth = Math.max(
    0,
    bodyWidth - markerWidth - descriptionWidth - (descriptionWidth ? 2 : 0),
  );

  return (
    <ModalFrame
      height={modalHeight}
      terminalHeight={terminalHeight}
      terminalWidth={terminalWidth}
      theme={theme}
      title="Theme selector"
      width={width}
      onClose={onClose}
      onMouseScroll={(event) => {
        cancelPendingPreview();
        const direction = event.scroll?.direction;
        if (direction === "up") {
          setWindowState((current) => {
            const synchronized = synchronizeThemeSelectorWindow(
              current,
              selectedRow,
              rows.length,
              visibleRows,
              revealFrom,
            );
            const windowStart = Math.max(0, synchronized.windowStart - 1);
            return windowStart === synchronized.windowStart
              ? synchronized
              : { ...synchronized, windowStart };
          });
        } else if (direction === "down") {
          setWindowState((current) => {
            const synchronized = synchronizeThemeSelectorWindow(
              current,
              selectedRow,
              rows.length,
              visibleRows,
              revealFrom,
            );
            const windowStart = Math.min(maxWindowStart, synchronized.windowStart + 1);
            return windowStart === synchronized.windowStart
              ? synchronized
              : { ...synchronized, windowStart };
          });
        }
      }}
    >
      <box style={{ width: "100%", height: 1 }}>
        <text fg={theme.muted}>
          {fitText("Enter/click accept  ←/→ dark/light  Esc cancel", bodyWidth)}
        </text>
      </box>
      <box style={{ width: "100%", height: 1 }} />
      {visibleRowsInWindow.map((row) => {
        if (row.kind === "section") {
          return (
            <box key={`section:${row.section}`} style={{ width: "100%", height: 1 }}>
              <text fg={theme.accent}>
                {fitText(THEME_SELECTOR_SECTION_TITLES[row.section], bodyWidth)}
              </text>
            </box>
          );
        }

        const index = row.index;
        const item = items[index]!;
        const selected = index === selectedIndex;
        const marker = selected ? "›" : item.active ? "✓" : " ";
        const bg = selected ? theme.accentMuted : theme.panel;
        const fg = selected ? theme.text : item.active ? theme.badgeNeutral : theme.muted;

        return (
          <box
            key={item.id}
            style={{ width: "100%", height: 1, flexDirection: "row", backgroundColor: bg }}
            onMouseOut={cancelPendingPreview}
            onMouseOver={() => schedulePreview(index)}
            onMouseUp={(event: TuiMouseEvent) => {
              event.stopPropagation();
              cancelPendingPreview();
              onAcceptItem(index);
            }}
          >
            <text fg={fg}>{padText(marker, markerWidth)}</text>
            <text fg={fg}>{padText(fitText(item.label, labelWidth), labelWidth)}</text>
            <text fg={theme.muted}>{fitText(item.description, descriptionWidth)}</text>
          </box>
        );
      })}
      {itemsBelowWindow > 0 ? (
        <box style={{ width: "100%", height: 1 }}>
          <text fg={theme.muted}>{fitText(`… ${itemsBelowWindow} more`, bodyWidth)}</text>
        </box>
      ) : null}
    </ModalFrame>
  );
}
