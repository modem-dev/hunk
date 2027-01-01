import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { KeyEvent } from "@opentui/core";
import { TERMINAL_THEME_ID } from "../../core/theme/terminalColors";
import type {
  ThemeSelectorItem,
  ThemeSelectorSection,
} from "../components/chrome/ThemeSelectorDialog";
import type { ThemeController } from "../theme/controller";
import { availableThemes, resolveTheme, withTransparentSurfaces, type AppTheme } from "../themes";

const NO_ADJACENT_THEMES: readonly AppTheme[] = [];

interface ThemeSelectorControllerState {
  open: boolean;
  previewThemeId: string | null;
  selectedThemeId: string | null;
}

export interface UseThemeSelectorControllerOptions {
  onTransientNotice: (text: string) => void;
  themeController: ThemeController;
  transparentBackground: boolean;
}

/** Sections in list order, so browsing one never flashes themes of the other. */
const THEME_SELECTOR_SECTIONS: readonly ThemeSelectorSection[] = ["dark", "light"];

/** Return the section a theme is listed under; the terminal theme follows the terminal instead. */
function themeSelectorSection(theme: AppTheme): ThemeSelectorSection | undefined {
  return theme.id === TERMINAL_THEME_ID ? undefined : theme.appearance;
}

/** Keep the terminal theme first, then group dark and light themes, each in catalog order. */
export function orderThemesBySection(themes: AppTheme[]) {
  return [
    ...themes.filter((theme) => themeSelectorSection(theme) === undefined),
    ...THEME_SELECTOR_SECTIONS.flatMap((section) =>
      themes.filter((theme) => themeSelectorSection(theme) === section),
    ),
  ];
}

/**
 * Map the selector's section shortcuts: Left jumps to the dark themes and Right to the light ones.
 *
 * Arrows stay free in every keymap, while letters such as `d` already move the list.
 */
export function themeSelectorSectionForKey(
  key: Pick<KeyEvent, "ctrl" | "meta" | "name" | "shift">,
): ThemeSelectorSection | null {
  if (key.ctrl || key.meta || key.shift) return null;
  if (key.name === "left") return "dark";
  if (key.name === "right") return "light";
  return null;
}

