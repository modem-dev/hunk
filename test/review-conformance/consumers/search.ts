/**
 * The surfaces that search a review's content, as conformance consumers.
 *
 * The terminal's bundled search drives its own session over the extension file view, and the
 * browser page's find bar drives its own over the projected document. A surface that counted an
 * unchanged line twice, folded case differently, or visited a block in another order disagrees.
 */
import { projectReviewDocument } from "../../../packages/hunk/src/core/review/document";
import {
  createSearchSession,
  type SearchPosition,
} from "../../../packages/hunk/src/extensions/default/ui/search/session";
import { FindSession } from "../../../packages/hunk/src/web/find/findSession";
import { createTestSearchFile } from "../../helpers/search-fixtures";
import type { ConformanceSearchMatch, ReviewSearchConsumer } from "../searchFixtures";

/** Where the terminal's search starts: nowhere, so at the first match. */
const START: SearchPosition = { fileId: null, hunkIndex: null, currentLine: null };

export const terminalSearchConsumer: ReviewSearchConsumer = {
  name: "terminal content search",
  phase: "find in diff",
  project(fixture) {
    const files = fixture
      .build()
      .map((file) => createTestSearchFile(file.id, file.path, file.patch));
    const session = createSearchSession({ mode: "literal" });
    const visited: ConformanceSearchMatch[] = [];
    let outcome = session.search(fixture.query, files, START, fixture.layout);
    while (outcome.kind === "moved" && !outcome.wrapped) {
      const { fileId, hunkIndex, line } = outcome.target;
      visited.push({
        file: files.findIndex((file) => file.id === fileId),
        side: line.side,
        line: line.lineNumber!,
        start: line.matchRange[0],
      });
      const position = {
        fileId,
        hunkIndex,
        currentLine: { side: line.side, line: line.lineNumber! },
      };
      outcome = session.repeat("forward", files, position, fixture.layout);
    }
    return visited;
  },
};

export const browserFindConsumer: ReviewSearchConsumer = {
  name: "browser find bar",
  phase: "find in diff",
  project(fixture) {
    const { files } = projectReviewDocument(fixture.build());
    const session = new FindSession();
    session.setFiles(
      files.map((file) => ({ key: file.key, file })),
      fixture.layout,
    );
    session.setQuery(fixture.query, { fileKey: files[0]!.key });
    session.scan(Number.POSITIVE_INFINITY);
    const visited: ConformanceSearchMatch[] = [];
    for (let match = session.settle(); match; match = session.settle()) {
      // The place starts over at one when the search wraps.
      if (session.status().index !== visited.length + 1) break;
      const { line } = match.target;
      visited.push({
        file: files.findIndex((file) => file.key === match!.fileKey),
        side: line.side,
        line: line.lineNumber!,
        start: line.matchRange[0],
      });
      session.step("forward", undefined);
    }
    return visited;
  },
};
