import { describe, expect, test } from "bun:test";
import {
  createTestDiffFile,
  createTestSourceFetcher,
} from "../../../../../test/helpers/diff-helpers";
import { nodeReviewDigest } from "../../core/reviewDigest";
import { buildReviewPublication } from "./publication";
import { ReviewResourceStore } from "./resourceStore";

describe("ReviewResourceStore onProduced", () => {
  // Intent: what a session concludes from served text must come from text a reader could accept.
  test.each([true, false])(
    "reports source only once it matches what was published (matches: %s)",
    async (matches) => {
      const published = "one\ntwo\n";
      const publication = buildReviewPublication({
        files: [
          {
            ...createTestDiffFile({ before: "one\n", after: published }),
            sourceFetcher: createTestSourceFetcher(() => (matches ? published : "one\nTWO\n")),
          },
        ],
        generation: "generation:test:0",
      });
      const bytes = new TextEncoder().encode(published);
      const source = publication.resources.find((resource) => resource.kind === "source")!;
      Object.assign(source, { byteLength: bytes.byteLength, digest: nodeReviewDigest(bytes) });

      const produced: string[] = [];
      const store = new ReviewResourceStore({
        publication,
        digest: nodeReviewDigest,
        onProduced: (descriptor) => produced.push(descriptor.id),
      });
      const load = await store.materialize(source.id);
      expect(load.ok ? "ok" : load.code).toBe(matches ? "ok" : "resource-integrity");
      expect(produced).toEqual(matches ? [source.id] : []);
    },
  );
});
