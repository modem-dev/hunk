import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { ReviewProducer } from "../app/review/producer";
import { loadAppBootstrap } from "../core/changeset/loaders";
import type { ReviewStore } from "../core/review/store";
import { TestAppHost as AppHost } from "../../../../test/helpers/app-host";

const testDirectories: string[] = [];

afterEach(() => {
  for (const directory of testDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the terminal renders the document its producer published, before and after a reload", async () => {
  const directory = mkdtempSync(join(tmpdir(), "hunk-review-document-"));
  testDirectories.push(directory);
  const left = join(directory, "before.ts");
  const right = join(directory, "after.ts");
  writeFileSync(left, "export const value = 1;\n");
  writeFileSync(right, "export const value = 2;\n");

  const bootstrap = await loadAppBootstrap({
    kind: "diff",
    left,
    right,
    options: { mode: "split", extensions: false },
  });
  const producer = new ReviewProducer({
    files: bootstrap.changeset.files,
    sourceLabel: bootstrap.changeset.sourceLabel,
  });
  const attached: ReviewStore[] = [];
  const attachStore = producer.attachStore.bind(producer);
  spyOn(producer, "attachStore").mockImplementation((store, ...rest) => {
    attached.push(store);
    return attachStore(store, ...rest);
  });
  const mountedDocument = () => attached.at(-1)?.getSnapshot().document;

  const setup = await testRender(<AppHost bootstrap={bootstrap} reviewProducer={producer} />, {
    width: 120,
    height: 24,
  });
  try {
    await act(async () => setup.renderOnce());
    const launched = producer.getPublication();
    expect(mountedDocument()).toBe(launched.document);

    writeFileSync(right, "export const value = 3;\n");
    await act(async () => {
      await setup.mockInput.typeText("r");
      for (let attempt = 0; attempt < 100 && producer.getPublication() === launched; attempt += 1) {
        await Bun.sleep(20);
        await setup.renderOnce();
      }
    });
    await act(async () => setup.renderOnce());

    expect(producer.getPublication()).not.toBe(launched);
    expect(mountedDocument()).toBe(producer.getPublication().document);
  } finally {
    await act(async () => setup.renderer.destroy());
  }
});
