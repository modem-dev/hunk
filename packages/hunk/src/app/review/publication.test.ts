import { describe, expect, test } from "bun:test";
import { createTestDiffFile } from "../../../../../test/helpers/diff-helpers";
import { buildReviewPublication, reviewPublicationDocumentFor } from "./publication";

describe("sharing a published review document", () => {
  const files = [createTestDiffFile({ id: "one", path: "one.ts" })];
  const publication = buildReviewPublication({
    files,
    generation: "producer.0",
    sourceLabel: "repo",
  });

  test("returns the document for the exact files and label it was projected from", () => {
    expect(reviewPublicationDocumentFor(publication, files, "repo")).toBe(publication.document);
  });

  test("returns nothing for any other files or label", () => {
    // Even an equal copy, because comparing contents would cost what sharing saves.
    expect(reviewPublicationDocumentFor(publication, [...files], "repo")).toBeUndefined();
    expect(reviewPublicationDocumentFor(publication, files, "other")).toBeUndefined();
  });
});
