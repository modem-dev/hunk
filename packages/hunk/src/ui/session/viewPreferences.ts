import type { AppBootstrap } from "../../core/bootstrap";
import {
  optionsFromPersistedViewPreferences,
  type PersistedViewPreferences,
} from "../../core/run/config";

/** Seed a freshly prepared review from the preferences retained by its routed session. */
export function applySessionViewPreferences<ExtensionState>(
  bootstrap: AppBootstrap<ExtensionState>,
  preferences: PersistedViewPreferences,
): AppBootstrap<ExtensionState> {
  return {
    ...bootstrap,
    input: {
      ...bootstrap.input,
      options: {
        ...bootstrap.input.options,
        ...optionsFromPersistedViewPreferences(preferences),
      },
    },
    initialMode: preferences.mode,
    initialTheme: preferences.theme,
    initialShowLineNumbers: preferences.showLineNumbers,
    initialWrapLines: preferences.wrapLines,
    initialShowHunkHeaders: preferences.showHunkHeaders,
    initialShowMenuBar: preferences.showMenuBar,
    initialShowAgentNotes: preferences.showAgentNotes,
    initialCopyDecorations: preferences.copyDecorations,
    initialCursorLine: preferences.cursorLine,
  };
}