/** Drive theme resolution, committed selection, and transient selector previews. */
export function useThemeSelectorController({
  onTransientNotice,
  themeController,
  transparentBackground,
}: UseThemeSelectorControllerOptions) {
  const {
    themeId: committedThemeId,
    customThemes,
    themeMode,
    terminalColors,
  } = useSyncExternalStore(themeController.subscribe, themeController.getSnapshot);
  const [state, setState] = useState<ThemeSelectorControllerState>(() => ({
    open: false,
    previewThemeId: null,
    selectedThemeId: null,
  }));

  // Modal ownership changes at the action, not at React's next render.
  const liveOpen = useRef(false);

  // `terminalColors` is not passed along: the `terminal` theme reads the probed colors itself,
  // and listing it as a dependency re-derives every theme after the terminal switches schemes.
  const themeOptions = useMemo(
    () => orderThemesBySection(availableThemes(customThemes, themeMode ?? null)),
    [customThemes, themeMode, terminalColors],
  );
  const committedTheme = useMemo(
    () => resolveTheme(committedThemeId, themeMode ?? null, customThemes),
    [committedThemeId, customThemes, themeMode, terminalColors],
  );
  const committedIndex = themeOptions.findIndex((theme) => theme.id === committedTheme.id);
  const storedSelectedIndex = themeOptions.findIndex((theme) => theme.id === state.selectedThemeId);
  const selectedIndex =
    storedSelectedIndex >= 0 ? storedSelectedIndex : committedIndex >= 0 ? committedIndex : 0;
  const selectedThemeId = themeOptions[selectedIndex]?.id ?? null;
  const selectedThemeIdRef = useRef(selectedThemeId);
  selectedThemeIdRef.current = selectedThemeId;

  const previewThemeId = themeOptions.some((theme) => theme.id === state.previewThemeId)
    ? state.previewThemeId
    : null;
  const baseTheme = useMemo(
    () =>
      previewThemeId
        ? resolveTheme(previewThemeId, themeMode ?? null, customThemes)
        : committedTheme,
    [committedTheme, customThemes, previewThemeId, themeMode, terminalColors],
  );
  const activeTheme = useMemo(
    () => (transparentBackground ? withTransparentSurfaces(baseTheme) : baseTheme),
    [baseTheme, transparentBackground],
  );
  const items = useMemo<ThemeSelectorItem[]>(
    () =>
      themeOptions.map((theme) => ({
        id: theme.id,
        label: theme.label,
        description: theme.id === baseTheme.id ? "active" : "",
        active: theme.id === baseTheme.id,
        section: themeSelectorSection(theme),
      })),
    [baseTheme.id, themeOptions],
  );

  // The next arrow press previews one of these, so the review prepares their colors.
  const adjacentThemes = useMemo(
    () =>
      state.open && themeOptions.length > 1
        ? [1, -1].map((delta) => themeOptions.at((selectedIndex + delta) % themeOptions.length)!)
        : NO_ADJACENT_THEMES,
    [selectedIndex, state.open, themeOptions],
  );

  // Catalog replacement can remove a selected or previewed custom theme. Clear
  // those transient identities while retaining the raw committed preference.
  useEffect(() => {
    setState((current) => {
      const availableIds = new Set(themeOptions.map((theme) => theme.id));
      const nextSelectedThemeId =
        current.selectedThemeId !== null && availableIds.has(current.selectedThemeId)
          ? current.selectedThemeId
          : selectedThemeId;
      const nextPreviewThemeId =
        current.previewThemeId !== null && availableIds.has(current.previewThemeId)
          ? current.previewThemeId
          : null;

      if (
        current.selectedThemeId === nextSelectedThemeId &&
        current.previewThemeId === nextPreviewThemeId
      ) {
        return current;
      }

      return {
        ...current,
        previewThemeId: nextPreviewThemeId,
        selectedThemeId: nextSelectedThemeId,
      };
    });
  }, [selectedThemeId, themeOptions]);

  /** Open the selector on the resolved committed theme without starting a preview. */
  const openThemeSelector = useCallback(() => {
    liveOpen.current = true;
    selectedThemeIdRef.current = committedTheme.id;
    setState((current) => ({
      ...current,
      open: true,
      previewThemeId: null,
      selectedThemeId: committedTheme.id,
    }));
  }, [committedTheme.id]);

  /** Cancel the selector and restore the committed theme projection. */
  const closeThemeSelector = useCallback(() => {
    liveOpen.current = false;
    setState((current) => ({ ...current, open: false, previewThemeId: null }));
  }, []);

  /** Move the selector with wraparound and preview the resulting identity. */
  const moveThemeSelector = useCallback(
    (delta: number) => {
      if (themeOptions.length === 0) {
        selectedThemeIdRef.current = null;
        setState((current) => ({
          ...current,
          previewThemeId: null,
          selectedThemeId: null,
        }));
        return;
      }

      const currentIndex = themeOptions.findIndex(
        (theme) => theme.id === selectedThemeIdRef.current,
      );
      const anchorIndex = currentIndex >= 0 ? currentIndex : 0;
      const nextIndex =
        (((anchorIndex + delta) % themeOptions.length) + themeOptions.length) % themeOptions.length;
      const nextThemeId = themeOptions[nextIndex]!.id;
      selectedThemeIdRef.current = nextThemeId;
      setState((current) => ({
        ...current,
        previewThemeId: nextThemeId,
        selectedThemeId: nextThemeId,
      }));
    },
    [themeOptions],
  );

  /** Jump to the first theme of one section and preview it. */
  const jumpThemeSelectorToSection = useCallback(
    (section: ThemeSelectorSection) => {
      const item = themeOptions.find((theme) => themeSelectorSection(theme) === section);
      if (!item) return;

      selectedThemeIdRef.current = item.id;
      setState((current) => ({
        ...current,
        previewThemeId: item.id,
        selectedThemeId: item.id,
      }));
    },
    [themeOptions],
  );

  /** Preview one pointer-highlighted item without changing the committed identity. */
  const previewThemeSelectorItem = useCallback(
    (index: number) => {
      const item = themeOptions[index];
      if (!item) return;

      selectedThemeIdRef.current = item.id;
      setState((current) => ({
        ...current,
        previewThemeId: item.id,
        selectedThemeId: item.id,
      }));
    },
    [themeOptions],
  );

  /** Commit one validated item and clear its preview without an intermediate theme. */
  const commitThemeSelectorItem = useCallback(
    (item: (typeof themeOptions)[number]) => {
      liveOpen.current = false;
      selectedThemeIdRef.current = item.id;
      setState((current) => ({
        ...current,
        open: false,
        previewThemeId: null,
        selectedThemeId: item.id,
      }));
      themeController.commitTheme(item.id);
      onTransientNotice(`Theme: ${item.label}`);
    },
    [onTransientNotice, themeController],
  );

  /** Commit one pointer-selected item when its current catalog entry is valid. */
  const acceptThemeSelectorItem = useCallback(
    (index: number) => {
      const item = themeOptions[index];
      if (item) commitThemeSelectorItem(item);
    },
    [commitThemeSelectorItem, themeOptions],
  );

  /** Commit the latest highlighted identity, including movement batched before acceptance. */
  const acceptThemeSelector = useCallback(() => {
    const item = themeOptions.find((theme) => theme.id === selectedThemeIdRef.current);
    if (item) commitThemeSelectorItem(item);
  }, [commitThemeSelectorItem, themeOptions]);

  return {
    activeTheme,
    adjacentThemes,
    baseTheme,
    themeId: committedThemeId,
    themeSelectorItems: items,
    themeSelectorOpen: state.open,
    getThemeSelectorOpen: () => liveOpen.current,
    themeSelectorSelectedIndex: selectedIndex,
    acceptThemeSelector,
    acceptThemeSelectorItem,
    closeThemeSelector,
    jumpThemeSelectorToSection,
    moveThemeSelector,
    openThemeSelector,
    previewThemeSelectorItem,
  };
}
