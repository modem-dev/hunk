import type { KeyEvent } from "@opentui/core";
import { useKeyboard, useRenderer } from "@opentui/react";
import { useRef } from "react";
import type {
  ExtensionFileViewModeKeyResult,
  ExtensionKeyboardModeKeyResult,
  ExtensionKeyEvent,
} from "../../extensions/types";
import type { MenuId } from "../components/chrome/menu";
import {
  dispatchAppCommand,
  executeAppCommand,
  findAppCommandById,
  type AppCommand,
  verticalCommandDirection,
} from "../lib/appCommands";
import type { ExtensionDialogRequest } from "../lib/extensionDialogs";
import { toExtensionKeyEvent } from "../lib/extensionKeyEvent";
import { isEscapeKey, noteComposerSaveOwner, printableKeyText } from "../lib/keyboard";
import { routeKeyOwnership, type KeyOwner } from "../lib/keyRouting";
import type { ThemeSelectorSection } from "../components/chrome/ThemeSelectorDialog";
import { themeSelectorSectionForKey } from "./useThemeSelectorController";
import { handleViewPreferenceQuitPromptKey } from "../lib/viewPreferenceQuitKeys";

type FocusArea = "files" | "filter" | "note";

export interface UseAppKeyboardShortcutsOptions {
  activeMenuId: MenuId | null;
  activateCurrentMenuItem: () => void;
  closeAgentSkill: () => void;
  /** Route keys to the feedback form while it is open; `"notMine"` when it is closed. */
  handleFeedbackKey?: (key: KeyEvent) => KeyOwner;
  closeHelp: () => void;
  closeMenu: () => void;
  acceptThemeSelector: () => void;
  cancelDraftNote: () => void;
  closeThemeSelector: () => void;
  closeExtensionTrustPrompt: () => void;
  /**
   * Every app-level shortcut, built-in and extension-contributed, in dispatch
   * order. Modal navigation stays in this hook; commands own the rest.
   */
  commands: readonly AppCommand[];
  clearVisualSelection?: () => boolean;
  denyRepoExtensions: () => void;
  /** The extension dialog currently on screen, or `null` when none is. */
  extensionDialog: ExtensionDialogRequest | null;
  acceptExtensionDialog: () => void;
  cancelExtensionDialog: () => void;
  moveExtensionDialogSelection: (delta: number) => void;
  extensionTrustPromptOpen: boolean;
  trustRepoExtensions: () => void;
  /**
   * Whether an extension file view's interactive mode holds the keyboard right
   * now — a live question, not a rendered snapshot, because several keys of one
   * input chunk are delivered before any render answers again.
   */
  isFileViewModeActive: () => boolean;
  /** Leave that mode, running its `onExit`. Idempotent. */
  exitFileViewMode: () => void;
  /** Offer one key to the active file-view mode and report what it decided. */
  sendFileViewModeKey: (key: ExtensionKeyEvent) => ExtensionFileViewModeKeyResult;
  /** Whether a session-scoped extension keyboard mode currently owns review keys. */
  isKeyboardModeActive: () => boolean;
  /** Whether a draft note editor is still mounting and has not taken focus yet. */
  isDraftFocusPending: () => boolean;
  /** Hold printable input for that draft instead of dispatching it as commands. */
  queueDraftInput: (text: string) => void;
  /** Deliver held input once the mounted draft editor owns the keyboard. */
  flushDraftInput: () => void;
  /** Leave the active session keyboard mode. */
  exitKeyboardMode: () => void;
  /** Offer one key to the active session keyboard mode. */
  sendKeyboardModeKey: (key: ExtensionKeyEvent) => ExtensionKeyboardModeKeyResult;
  focusArea: FocusArea;
  /** Whether the host filter prompt owns typing, including before its input has rendered. */
  isFilterPromptOpen: () => boolean;
  /** Append printable input to the filter prompt while its input is still mounting. */
  queueFilterInput: (text: string) => void;
  /** Whether a status-line prompt (the host filter or an extension's) currently owns typing. */
  promptActive: boolean;
  moveMenuItem: (delta: number) => void;
  moveThemeSelector: (delta: number) => void;
  jumpThemeSelectorToSection: (section: ThemeSelectorSection) => void;
  openMenu: (menuId: MenuId) => void;
  reviewQuitConfirmOpen: boolean;
  confirmReviewQuit: () => void;
  cancelReviewQuit: () => void;
  saveConfigPromptOpen: boolean;
  saveViewPreferencesAndQuit: () => void;
  discardViewPreferencesAndQuit: () => void;
  neverAskToSaveViewPreferencesAndQuit: () => void;
  closeSaveConfigPrompt: () => void;
  showAgentSkill: boolean;
  showHelp: boolean;
  switchMenu: (delta: number) => void;
  toggleFocusArea: () => void;
  themeSelectorOpen: boolean;
}

