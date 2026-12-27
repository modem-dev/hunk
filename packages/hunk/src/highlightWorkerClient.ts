/** Resolve the worker URL once so capability checks and construction inspect the same path. */
function highlightWorkerUrl() {
  return new URL("./highlightWorkerEntry.js", import.meta.url);
}

/** Return whether this runtime can resolve Hunk's syntax worker entrypoint. */
export function supportsHighlightWorkerOffload({
  execPath = process.execPath,
  platform = process.platform,
}: {
  execPath?: string;
  platform?: NodeJS.Platform;
} = {}) {
  // Bun 1.3 cannot resolve embedded Worker entrypoints from Windows single-file executables.
  // Source-mode Windows runs through bun.exe; compiled Hunk runs through its own executable.
  const executableName = execPath.replaceAll("\\", "/").split("/").at(-1)?.toLowerCase();
  const runsThroughBun = executableName === "bun" || executableName === "bun.exe";
  return platform !== "win32" || runsThroughBun;
}

let startedWorker: Worker | undefined;

/**
 * Start the syntax worker before its client loads, so both load at the same time.
 *
 * Best-effort: when the worker cannot start, or fails before the client takes it, the client
 * constructs its own and reports that failure to the request that needed it.
 */
export function startHighlightWorker() {
  if (startedWorker || !supportsHighlightWorkerOffload()) return;
  try {
    const worker = constructHighlightWorker();
    startedWorker = worker;
    (worker as Worker & { unref?: () => void }).unref?.();
    worker.onerror = () => {
      if (startedWorker === worker) startedWorker = undefined;
    };
  } catch {
    startedWorker = undefined;
  }
}

/** Construct the worker from the entrypoint Bun compiled into this executable. */
function constructHighlightWorker() {
  return new Worker(highlightWorkerUrl());
}

/**
 * Hands over the syntax worker startup began, or constructs one.
 *
 * Keep this root-level shim beside `highlightWorkerEntry.ts`: Bun resolves the additional compiled
 * worker entrypoint from here, while the worker queue and protocol stay under `ui/diff/worker`.
 */
export function createHighlightWorker() {
  if (startedWorker) {
    const worker = startedWorker;
    startedWorker = undefined;
    return worker;
  }
  if (!supportsHighlightWorkerOffload()) {
    throw new Error("Syntax worker offload is unavailable in Bun's compiled Windows runtime.");
  }
  return constructHighlightWorker();
}
