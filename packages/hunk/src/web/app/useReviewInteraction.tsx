/** @jsxImportSource react */
/**
 * The page's writing side: note composers, note actions, the shared toggles, and refresh.
 *
 * Every gesture that changes the review converges here — keys (`c`, `E`, `R`, `D`, `a`, `r`,
 * the save chord), card buttons, gutter clicks and line drags, the filter field, and the
 * refresh button — and leaves as one review action through `session.actions`, or as the
 * refresh route. Which note a key means comes from the shared lowering
 * (`lowerAppCommandToReviewIntent`), exactly as in the terminal; the page then writes with the
 * direct intents rather than the shared draft slot. Note visibility and the filter are shared
 * review state by product decision, so they are posted, and the page shows them once the
 * shared state echoes them back.
 *
 * A composer renders only inside its file's diff, so every way of opening one first asks
 * `showFileDiff` to put that file's diff on screen: a rendered Markdown file returns to its
 * diff and a collapsed viewed file expands, then the composer opens where the reader sees it:
 * `c` writes on a line in view (`../notes/composerViewport.ts`), a composer past an edge is
 * scrolled into view once, when it is asked for, and canceling it scrolls back.
 *
 * Owns no review state. Composers live in `session.composers`, failures with no nearer place go
 * to `session.toasts`, and everything the page shows still comes from the mirrors.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { reviewDefaultHunkLineTarget } from "../../core/review/geometry";
import { selectStoredReviewNoteById } from "../../core/review/selectors";
import { reviewNoteOwnerHunkIndex } from "../../core/review/state";
import type { ReviewSide } from "../../core/review/types";
import {
  lowerAppCommandToReviewIntent,
  type AppCommandCatalogEntry,
} from "../../core/run/commandCatalog";
import { reviewNoteLocationWords } from "../../core/review/noteLabels";
import type { ReviewSharedState } from "../../session/reviewSharedState";
import { reviewActionFailure } from "../actions/reviewActions";
import { REVIEW_SESSION_ENDED_MESSAGE } from "../session/failureMessages";
import { noteComposerKey, type NoteComposer } from "../notes/composerStore";
import { composerScrollDistance, noteLineInView } from "../notes/composerViewport";
import { NoteComposerView } from "../notes/NoteComposerView";
import { noteRemovalAction, saveNoteComposer } from "../notes/noteActions";
import type { WebNoteActionHints, WebNoteCardAction } from "../notes/noteCards";
import type { ReviewNoteInteraction } from "../notes/noteInteraction";
import { reviewNotePlacement } from "../notes/noteProjection";
import { reviewNoteLineTarget, reviewNoteRangeTarget } from "../notes/noteTargets";
import type { ReviewSession } from "../session/reviewSession";
import { planReviewFileRender } from "../stream/fileProjection";
import type { ReviewStreamController } from "../stream/ReviewStream";
import type { WebImplementedCommandId } from "../commands/webCommandTable";
import { FilterEditSequence } from "./filterEdits";
import { focusIsWithin, focusNoteCard, focusReviewStream } from "./focusReturn";

/** How long the filter field waits for typing to pause before it sets the shared filter. */
export const FILTER_DEBOUNCE_MS = 300;

/** Where one composer goes, in the words its header shows. */
function composerLocation(composer: NoteComposer) {
  if (composer.target && "preferred" in composer.target)
    return reviewNoteLocationWords(composer.target);
  return reviewNoteLocationWords(
    composer.side === "old"
      ? { oldRange: [composer.line, composer.line] }
      : { newRange: [composer.line, composer.line] },
  );
}

/** How soon after a tap the browser sends the mouse events it makes up for it. */
const TAP_MOUSE_EVENTS_MS = 100;

/**
 * Keep the focus a tap's composer takes. A line is picked when the finger lifts; the browser then
 * sends a made-up `mousedown` at the same spot, which would move focus from the new composer to
 * the stream. A real mouse has pressed already by then, so nothing of its own is cancelled.
 */
