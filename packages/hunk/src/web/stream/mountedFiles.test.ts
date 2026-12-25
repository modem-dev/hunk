import { describe, expect, test } from "bun:test";
import { updateMountedFiles } from "./mountedFiles";

describe("updateMountedFiles", () => {
  test("mounts files that came near and reports the ones that left", () => {
    const update = updateMountedFiles(new Set(["a", "b"]), [
      { fileKey: "a", near: false },
      { fileKey: "c", near: true },
    ]);

    expect([...update.mounted]).toEqual(["b", "c"]);
    expect(update.unmounted).toEqual(["a"]);
  });

  // Intent: a fast scroll on a busy page delivers a file's leaving and its return in one batch.
  // Nothing reports the file again while it stays on screen, so dropping it left it blank.
  test("keeps a file mounted when one batch holds its leaving and its return", () => {
    const mounted = new Set(["a", "b"]);
    const update = updateMountedFiles(mounted, [
      { fileKey: "b", near: false },
      { fileKey: "b", near: true },
    ]);

    expect(update.mounted).toBe(mounted);
    expect(update.unmounted).toEqual([]);
  });

  test("does not mount a file that came and went within one batch", () => {
    const mounted = new Set(["a"]);
    const update = updateMountedFiles(mounted, [
      { fileKey: "b", near: true },
      { fileKey: "b", near: false },
    ]);

    expect(update.mounted).toBe(mounted);
    expect(update.unmounted).toEqual([]);
  });

  test("returns the same set when nothing changed", () => {
    const mounted = new Set(["a"]);
    expect(updateMountedFiles(mounted, [{ fileKey: "a", near: true }]).mounted).toBe(mounted);
  });
});