/**
 * Register the app's scoped keyboard handling while keeping mode precedence
 * explicit.
 *
 * Modal surfaces (the trust prompt, save-config prompt, dialogs, the theme
 * selector, open menus, focused text inputs) answer first, in a fixed order —
 * their keys are the structure of the widget that owns them. An active file
 * view mode answers next, which is how an extension presentation can take keys
 * without becoming modal: it may decline any key back to the chain. Everything
 * that falls through lands in the command table, where built-in shortcuts and
 * extension commands share one dispatch path.
 *
 * Every handler answers the question "who owns this key?" with a
 * {@link KeyOwner}, and `routeKeyOwnership` enforces the consumption policy
 * centrally: `"mine"` is consumed so the focused renderable never double-acts
 * on it, `"focused"` ends the chain while leaving the key for the focused
 * text input, `"notMine"` keeps asking. See `../lib/keyRouting.ts` for the
 * full contract, including why a boolean cannot express it.
 */
export function useAppKeyboardShortcuts({
  activeMenuId,
  activateCurrentMenuItem,
  closeAgentSkill,
  handleFeedbackKey,
  closeHelp,
  closeMenu,
  acceptThemeSelector,
  cancelDraftNote,
  closeThemeSelector,
  closeExtensionTrustPrompt,
  commands,
  clearVisualSelection,
  denyRepoExtensions,
  extensionDialog,
  acceptExtensionDialog,
  cancelExtensionDialog,
  moveExtensionDialogSelection,
  extensionTrustPromptOpen,
  trustRepoExtensions,
  isFileViewModeActive,
  exitFileViewMode,
  sendFileViewModeKey,
  isKeyboardModeActive,
  isDraftFocusPending,
  queueDraftInput,
  flushDraftInput,
  exitKeyboardMode,
  sendKeyboardModeKey,
  focusArea,
  isFilterPromptOpen,
  queueFilterInput,
  promptActive,
  moveMenuItem,
  moveThemeSelector,
  jumpThemeSelectorToSection,
  openMenu,
  reviewQuitConfirmOpen,
  confirmReviewQuit,
  cancelReviewQuit,
  saveConfigPromptOpen,
  saveViewPreferencesAndQuit,
  discardViewPreferencesAndQuit,
  neverAskToSaveViewPreferencesAndQuit,
  closeSaveConfigPrompt,
  showAgentSkill,
  showHelp,
  switchMenu,
  toggleFocusArea,
  themeSelectorOpen,
}: UseAppKeyboardShortcutsOptions) {
  const renderer = useRenderer();
  const activeMenuIdRef = useRef(activeMenuId);
  const commandsRef = useRef(commands);
  const clearVisualSelectionRef = useRef(clearVisualSelection);
  const focusAreaRef = useRef(focusArea);
  const promptActiveRef = useRef(promptActive);
  const showAgentSkillRef = useRef(showAgentSkill);
  const handleFeedbackKeyRef = useRef(handleFeedbackKey);
  handleFeedbackKeyRef.current = handleFeedbackKey;
  const showHelpRef = useRef(showHelp);
  const reviewQuitConfirmOpenRef = useRef(reviewQuitConfirmOpen);
  const saveConfigPromptOpenRef = useRef(saveConfigPromptOpen);
  const themeSelectorOpenRef = useRef(themeSelectorOpen);
  const extensionTrustPromptOpenRef = useRef(extensionTrustPromptOpen);
  const extensionDialogRef = useRef(extensionDialog);
  // The mode callbacks read live App state (which mode is running, its context),
  // so they are reached through refs rather than captured when the chain is built.
  const isFileViewModeActiveRef = useRef(isFileViewModeActive);
  const exitFileViewModeRef = useRef(exitFileViewMode);
  const sendFileViewModeKeyRef = useRef(sendFileViewModeKey);
  const isKeyboardModeActiveRef = useRef(isKeyboardModeActive);
  const isDraftFocusPendingRef = useRef(isDraftFocusPending);
  const queueDraftInputRef = useRef(queueDraftInput);
  const flushDraftInputRef = useRef(flushDraftInput);
  const exitKeyboardModeRef = useRef(exitKeyboardMode);
  const sendKeyboardModeKeyRef = useRef(sendKeyboardModeKey);
  const isFilterPromptOpenRef = useRef(isFilterPromptOpen);
  const queueFilterInputRef = useRef(queueFilterInput);
  // These three close over live dialog state (the highlighted option, the typed
  // text), so they are read through refs rather than captured once.
  const acceptExtensionDialogRef = useRef(acceptExtensionDialog);
  const cancelExtensionDialogRef = useRef(cancelExtensionDialog);
  const moveExtensionDialogSelectionRef = useRef(moveExtensionDialogSelection);

  activeMenuIdRef.current = activeMenuId;
  commandsRef.current = commands;
  clearVisualSelectionRef.current = clearVisualSelection;
  focusAreaRef.current = focusArea;
  promptActiveRef.current = promptActive;
  showAgentSkillRef.current = showAgentSkill;
  showHelpRef.current = showHelp;
  reviewQuitConfirmOpenRef.current = reviewQuitConfirmOpen;
  saveConfigPromptOpenRef.current = saveConfigPromptOpen;
  themeSelectorOpenRef.current = themeSelectorOpen;
  extensionTrustPromptOpenRef.current = extensionTrustPromptOpen;
  extensionDialogRef.current = extensionDialog;
  isFileViewModeActiveRef.current = isFileViewModeActive;
  exitFileViewModeRef.current = exitFileViewMode;
  sendFileViewModeKeyRef.current = sendFileViewModeKey;
  isKeyboardModeActiveRef.current = isKeyboardModeActive;
  isDraftFocusPendingRef.current = isDraftFocusPending;
  queueDraftInputRef.current = queueDraftInput;
  flushDraftInputRef.current = flushDraftInput;
  exitKeyboardModeRef.current = exitKeyboardMode;
  sendKeyboardModeKeyRef.current = sendKeyboardModeKey;
  isFilterPromptOpenRef.current = isFilterPromptOpen;
  queueFilterInputRef.current = queueFilterInput;
  acceptExtensionDialogRef.current = acceptExtensionDialog;
  cancelExtensionDialogRef.current = cancelExtensionDialog;
  moveExtensionDialogSelectionRef.current = moveExtensionDialogSelection;

  /**
   * Stop a key dead: the focused renderable never sees it, and neither do
   * sibling global listeners (job control's Ctrl-C/Ctrl-Z handlers).
   *
   * `preventDefault()` alone would stop the renderable; adding
   * `stopPropagation()` matches what the modal prompts have always done, and
   * a key a handler owned outright has no other legitimate audience.
   */
  const consumeKey = (key: KeyEvent) => {
    key.preventDefault();
    key.stopPropagation();
  };

  /**
   * Move an ordered modal surface through the active review keymap.
   *
   * OpenTUI routes keyboard input through this app-level hook rather than modal renderables,
   * so this is the shared route for every window that presents a vertical selection.
   */
  const moveVerticalModalSelection = (key: KeyEvent, move: (delta: number) => void): boolean => {
    const direction = verticalCommandDirection(commandsRef.current, key);
    if (direction === undefined) {
      return false;
    }

    move(direction);
    return true;
  };

  /** F10 toggles the menu bar, except while a note draft outranks it. */
  const handleMenuToggleShortcut = (key: KeyEvent): KeyOwner => {
    if (key.name !== "f10") {
      return "notMine";
    }

    // The note composer owns the whole keyboard except its own escape
    // hatches; popping the menu bar over an in-progress draft would route the
    // next keystrokes away from the user's text. Swallow rather than forward:
    // the textarea has no use for F10 as text.
    if (focusAreaRef.current === "note") {
      return "mine";
    }

    if (activeMenuIdRef.current) {
      closeMenu();
    } else {
      openMenu("file");
    }

    return "mine";
  };

  /**
   * Own every key while the feedback form is open.
   *
   * Text goes to its focused input as `"focused"`, and its escape hatches (Escape, Ctrl-S, Tab)
   * are the form's own, so no keystroke typed into feedback can run a review command.
   */
  const handleFeedbackFormShortcut = (key: KeyEvent): KeyOwner =>
    handleFeedbackKeyRef.current?.(key) ?? "notMine";

  /** Escape closes the topmost open overlay (agent skill, then help). */
  const handleDialogShortcut = (key: KeyEvent): KeyOwner => {
    if (!isEscapeKey(key)) {
      return "notMine";
    }

    if (showAgentSkillRef.current) {
      closeAgentSkill();
      return "mine";
    }

    if (showHelpRef.current) {
      closeHelp();
      return "mine";
    }

    return "notMine";
  };

  /**
   * Own every key while the discard-review-work quit prompt is up.
   *
   * Enter or y confirms the quit, Escape or n keeps the review open, and every
   * other key is swallowed so it cannot act on the review behind the prompt.
   */
  const handleReviewQuitConfirmShortcut = (key: KeyEvent): KeyOwner => {
    if (!reviewQuitConfirmOpenRef.current) {
      return "notMine";
    }

    if (key.name === "return" || key.name === "enter" || key.name === "y") {
      confirmReviewQuit();
      return "mine";
    }

    if (isEscapeKey(key) || key.name === "n") {
      cancelReviewQuit();
      return "mine";
    }

    return "mine";
  };

  /**
   * Own every key while the save-config prompt is up.
   *
   * A modal question is on screen; keys it does not recognize are swallowed
   * rather than allowed to quietly act on the review behind it.
   */
  const handleSaveConfigPromptShortcut = (key: KeyEvent): KeyOwner => {
    if (!saveConfigPromptOpenRef.current) {
      return "notMine";
    }

    handleViewPreferenceQuitPromptKey(key, {
      saveViewPreferencesAndQuit,
      discardViewPreferencesAndQuit,
      neverAskToSaveViewPreferencesAndQuit,
      closeSaveConfigPrompt,
    });
    return "mine";
  };

  /**
   * Own every key while the repo-extension trust prompt is up.
   *
   * The prompt is a security decision, so no key may fall through to review
   * navigation and leave it ambiguous which choice the user just made. Escape
   * is deliberately the same as "not now": dismiss, persist nothing.
   */
  const handleExtensionTrustPromptShortcut = (key: KeyEvent): KeyOwner => {
    if (!extensionTrustPromptOpenRef.current) {
      return "notMine";
    }

    if (key.name === "return" || key.name === "enter" || key.name === "t" || key.sequence === "t") {
      trustRepoExtensions();
      return "mine";
    }

    if (key.name === "n" || key.sequence === "n") {
      denyRepoExtensions();
      return "mine";
    }

    if (isEscapeKey(key)) {
      closeExtensionTrustPrompt();
      return "mine";
    }

    return "mine";
  };

  /**
   * Own every key while an extension dialog is up.
   *
   * Modal in the same sense the trust prompt is: a question is on screen and no
   * key may quietly do something else with the review behind it. It sits below
   * Hunk's own app-critical prompts — those are about the session itself, and an
   * extension may not outrank them — and above menus, help, and the command
   * table.
   *
   * The input kind is the one non-modal-shaped answer: keys it does not act on
   * are the text the user is typing into the dialog's focused field, so they
   * are the focused widget's, not swallowed.
   */
  const handleExtensionDialogShortcut = (key: KeyEvent): KeyOwner => {
    const dialog = extensionDialogRef.current;
    if (!dialog) {
      return "notMine";
    }

    if (isEscapeKey(key)) {
      cancelExtensionDialogRef.current();
      return "mine";
    }

    if (key.name === "return" || key.name === "enter") {
      acceptExtensionDialogRef.current();
      return "mine";
    }

    if (dialog.kind === "select") {
      if (moveVerticalModalSelection(key, moveExtensionDialogSelectionRef.current)) {
        return "mine";
      }

      if (key.name === "up") {
        moveExtensionDialogSelectionRef.current(-1);
        return "mine";
      }

      if (key.name === "down" || key.name === "tab") {
        moveExtensionDialogSelectionRef.current(key.shift ? -1 : 1);
        return "mine";
      }
    }

    if (dialog.kind === "confirm") {
      if (key.name === "y" || key.sequence === "y") {
        acceptExtensionDialogRef.current();
        return "mine";
      }

      if (key.name === "n" || key.sequence === "n") {
        cancelExtensionDialogRef.current();
        return "mine";
      }
    }

    return dialog.kind === "input" ? "focused" : "mine";
  };

  /** Own every key while the theme selector is up; it is a modal surface. */
  const handleThemeSelectorShortcut = (key: KeyEvent): KeyOwner => {
    if (!themeSelectorOpenRef.current) {
      return "notMine";
    }

    if (isEscapeKey(key)) {
      closeThemeSelector();
      return "mine";
    }

    if (moveVerticalModalSelection(key, moveThemeSelector)) {
      return "mine";
    }

    if (key.name === "up") {
      moveThemeSelector(-1);
      return "mine";
    }

    if (key.name === "down") {
      moveThemeSelector(1);
      return "mine";
    }

    if (key.name === "tab") {
      moveThemeSelector(key.shift ? -1 : 1);
      return "mine";
    }

    if (key.name === "return" || key.name === "enter") {
      acceptThemeSelector();
      return "mine";
    }

    const section = themeSelectorSectionForKey(key);
    if (section) {
      jumpThemeSelectorToSection(section);
      return "mine";
    }

    // Swallow everything else: an unrecognized key must not scroll or edit the
    // review behind the selector.
    return "mine";
  };

  /**
   * Navigate an open dropdown menu.
   *
   * Deliberately not fully modal: the final `"notMine"` is load-bearing. Menu
   * items advertise single-key accelerators (`q`, `r`, `/`…), and those keys
   * must keep falling through to the command table, which consumes on match
   * and closes the menu via `closesMenu`.
   */
  const handleMenuShortcut = (key: KeyEvent): KeyOwner => {
    if (!activeMenuIdRef.current) {
      return "notMine";
    }

    if (isEscapeKey(key)) {
      closeMenu();
      return "mine";
    }

    if (key.name === "left") {
      switchMenu(-1);
      return "mine";
    }

    if (key.name === "right" || key.name === "tab") {
      switchMenu(1);
      return "mine";
    }

    if (moveVerticalModalSelection(key, moveMenuItem)) {
      return "mine";
    }

    if (key.name === "up") {
      moveMenuItem(-1);
      return "mine";
    }

    if (key.name === "down") {
      moveMenuItem(1);
      return "mine";
    }

    if (key.name === "return" || key.name === "enter") {
      activateCurrentMenuItem();
      return "mine";
    }

    return "notMine";
  };

  /**
   * Route keys around the focused text inputs (the status-line prompt and the
   * inline note draft).
   *
   * Both inputs receive their characters through OpenTUI's renderable path,
   * which consuming would cut off — so plain typing is `"focused"`, and only
   * the inputs' explicit escape hatches (Tab out of the filter, Escape on a
   * draft, and the resolved save-note chord) are acted on here and owned as
   * `"mine"`.
   * The prompt's own Escape handling lives on the input, which clears first
   * and closes second.
   */
  const handleFocusedInputShortcut = (key: KeyEvent): KeyOwner => {
    // Asked live rather than from the last render: Tab opens the filter synchronously,
    // and the rest of the same input chunk must already be its text.
    if (isFilterPromptOpenRef.current()) {
      // Deliberately no modifier check: Shift+Tab toggles focus exactly like
      // Tab, in both its CSI-u and legacy backtab encodings.
      if (key.name === "tab") {
        // Keep this text-input escape hatch on the named command path so
        // extensions observe the same semantic action as a Tab from the file list.
        if (!executeAppCommand(commandsRef.current, "hunk.app.toggleFocusArea")) {
          toggleFocusArea();
        }
        return "mine";
      }

      // Until a render mounts the input, hold typed text in the prompt value it mounts with.
      if (focusAreaRef.current !== "filter") {
        const text = printableKeyText(key);
        if (text !== undefined) queueFilterInputRef.current(text);
        return "mine";
      }

      // Everything else is the filter's text.
      return "focused";
    }

    if (promptActiveRef.current) {
      // An extension prompt has no host escape hatch: every key is its text.
      return "focused";
    }

    // React may commit note focus before the windowed editor mounts. Until a
    // real editor is focused, this transition owns keys in either focus state.
    if (isDraftFocusPendingRef.current() && !renderer.currentFocusedEditor) {
      if (isEscapeKey(key)) {
        cancelDraftNote();
        return "mine";
      }
      const save = findAppCommandById(commandsRef.current, "hunk.review.saveNote");
      const saveOwner = noteComposerSaveOwner(save?.keys ?? [], key, () =>
        executeAppCommand(commandsRef.current, "hunk.review.saveNote"),
      );
      if (saveOwner) return saveOwner;

      const text = printableKeyText(key);
      if (text !== undefined) queueDraftInputRef.current(text);
      return "mine";
    }

    if (focusAreaRef.current !== "note") {
      // Extension panes also own editors outside the host focus-area state.
      return renderer.currentFocusedEditor ? "focused" : "notMine";
    }

    // The draft editor owns the keyboard now, so input held for it during the
    // transition is delivered first and this key lands after it. One input
    // chunk's keys are routed before any render answers, which is why the
    // delivery also happens here rather than only after a commit.
    if (isDraftFocusPendingRef.current()) {
      flushDraftInputRef.current();
    }

    if (isEscapeKey(key)) {
      cancelDraftNote();
      return "mine";
    }

    const save = findAppCommandById(commandsRef.current, "hunk.review.saveNote");
    const saveOwner = noteComposerSaveOwner(save?.keys ?? [], key, () =>
      executeAppCommand(commandsRef.current, "hunk.review.saveNote"),
    );
    if (saveOwner) {
      return saveOwner;
    }

    // Everything else is the note draft's text, including keys that double as
    // command bindings.
    return "focused";
  };

  /**
   * Route keys to an extension file view's interactive mode.
   *
   * Deliberately below the focused text inputs: a filter or note draft the user
   * is typing into still outranks a mode, whose file is behind that input
   * anyway. Everything else the modal surfaces did not claim is offered to the
   * extension before the command table, plain characters included — that is the
   * whole point of a mode, and the reason a bound letter must not fire while
   * one is running.
   *
   * The answers are two-state on purpose. `"handled"` and `"exit"` are `"mine"`,
   * which consumes the key so the focused scroll box never also scrolls on it;
   * `"pass"` is `"notMine"`, which leaves the key to the command table and the
   * scroll box exactly as if no mode were running. `"focused"` would be wrong
   * in both directions: a mode is not a text input, and ending the chain
   * without consuming would suppress commands while still scrolling.
   *
   * Ownership is asked of App, never remembered from the last render. OpenTUI
   * hands over every key of one input chunk synchronously, so the mode can end
   * partway through a flush — an Escape that exits, an `"exit"` result — and each
   * later key in that same chunk must be routed exactly as if no mode had ever
   * been running, Escape included.
   */
  const handleFileViewModeShortcut = (key: KeyEvent): KeyOwner => {
    if (!isFileViewModeActiveRef.current()) {
      return "notMine";
    }

    // Host-owned, never delivered: whatever the mode does with its other keys,
    // Escape is the way out.
    if (isEscapeKey(key)) {
      exitFileViewModeRef.current();
      return "mine";
    }

    const result = sendFileViewModeKeyRef.current(toExtensionKeyEvent(key));
    if (result === "pass") {
      return "notMine";
    }

    if (result === "exit") {
      exitFileViewModeRef.current();
    }

    return "mine";
  };

  /** Route review-level keys through the one active session extension mode. */
  const handleKeyboardModeShortcut = (key: KeyEvent): KeyOwner => {
    if (!isKeyboardModeActiveRef.current()) {
      return "notMine";
    }

    // The host reserves Escape as a guaranteed way out of third-party routing.
    if (isEscapeKey(key)) {
      exitKeyboardModeRef.current();
      return "mine";
    }

    const result = sendKeyboardModeKeyRef.current(toExtensionKeyEvent(key));
    if (result === "pass") return "notMine";
    if (result === "exit") exitKeyboardModeRef.current();
    return "mine";
  };

  /** Dispatch one command shortcut and honor its menu-closing policy. */
  const dispatchCommandShortcut = (key: KeyEvent) => {
    // Dispatch consumes on match (preventDefault inside the loop), so a key
    // that runs a command never doubles as a scroll-box or input key.
    const matched = dispatchAppCommand(commandsRef.current, key);
    if (matched?.closesMenu) {
      closeMenu();
    }
    return matched !== undefined;
  };

  useKeyboard((key: KeyEvent) => {
    // Route through the active menu first. Its navigation keys stay host-owned,
    // while an advertised accelerator gets one direct trip to the command table
    // before focused inputs or extension modes can claim it.
    const surfaceOwned = routeKeyOwnership(
      [
        handleExtensionTrustPromptShortcut,
        handleReviewQuitConfirmShortcut,
        handleSaveConfigPromptShortcut,
        handleExtensionDialogShortcut,
        handleFeedbackFormShortcut,
        handleMenuToggleShortcut,
        handleDialogShortcut,
        handleThemeSelectorShortcut,
        handleMenuShortcut,
      ],
      key,
      consumeKey,
    );
    if (surfaceOwned) return;

    if (activeMenuIdRef.current && dispatchCommandShortcut(key)) return;

    // Without an open-menu command match, focused inputs and extension modes
    // keep their ordinary precedence ahead of the command table.
    const reviewOwned = routeKeyOwnership(
      [handleFocusedInputShortcut, handleFileViewModeShortcut, handleKeyboardModeShortcut],
      key,
      consumeKey,
    );
    if (reviewOwned) return;

    // Clear only when a selection is active; otherwise Escape remains available to an
    // extension command because Clear Selection no longer owns a global binding.
    if (isEscapeKey(key) && clearVisualSelectionRef.current?.()) {
      consumeKey(key);
      return;
    }
    dispatchCommandShortcut(key);
  });
}