function keepFocusAfterTap() {
  const keep = (event: MouseEvent) => event.preventDefault();
  window.addEventListener("mousedown", keep, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("mousedown", keep, true), TAP_MOUSE_EVENTS_MS);
}

/** The drawn stream, as far as placing composers needs it. */
export interface ComposerStream {
  controller: RefObject<ReviewStreamController | null>;
  layout: "split" | "unified";
}

/** The page's writing side for one session. */
export function useReviewInteraction(
  session: ReviewSession,
  shared: ReviewSharedState | undefined,
  sessionEnded = false,
  showFileDiff?: (fileKey: string) => void,
  keyHint?: (commandId: WebImplementedCommandId) => string | undefined,
  stream?: ComposerStream,
) {
  const { composers, actions, toasts, announcer, review } = session;
  // Opening a composer or refreshing after the session ended would write to nothing; say so
  // once, in the same words as a refused send, instead of opening a form that cannot save.
  const endedRef = useRef(sessionEnded);
  endedRef.current = sessionEnded;
  const refuseIfEnded = useCallback(() => {
    if (!endedRef.current) return false;
    toasts.show(REVIEW_SESSION_ENDED_MESSAGE);
    return true;
  }, [toasts]);

  const streamRef = useRef(stream);
  streamRef.current = stream;
  // The composer the reader just asked for, until it shows. Files unmount and mount again as the
  // reader scrolls, and a composer coming back that way must not pull the viewport to itself.
  const askedFor = useRef<string | undefined>(undefined);
  // Where the stream was before a composer scrolled it, and where that left it.
  const revealed = useRef<{ key: string; from: number; to: number } | undefined>(undefined);

  /** Open a composer and note that it is to be shown. */
  const openComposer = useCallback(
    (composer: Parameters<typeof composers.open>[0]) => {
      const key = noteComposerKey(composer);
      askedFor.current = key;
      // Saving closes a composer without canceling it, and a reopened edit has the same key. A
      // draft that is still open keeps its record, so canceling it still returns the reader.
      if (!composers.getSnapshot().some((open) => open.key === key)) revealed.current = undefined;
      composers.open(composer);
    },
    [composers],
  );

  /** Scroll a composer the reader just asked for into view. */
  const showComposer = useCallback((key: string, form: HTMLElement) => {
    if (askedFor.current !== key) return;
    askedFor.current = undefined;
    const controller = streamRef.current?.controller.current;
    const element = controller?.element();
    if (!controller || !element) return;
    const distance = composerScrollDistance(element, form);
    if (distance === 0) return;
    const from = element.scrollTop;
    controller.scrollTo(from + distance);
    revealed.current = { key, from, to: element.scrollTop };
  }, []);

  /** Close a composer without saving, returning to where the reader was if it moved them. */
  const cancelComposer = useCallback(
    (key: string) => {
      const moved = revealed.current?.key === key ? revealed.current : undefined;
      if (askedFor.current === key) askedFor.current = undefined;
      composers.close(key);
      if (!moved) return;
      revealed.current = undefined;
      const controller = streamRef.current?.controller.current;
      // A reader who scrolled on since then stays where they went.
      if (controller?.element()?.scrollTop === moved.to) controller.scrollTo(moved.from);
    },
    [composers],
  );

  /** The file as the page shows it, its gaps, and its drawn hunks. */
  const fileView = useCallback(
    (fileKey: string) => {
      const state = review.store.getSnapshot();
      const file = state.document.files.find((candidate) => candidate.key === fileKey);
      if (!file) return undefined;
      const plan = planReviewFileRender(file, state);
      return { file, plan, drawn: plan.metadata?.hunks ?? file.hunks };
    },
    [review],
  );

  /** Open a composer for a new note on lines the reader picked. */
  const openOnLines = useCallback(
    (fileKey: string, side: ReviewSide, start: number, end: number) => {
      if (refuseIfEnded()) return;
      const view = fileView(fileKey);
      if (!view) return;
      const pick = reviewNoteRangeTarget(view.file, view.plan.gaps, side, start, end);
      if (!pick) return;
      keepFocusAfterTap();
      showFileDiff?.(fileKey);
      openComposer({
        kind: "new",
        fileKey,
        hunkIndex: pick.hunkIndex,
        side: pick.side,
        line: pick.line,
        target: pick.target,
        ...(pick.expandedLineProof ? { expandedLineProof: pick.expandedLineProof } : {}),
        contentIdentity: view.file.contentIdentity,
      });
    },
    [fileView, openComposer, refuseIfEnded, showFileDiff],
  );

  /** Open a composer replying to, or editing, one stored note. */
  const openOnNote = useCallback(
    (kind: "reply" | "edit", noteId: string) => {
      if (refuseIfEnded()) return;
      const state = review.store.getSnapshot();
      const entry = selectStoredReviewNoteById(state, noteId);
      const view = entry ? fileView(entry.note.fileKey) : undefined;
      if (!entry || !view) return;
      const placement = reviewNotePlacement(entry.note, { hunks: view.drawn });
      showFileDiff?.(entry.note.fileKey);
      openComposer({
        kind,
        fileKey: entry.note.fileKey,
        hunkIndex: reviewNoteOwnerHunkIndex(entry.note),
        side: placement.side,
        line: placement.line,
        ...(kind === "reply" ? { parentId: noteId } : { noteId, body: entry.note.summary }),
        contentIdentity: view.file.contentIdentity,
      });
    },
    [fileView, openComposer, refuseIfEnded, review, showFileDiff],
  );

  /**
   * Open a composer for a new note on the selected hunk (`c`): on its default line while that is
   * in view, else on its line nearest the middle of the viewport.
   */
  const openOnSelection = useCallback(() => {
    if (refuseIfEnded()) return;
    const { selection } = review.store.getSnapshot();
    const view = selection.fileKey ? fileView(selection.fileKey) : undefined;
    const hunk = view?.file.hunks[selection.hunkIndex];
    if (!view || !hunk || !selection.fileKey) return;
    const element = streamRef.current?.controller.current?.element();
    const fallback = reviewDefaultHunkLineTarget(hunk);
    const line = element
      ? noteLineInView(element, view.file, selection.hunkIndex, streamRef.current!.layout, fallback)
      : fallback;
    const pick = reviewNoteLineTarget(view.file, view.plan.gaps, line.side, line.line);
    showFileDiff?.(selection.fileKey);
    openComposer({
      kind: "new",
      fileKey: selection.fileKey,
      hunkIndex: selection.hunkIndex,
      side: line.side,
      line: line.line,
      ...(pick ? { target: pick.target } : {}),
      contentIdentity: view.file.contentIdentity,
    });
  }, [fileView, openComposer, refuseIfEnded, review, showFileDiff]);

  /** Remove one stored note, as the terminal's `D` does. */
  const removeNote = useCallback(
    async (noteId: string) => {
      const entry = selectStoredReviewNoteById(review.store.getSnapshot(), noteId);
      if (!entry) return;
      const card = `.note-card[data-note-id="${CSS.escape(noteId)}"]`;
      const focused = focusIsWithin(card);
      const outcome = await actions.send(noteRemovalAction(entry.note));
      if (!outcome.ok) {
        toasts.show(outcome.message);
        return;
      }
      announcer.say("Note deleted");
      // The card may already be gone, which leaves focus on the body.
      if (focused && (document.activeElement === document.body || focusIsWithin(card))) {
        focusReviewStream();
      }
    },
    [actions, announcer, review, toasts],
  );

  /** Make one note the active one, where `E`, `R`, and `D` act. */
  const selectNote = useCallback(
    (fileKey: string, noteId: string) => {
      const entry = selectStoredReviewNoteById(review.store.getSnapshot(), noteId);
      if (!entry) return;
      review.apply({
        type: "selection/select",
        fileKey,
        hunkIndex: reviewNoteOwnerHunkIndex(entry.note),
        reveal: { anchor: "none", scrollToNote: false },
        activeNoteId: noteId,
      });
    },
    [review],
  );

  // The user notes that existed when each composer was sent, to tell which one it wrote.
  const notesBeforeSave = useRef(new Map<string, ReadonlySet<string>>());
  const save = useCallback(
    async (composer: NoteComposer) => {
      if (composer.status !== "sending") {
        const { userNotes } = review.store.getSnapshot();
        notesBeforeSave.current.set(composer.key, new Set(userNotes.map(({ note }) => note.id)));
      }
      await saveNoteComposer(
        composer,
        composers,
        actions,
        (fileKey) =>
          session.mirror.getSnapshot().document.files.find((file) => file.key === fileKey)
            ?.contentIdentity,
      );
    },
    [actions, composers, review, session],
  );

  // A composer closes when its note lands or the reader cancels it. Its focus goes to the note
  // it wrote, edited, or replied to, or to the stream when a new note was cancelled.
  useEffect(() => {
    let shown = composers.getSnapshot();
    return composers.subscribe(() => {
      const next = composers.getSnapshot();
      const closed = shown.filter(({ key }) => !next.some((composer) => composer.key === key));
      shown = next;
      for (const composer of closed) {
        const saved = composer.awaiting !== undefined;
        const before = notesBeforeSave.current.get(composer.key);
        notesBeforeSave.current.delete(composer.key);
        if (saved) announcer.say("Note saved");
        if (!focusIsWithin(`[data-composer-key="${CSS.escape(composer.key)}"]`)) continue;
        // The note with focus is the active one, so `E`, `R`, and `D` act on what the reader sees.
        focusNoteCard(
          () =>
            saved && composer.kind !== "edit"
              ? review.store
                  .getSnapshot()
                  .userNotes.findLast(
                    ({ note }) => note.fileKey === composer.fileKey && !before?.has(note.id),
                  )?.note.id
              : (composer.noteId ?? composer.parentId),
          (noteId) => selectNote(composer.fileKey, noteId),
        );
      }
    });
  }, [announcer, composers, review, selectNote]);

  // Composers render from the store's latest copy, so typing never waits on a prop chain.
  const renderComposer = useCallback(
    (composer: NoteComposer) => (
      <NoteComposerView
        composer={composer}
        location={composerLocation(composer)}
        onChange={(body) => composers.update(composer.key, { body, status: "editing" })}
        onSave={() => void save(composers.getSnapshot().find((c) => c.key === composer.key)!)}
        onCancel={() => cancelComposer(composer.key)}
        onFocused={(form) => showComposer(composer.key, form)}
        sessionEnded={sessionEnded}
      />
    ),
    [cancelComposer, composers, save, sessionEnded, showComposer],
  );

  // The note keys act on the active note; card buttons name them in their tooltips.
  const replyHint = keyHint?.("hunk.review.replyToActiveNote");
  const editHint = keyHint?.("hunk.review.editActiveNote");
  const deleteHint = keyHint?.("hunk.review.deleteActiveNote");
  const actionHints: WebNoteActionHints = useMemo(
    () => ({
      ...(replyHint ? { reply: replyHint } : {}),
      ...(editHint ? { edit: editHint } : {}),
      ...(deleteHint ? { delete: deleteHint } : {}),
    }),
    [replyHint, editHint, deleteHint],
  );

  const interaction: ReviewNoteInteraction = useMemo(
    () => ({
      actionHints,
      renderComposer,
      onPickLines: openOnLines,
      onNoteAction: (fileKey: string, action: WebNoteCardAction | "select", noteId: string) => {
        if (action === "select") selectNote(fileKey, noteId);
        else if (action === "delete") void removeNote(noteId);
        else openOnNote(action, noteId);
      },
    }),
    [actionHints, openOnLines, openOnNote, removeNote, renderComposer, selectNote],
  );

  // A sent composer closes once the shared state shows what it wrote; a restored draft whose
  // file changed underneath it says so.
  useEffect(() => {
    if (shared) {
      composers.settleSent({ generation: shared.generation, stateRevision: shared.stateRevision });
    }
  }, [composers, shared]);
  const documentFiles = review.store.getSnapshot().document.files;
  useEffect(() => {
    if (documentFiles.length === 0) return;
    composers.reconcileContent(
      new Map(documentFiles.map((file) => [file.key, file.contentIdentity])),
    );
  }, [composers, documentFiles]);

  /** Run a note key (`E`, `R`, `D`) on the note the shared lowering names. */
  const noteCommand = useCallback(
    (entry: AppCommandCatalogEntry) => {
      const intent = lowerAppCommandToReviewIntent(entry, {
        count: 1,
        state: review.store.getSnapshot(),
      });
      if (!intent) return;
      if (intent.type === "notes/start-edit") openOnNote("edit", intent.noteId);
      else if (intent.type === "notes/start-reply") openOnNote("reply", intent.noteId);
      else if (intent.type === "notes/remove-user" || intent.type === "notes/remove-live") {
        void removeNote(intent.noteId);
      }
    },
    [openOnNote, removeNote, review],
  );

  /** Save the composer that holds focus (`hunk.review.saveNote`). */
  const saveFocused = useCallback(() => {
    const key = (document.activeElement?.closest("[data-composer-key]") as HTMLElement | null)
      ?.dataset.composerKey;
    const composer = composers.getSnapshot().find((candidate) => candidate.key === key);
    if (composer) void save(composer);
  }, [composers, save]);

  /** Flip agent-note visibility for every surface (`a`). */
  const toggleAgentNotes = useCallback(async () => {
    const visible = !review.store.getSnapshot().showAgentNotes;
    const outcome = await actions.send({ type: "notes/set-visibility", visible });
    if (outcome.ok) announcer.say(visible ? "Agent notes shown" : "Agent notes hidden");
    else toasts.show(outcome.message);
  }, [actions, announcer, review, toasts]);

  // The filter field: local text, sent once typing pauses, replaced by the shared value when
  // another surface changes it while the field is idle.
  const [filterText, setFilterText] = useState(shared?.filter ?? "");
  const filterTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const filterEdits = useRef(new FilterEditSequence());
  const sharedFilter = shared?.filter ?? "";
  const sharedFilterRef = useRef(sharedFilter);
  sharedFilterRef.current = sharedFilter;
  useEffect(() => {
    if (!filterEdits.current.editing) setFilterText(sharedFilter);
  }, [sharedFilter]);
  useEffect(() => () => clearTimeout(filterTimer.current), []);
  const changeFilter = useCallback(
    (text: string) => {
      setFilterText(text);
      const sequence = filterEdits.current.edit();
      clearTimeout(filterTimer.current);
      filterTimer.current = setTimeout(async () => {
        const outcome = await actions.send({ type: "filter/set", filter: text });
        const latest = filterEdits.current.settle(sequence);
        if (outcome.ok) return;
        toasts.show(outcome.message);
        // The session never accepted this text; show the filter it actually holds.
        if (latest) setFilterText(sharedFilterRef.current);
      }, FILTER_DEBOUNCE_MS);
    },
    [actions, toasts],
  );

  // Refresh: the session reopens its input, paced by the session; the page shows it working.
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useCallback(async () => {
    if (refreshing || refuseIfEnded()) return;
    setRefreshing(true);
    try {
      await session.client.refresh();
    } catch (error) {
      toasts.show(reviewActionFailure(error).message);
    } finally {
      setRefreshing(false);
    }
  }, [refreshing, refuseIfEnded, session, toasts]);

  return {
    interaction,
    openOnSelection,
    noteCommand,
    saveFocused,
    toggleAgentNotes,
    filterText,
    changeFilter,
    refreshing,
    refresh,
  };
}
