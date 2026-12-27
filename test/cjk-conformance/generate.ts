// Regenerates manifest.json from corpus.ts; `checks.test.ts` fails when the two disagree.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCorpusManifest, createCorpusTestRepo } from "./corpus";

const dir = mkdtempSync(join(tmpdir(), "hunk-cjk-manifest-"));
try {
  const manifest = buildCorpusManifest(createCorpusTestRepo(dir));
  writeFileSync(join(import.meta.dir, "manifest.json"), `${JSON.stringify(manifest)}\n`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
