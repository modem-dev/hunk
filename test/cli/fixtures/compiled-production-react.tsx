/**
 * Mounts an OpenTUI React root the way `runHunkSession` does and reports what it painted.
 *
 * Compiled with the release bundle's defines, this exercises production React: `rerender` commits
 * several prop changes and reports the performance entries React left behind, and `throw` raises
 * a render error that only OpenTUI's root error boundary can paint.
 */
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot } from "@opentui/react";
import { useEffect, useState } from "react";
import { installJsxDevRuntimeFallback } from "../../../packages/hunk/src/lib/reactJsxDevRuntime";

const RERENDER_COUNT = 5;
const mode = process.argv[2];

/** Receive a fresh object on every commit, as review rows do after a reload. */
function CompiledFixtureRow({ label }: { label: { text: string } }) {
  return <text>{label.text}</text>;
}

/** Re-render with changed props until the final commit, optionally failing on it. */
function CompiledFixtureApp() {
  const [commit, setCommit] = useState(0);
  useEffect(() => {
    if (commit < RERENDER_COUNT) setCommit(commit + 1);
  }, [commit]);
  if (mode === "throw" && commit === RERENDER_COUNT) {
    throw new Error("compiled fixture render failure");
  }
  return <CompiledFixtureRow label={{ text: `commit ${commit}` }} />;
}

const expected = mode === "throw" ? "compiled fixture render failure" : `commit ${RERENDER_COUNT}`;
const setup = await createTestRenderer({ width: 80, height: 24 });
installJsxDevRuntimeFallback();
createRoot(setup.renderer).render(<CompiledFixtureApp />);

let frame = "";
const deadline = Date.now() + 10_000;
while (!frame.includes(expected) && Date.now() < deadline) {
  await Bun.sleep(10);
  await setup.renderOnce();
  frame = setup.captureCharFrame();
}

process.stdout.write(
  JSON.stringify({
    painted: frame.includes(expected),
    performanceMeasures: performance.getEntriesByType("measure").length,
  }),
);
process.exit(0);
