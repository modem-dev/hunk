import { describe, expect, test } from "bun:test";
import { FileSectionedList, type FileSectionSource } from "./fileSectionedList";

/** Build a list source that records each time its items are enumerated. */
function createTestSource(fileId: string, items: string[], builds: string[] = [], identity = "v1") {
  return {
    fileId,
    identity,
    build: () => {
      builds.push(`${fileId}:${identity}`);
      return items;
    },
  } satisfies FileSectionSource<string>;
}

/** Build three files with an empty one in the middle, as a rename-only file would leave. */
function createTestList(builds: string[] = []) {
  return FileSectionedList.fromSources([
    createTestSource("alpha", ["a1", "a2"], builds),
    createTestSource("empty", [], builds),
    createTestSource("gamma", ["g1", "g2", "g3"], builds),
  ]);
}

describe("FileSectionedList", () => {
  test("builds only the file being read, and only once", () => {
    const builds: string[] = [];
    const list = createTestList(builds);

    expect(list.fileIds).toEqual(["alpha", "empty", "gamma"]);
    expect(list.fileIndex("gamma")).toBe(2);
    expect(list.identityOf("gamma")).toBe("v1");
    expect(builds).toEqual([]);

    expect(list.inFile("gamma")).toEqual(["g1", "g2", "g3"]);
    expect(list.inFile("gamma")).toBe(list.inFile("gamma"));
    expect(list.last()).toBe("g3");
    expect(builds).toEqual(["gamma:v1"]);
  });

  test("answers for files it does not cover and for an empty list", () => {
    const list = createTestList();
    const empty = FileSectionedList.fromSources<string>([]);

    expect(list.inFile("missing")).toEqual([]);
    expect(list.fileIndex("missing")).toBe(-1);
    expect(list.identityOf("missing")).toBeUndefined();
    expect(empty.isEmpty()).toBe(true);
    expect(empty.first()).toBeUndefined();
    expect(empty.last()).toBeUndefined();
    expect(FileSectionedList.fromSources([createTestSource("empty", [])]).isEmpty()).toBe(true);
    expect(list.isEmpty()).toBe(false);
  });

  test("steps exactly like one clamped flat array", () => {
    const list = createTestList();
    const flat = [...list];
    expect(flat).toEqual(["a1", "a2", "g1", "g2", "g3"]);

    for (const fileId of list.fileIds) {
      list.inFile(fileId).forEach((item, itemIndex) => {
        for (let delta = -7; delta <= 7; delta += 1) {
          const target = Math.min(flat.length - 1, Math.max(0, flat.indexOf(item) + delta));
          expect(list.step(fileId, itemIndex, delta)).toBe(flat[target]!);
        }
      });
    }
  });

  test("keeps the same list when a newer one names the same content", () => {
    const list = createTestList();

    expect(list.reconcile(createTestList())).toBe(list);
  });

  test("replaces only the files whose identity changed", () => {
    const list = createTestList();
    const gamma = list.inFile("gamma");
    const next = list.reconcile(
      FileSectionedList.fromSources([
        createTestSource("alpha", ["a1", "changed"], [], "v2"),
        createTestSource("empty", []),
        createTestSource("gamma", ["g1", "g2", "g3"]),
      ]),
    );

    expect(next).not.toBe(list);
    expect([...next]).toEqual(["a1", "changed", "g1", "g2", "g3"]);
    expect(next.inFile("gamma")).toBe(gamma);
  });

  test("notices added, removed, and reordered files", () => {
    const list = createTestList();
    const alpha = createTestSource("alpha", ["a1", "a2"]);
    const empty = createTestSource("empty", []);
    const gamma = createTestSource("gamma", ["g1", "g2", "g3"]);

    const removed = list.reconcile(FileSectionedList.fromSources([alpha, empty]));
    expect([...removed]).toEqual(["a1", "a2"]);
    expect([...removed.reconcile(createTestList())]).toEqual([...list]);
    expect([...list.reconcile(FileSectionedList.fromSources([gamma, empty, alpha]))]).toEqual([
      "g1",
      "g2",
      "g3",
      "a1",
      "a2",
    ]);
  });

  test("builds an unread file from the newest equivalent source", () => {
    const builds: string[] = [];
    const list = FileSectionedList.fromSources([
      {
        fileId: "alpha",
        identity: "same",
        build: (): string[] => {
          throw new Error("A superseded measurement must be released, not read");
        },
      },
    ]);

    expect(
      list.reconcile(
        FileSectionedList.fromSources([createTestSource("alpha", ["a1"], builds, "same")]),
      ),
    ).toBe(list);
    expect(list.first()).toBe("a1");
    expect(builds).toEqual(["alpha:same"]);
  });

  test("transforms files lazily and shares untouched files after an edit", () => {
    const builds: string[] = [];
    const list = createTestList(builds);
    const upper = list.mapFiles((items) => items.map((item) => item.toUpperCase()));
    expect(builds).toEqual([]);
    expect(upper.inFile("alpha")).toEqual(["A1", "A2"]);
    expect(builds).toEqual(["alpha:v1"]);

    const edited = list.withFiles(new Map([["alpha", ["a2"]]]));
    expect([...edited]).toEqual(["a2", "g1", "g2", "g3"]);
    expect(edited.inFile("gamma")).toBe(list.inFile("gamma"));
    expect(edited.identityOf("alpha")).not.toBe(list.identityOf("alpha"));
  });
});
