/**
 * Holds one ordered review-wide list as a run of items per file, each built on first read.
 *
 * The review stream has a stop for every rendered line, yet a keypress, click, or selection change
 * only ever looks inside one file or steps across a file boundary. Keeping the runs separate lets a
 * view change replace the whole list without enumerating lines in files nobody is looking at.
 */

/** Describes one file's run before its items are built. */
export interface FileSectionSource<T> {
  fileId: string;
  /**
   * Names the items this section resolves to. Two sections of one file may share an identity only
   * when their items are interchangeable, because the list then keeps whichever was built first.
   */
  identity: string;
  build: () => readonly T[];
}

/** One file's run of items, resolved at most once. */
class FileSection<T> {
  readonly fileId: string;
  readonly identity: string;
  #build: (() => readonly T[]) | null;
  #items: readonly T[] | null = null;

  constructor({ fileId, identity, build }: FileSectionSource<T>) {
    this.fileId = fileId;
    this.identity = identity;
    this.#build = build;
  }

  /** Return the section's items, building them the first time. */
  get items(): readonly T[] {
    if (this.#items === null) {
      this.#items = this.#build!();
      this.#build = null;
    }
    return this.#items;
  }

  /**
   * Build from a newer equivalent section when nothing has read this one yet.
   *
   * Without this, a section kept for its stable identity would pin the measurement it came from.
   */
  adoptSource(newer: FileSection<T>) {
    if (this.#items === null && newer.#build !== null) {
      this.#build = newer.#build;
    }
  }
}

const NO_ITEMS: readonly never[] = [];

/** An ordered review-wide list whose files resolve independently. */
export class FileSectionedList<T> implements Iterable<T> {
  readonly #sections: readonly FileSection<T>[];
  readonly #sectionIndexByFileId = new Map<string, number>();

  private constructor(sections: readonly FileSection<T>[]) {
    this.#sections = sections;
    sections.forEach((section, index) => {
      if (!this.#sectionIndexByFileId.has(section.fileId)) {
        this.#sectionIndexByFileId.set(section.fileId, index);
      }
    });
  }

  /** Describe a list from its per-file sources without building any of them. */
  static fromSources<T>(sources: readonly FileSectionSource<T>[]) {
    return new FileSectionedList(sources.map((source) => new FileSection(source)));
  }

  /** Return the file ids in list order. */
  get fileIds(): readonly string[] {
    return this.#sections.map((section) => section.fileId);
  }

  /** Return one file's position in list order, or -1 when the list does not cover it. */
  fileIndex(fileId: string) {
    return this.#sectionIndexByFileId.get(fileId) ?? -1;
  }

  /** Return one file's identity, or undefined when the list does not cover it. */
  identityOf(fileId: string) {
    return this.#sections[this.fileIndex(fileId)]?.identity;
  }

  /** Return one file's items in order. */
  inFile(fileId: string): readonly T[] {
    return this.#sections[this.fileIndex(fileId)]?.items ?? NO_ITEMS;
  }

  /** Return the first item in the list, building files only until one has any. */
  first(): T | undefined {
    for (const section of this.#sections) {
      if (section.items.length > 0) return section.items[0];
    }
    return undefined;
  }

  /** Return the last item in the list, building files only until one has any. */
  last(): T | undefined {
    for (let index = this.#sections.length - 1; index >= 0; index -= 1) {
      const { items } = this.#sections[index]!;
      if (items.length > 0) return items.at(-1);
    }
    return undefined;
  }

  /** Return whether no file has any items. */
  isEmpty() {
    return this.first() === undefined;
  }

  /** Move from one item across file boundaries, stopping at either end of the list. */
  step(fileId: string, itemIndex: number, delta: number): T | undefined {
    let sectionIndex = this.fileIndex(fileId);
    let target = itemIndex + delta;

    while (target < 0) {
      sectionIndex -= 1;
      const section = this.#sections[sectionIndex];
      if (!section) return this.first();
      target += section.items.length;
    }

    for (let section = this.#sections[sectionIndex]; section; ) {
      if (target < section.items.length) return section.items[target];
      target -= section.items.length;
      sectionIndex += 1;
      section = this.#sections[sectionIndex];
    }

    return this.last();
  }

  /** Derive a list with the same files, transforming each file's items only when it is read. */
  mapFiles<U>(transform: (items: readonly T[], fileId: string) => readonly U[]) {
    return FileSectionedList.fromSources(
      this.#sections.map((section) => ({
        fileId: section.fileId,
        identity: section.identity,
        build: () => transform(section.items, section.fileId),
      })),
    );
  }

  /** Replace the items of the named files, sharing every other file's section with this list. */
  withFiles(replacements: ReadonlyMap<string, readonly T[]>) {
    return new FileSectionedList(
      this.#sections.map((section) => {
        const items = replacements.get(section.fileId);
        return items
          ? new FileSection({
              fileId: section.fileId,
              // An edited run must never pass for the measurement it was derived from.
              identity: `${section.identity}\u0000edited`,
              build: () => items,
            })
          : section;
      }),
    );
  }

  /**
   * Merge a newer list into this one, keeping every section whose identity is unchanged.
   *
   * Returns this same list when nothing changed and the newer one when nothing was kept, so
   * consumers can compare lists by reference. Items already built for unchanged files survive.
   */
  reconcile(next: FileSectionedList<T>): FileSectionedList<T> {
    let changed = this.#sections.length !== next.#sections.length;
    let kept = false;
    const merged = next.#sections.map((section, index) => {
      const previous = this.#sections[this.fileIndex(section.fileId)];
      if (previous?.identity !== section.identity) {
        changed = true;
        return section;
      }

      kept = true;
      previous.adoptSource(section);
      changed ||= this.#sections[index] !== previous;
      return previous;
    });

    if (!changed) return this;
    return kept ? new FileSectionedList(merged) : next;
  }

  /** Iterate every item, building all files. Reserve this for tests and whole-review exports. */
  *[Symbol.iterator](): Iterator<T> {
    for (const section of this.#sections) {
      yield* section.items;
    }
  }
}
