import { afterEach, describe, expect, jest, test } from "bun:test";
import {
  createTestReviewState,
  createTestStoredNote,
} from "../../../../../test/helpers/review-store-helpers";
import { describeReviewPlace, NAVIGATION_ANNOUNCE_DELAY_MS, WebAnnouncer } from "./announcer";

afterEach(() => {
  jest.useRealTimers();
});

describe("WebAnnouncer", () => {
  // Intent: a held `]` crosses many hunks a second; only the one it stops on is worth hearing.
  test("speaks only the place navigation pauses on", () => {
    jest.useFakeTimers();
    const announcer = new WebAnnouncer();
    const heard: string[] = [];
    announcer.subscribe(() => heard.push(announcer.getSnapshot().message));

    announcer.sayPlace("hunk 1");
    jest.advanceTimersByTime(NAVIGATION_ANNOUNCE_DELAY_MS - 1);
    announcer.sayPlace("hunk 2");
    jest.advanceTimersByTime(NAVIGATION_ANNOUNCE_DELAY_MS - 1);
    expect(heard).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(heard).toEqual(["hunk 2"]);
  });

  test("gives a repeated message a new id so it is read again", () => {
    const announcer = new WebAnnouncer();
    announcer.say("Note saved");
    const first = announcer.getSnapshot();
    announcer.say("Note saved");
    expect(announcer.getSnapshot()).toEqual({ id: first.id + 1, message: "Note saved" });
  });
});

describe("describeReviewPlace", () => {
  test("names the file and which of its hunks is selected", () => {
    const state = createTestReviewState(["alpha"]);
    const file = state.document.files[0]!;
    expect(describeReviewPlace(state)).toBe(`${file.path}, hunk 1 of ${file.hunks.length}`);
    expect(
      describeReviewPlace({ ...state, selection: { ...state.selection, fileKey: null } }),
    ).toBeUndefined();
  });

  test("adds the note navigation landed on, and only then", () => {
    const base = createTestReviewState(["alpha"]);
    const note = createTestStoredNote({
      id: "n1",
      fileKey: "alpha",
      source: "user",
      summary: "Check\n  this",
    });
    const state = { ...base, userNotes: [note], activeNoteId: "n1" };
    expect(describeReviewPlace(state)).not.toContain("note:");
    expect(
      describeReviewPlace({ ...state, reveal: { ...state.reveal, scrollToNote: true } }),
    ).toEndWith(", note: Check this");
  });
});
