#!/usr/bin/env bun

import { formatCliError } from "./core/run/errors";
import { formatDiffLineMetadataHandshake } from "./core/process/diffLineMetadata";
import { explainNativeLibraryError } from "./core/process/nativeLibraryError";
import { pagePlainText } from "./core/process/pager";
import { takeProgramResumeToken } from "./core/process/programResume";
import { startBunChildrenFromProcessEnv } from "./core/process/spawnEnvironment";
import { writeStdout } from "./core/process/stdout";
import { prepareStartupPlan } from "./app/startup";
import { sanitizeTerminalLine, sanitizeTerminalText } from "./lib/terminalText";

/**
 * Build a yes/no prompt for commands that must confirm destructive work. A confirmation needs a
 * real terminal on both sides; piped runs pass `--yes` instead and get no prompt function.
 */
async function createTerminalConfirm() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return undefined;
  const readline = await import("node:readline/promises");
  return async (question: string) => {
    const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await prompt.question(question);
      return ["y", "yes"].includes(answer.trim().toLowerCase());
    } finally {
      prompt.close();
    }
  };
}

/**
 * Build the `hunk feedback` prompt, which reads its answer from the terminal rather than stdin.
 *
 * A piped message (`... | hunk feedback --file -`) leaves stdin to the pipe, so the answer comes
 * from the controlling terminal behind stdout or stderr instead: the device `hunk pager` already
 * uses. Piped stdin is never read as the answer. Returns undefined when no terminal can be opened,
 * which the command treats as "cannot confirm".
 */
async function createFeedbackConfirm() {
  const readline = await import("node:readline/promises");
  if (process.stdin.isTTY) {
    return async (question: string) => {
      const prompt = readline.createInterface({ input: process.stdin, output: process.stderr });
      try {
        return ["y", "yes"].includes((await prompt.question(question)).trim().toLowerCase());
      } finally {
        prompt.close();
      }
    };
  }

  const { openControllingTerminal } = await import("./core/process/terminal");
  const probe = openControllingTerminal();
  if (!probe) {
    return undefined;
  }
  // Only proves a terminal exists; each prompt opens and closes its own handle.
  probe.close();

  return async (question: string) => {
    const terminal = openControllingTerminal();
    if (!terminal) return false;
    const prompt = readline.createInterface({
      input: terminal.stdin,
      output: process.stderr,
      terminal: false,
    });
    try {
      process.stderr.write(question);
      const answer = await new Promise<string>((resolve) => {
        prompt.once("line", resolve);
        prompt.once("close", () => resolve(""));
      });
      return ["y", "yes"].includes(answer.trim().toLowerCase());
    } finally {
      prompt.close();
      terminal.close();
    }
  };
}

/**
 * How long a review's loader has the thread to itself before UI modules start to load.
 *
 * Evaluating them blocks the event loop for longer than Git needs to start, so going first would
 * hold back the subprocesses this overlap is meant to hide behind.
 */
const INTERACTIVE_PRELOAD_DELAY_MS = 35;

/**
 * Load the interactive app while its changeset loads.
 *
 * Runs only once startup has settled on an interactive review. Failures are left for the real
 * imports below, which report them.
 */
function preloadInteractiveReview() {
  import("./highlightWorkerClient")
    .then(({ startHighlightWorker }) => startHighlightWorker())
    .catch(() => {});
  // Unreferenced, so a load that fails at once is not held open for modules nobody will use.
  setTimeout(() => {
    import("./ui/runInteractiveApp").catch(() => {});
  }, INTERACTIVE_PRELOAD_DELAY_MS).unref();
}

async function main() {
  // Taken before anything can start a process, so no child of any command inherits the token.
  const programResumeToken = takeProgramResumeToken();
  // Bun's own spawn calls ignore `process.env` edits (oven-sh/bun#40846); make them follow.
  if (programResumeToken) startBunChildrenFromProcessEnv();
  const startupPlan = await prepareStartupPlan(undefined, {
    onInteractiveReviewLoading: preloadInteractiveReview,
  });

  if (startupPlan.kind === "help") {
    writeStdout(startupPlan.text);
    process.exit(0);
  }

  if (startupPlan.kind === "extension-cli-exit") {
    process.exitCode = startupPlan.exitCode;
    return;
  }

  if (startupPlan.kind === "daemon-serve") {
    const { serveSessionBrokerDaemon } = await import("./session/broker/brokerServer");
    const server = await serveSessionBrokerDaemon();
    await server.stopped;
    return;
  }

  if (startupPlan.kind === "daemon-control") {
    const { runDaemonControlCommand } = await import("./session/agent/daemonCommands");
    process.exit(
      await runDaemonControlCommand(startupPlan.input, {
        stdout: (text) => writeStdout(text),
        stderr: (text) => process.stderr.write(text),
        confirm: await createTerminalConfirm(),
      }),
    );
  }

  if (startupPlan.kind === "session-command") {
    // The session wire schemas are built when these modules load, so every other command leaves
    // them unloaded.
    const [{ runSessionCommand }, { DaemonBuildMismatchError }, { stringifyJson }] =
      await Promise.all([
        import("./session/agent/commands"),
        import("./session/agent/errors"),
        import("./session/agent/cliClient"),
      ]);
    try {
      writeStdout(await runSessionCommand(startupPlan.input));
    } catch (error) {
      // Agents parse `--json` output; a build mismatch is a decision point for them, so it is
      // returned in-band as a structured error rather than only as text on stderr.
      if (startupPlan.input.output === "json" && error instanceof DaemonBuildMismatchError) {
        writeStdout(stringifyJson({ error }));
        process.exit(1);
      }
      throw error;
    }
    process.exit(0);
  }

  if (startupPlan.kind === "extension-manage") {
    const { runExtensionManageCommand } = await import("./extensions/manage/cli");
    process.exit(
      await runExtensionManageCommand(startupPlan.input, {
        stdout: (text) => writeStdout(text),
        stderr: (text) => process.stderr.write(text),
        confirm: await createTerminalConfirm(),
      }),
    );
  }

  if (startupPlan.kind === "self-update") {
    const { runSelfUpdateCommand } = await import("./core/install/selfUpdate");
    process.exit(
      await runSelfUpdateCommand(startupPlan.input, {
        stdout: (text) => writeStdout(text),
        stderr: (text) => process.stderr.write(text),
      }),
    );
  }

  if (startupPlan.kind === "feedback") {
    const [{ runFeedbackCommand }, { resolveFeedbackEnabled }] = await Promise.all([
      import("./core/feedback/runFeedbackCommand"),
      import("./core/run/config"),
    ]);
    process.exit(
      await runFeedbackCommand(startupPlan.input, {
        stdout: (text) => writeStdout(text),
        stderr: (text) => process.stderr.write(text),
        feedbackEnabled: resolveFeedbackEnabled(),
        confirm: await createFeedbackConfirm(),
        // The form needs a real terminal on both sides; piped runs must pass a message instead.
        openForm:
          process.stdin.isTTY && process.stdout.isTTY
            ? async (initial) =>
                (await import("./ui/feedback/runFeedbackForm")).runFeedbackForm(initial)
            : undefined,
      }),
    );
  }

  if (startupPlan.kind === "markup-guide") {
    const { runMarkupGuideCommand } = await import("./ui/lib/stml/cli");
    process.exit(runMarkupGuideCommand({ stdout: (text) => writeStdout(text) }));
  }

  if (startupPlan.kind === "markup-render") {
    const { runMarkupRenderCommand } = await import("./ui/lib/stml/cli");
    process.exit(
      await runMarkupRenderCommand(startupPlan.input, {
        stdout: (text) => writeStdout(text),
        stderr: (text) => process.stderr.write(text),
        stdoutIsTTY: Boolean(process.stdout.isTTY),
        readStdinText: () => new Response(Bun.stdin.stream()).text(),
      }),
    );
  }

  if (startupPlan.kind === "documents") {
    const { runDocumentBrowser } = await import("./ui/documents/runDocumentBrowser");
    await runDocumentBrowser(startupPlan.bootstrap);
    return;
  }

  if (startupPlan.kind === "status-static") {
    const { runStaticStatus } = await import("./ui/status/runStaticStatus");
    await runStaticStatus(startupPlan.bootstrap);
    return;
  }

  if (startupPlan.kind === "status-interactive") {
    const { runInteractiveStatus } = await import("./ui/status/runInteractiveStatus");
    await runInteractiveStatus(startupPlan.bootstrap);
    return;
  }

  if (startupPlan.kind === "history-static") {
    const { runStaticHistory } = await import("./ui/history/runStaticHistory");
    await runStaticHistory(startupPlan.bootstrap);
    return;
  }

  if (startupPlan.kind === "history-interactive") {
    const { runInteractiveHistory } = await import("./ui/history/runInteractiveHistory");
    await runInteractiveHistory(startupPlan.bootstrap);
    return;
  }

  if (startupPlan.kind === "plain-text-pager") {
    await pagePlainText(startupPlan.text);
    process.exit(0);
  }

  if (startupPlan.kind === "passthrough") {
    // The handshake goes first even when no row can be tagged, so a probing host learns support.
    const handshake = startupPlan.diffLineMetadata ? formatDiffLineMetadataHandshake() : "";
    writeStdout(
      handshake +
        sanitizeTerminalText(startupPlan.text, { preserveAnsiStyle: startupPlan.preserveColor }),
    );
    process.exit(0);
  }

  if (startupPlan.kind === "static-diff-pager") {
    const { renderStaticDiffPager } = await import("./ui/staticDiffPager");
    writeStdout(
      await renderStaticDiffPager(startupPlan.text, startupPlan.options, {
        customThemes: startupPlan.customThemes,
        stderr: process.stderr,
        diffLineMetadata: startupPlan.diffLineMetadata === true,
      }),
    );
    process.exit(0);
  }

  if (startupPlan.kind === "static-diff") {
    const [{ renderStaticDiff }, { retireExtensionLoadResult }] = await Promise.all([
      import("./ui/staticDiffPager"),
      import("./extensions/events"),
    ]);
    try {
      for (const notice of startupPlan.bootstrap.startupNotices ?? []) {
        process.stderr.write(`hunk: warning: ${sanitizeTerminalLine(notice.message)}\n`);
      }
      writeStdout(
        await renderStaticDiff(
          startupPlan.bootstrap.changeset,
          startupPlan.bootstrap.input.options,
          {
            customThemes: startupPlan.bootstrap.customThemes,
            color: false,
            preserveFullLines: true,
          },
        ),
      );
    } finally {
      await retireExtensionLoadResult(startupPlan.bootstrap.extensions);
    }
    process.exit(0);
  }

  if (startupPlan.kind === "web") {
    // No OpenTUI and no highlight worker: a headless review renders nothing in this process.
    const { runHeadlessReview } = await import("./app/session/headlessReviewRunner");
    process.exit(
      await runHeadlessReview(startupPlan.bootstrap as Parameters<typeof runHeadlessReview>[0]),
    );
  }

  if (startupPlan.kind !== "app") {
    throw new Error("Unreachable startup plan.");
  }

  // Grammar compilation starts in the worker now so it overlaps the OpenTUI load below.
  const { warmHighlightWorkerForLaunch } = await import("./ui/diff/worker/highlightWorkerWarmup");
  warmHighlightWorkerForLaunch(
    startupPlan.bootstrap.changeset.files,
    startupPlan.initialization.theme,
  );

  // OpenTUI stays behind the interactive plan so headless commands never materialize its embedded
  // native library. The shared interactive runner owns the highlighting worker and terminal until
  // the mounted surface acknowledges graceful shutdown.
  const { runInteractiveApp } = await import("./ui/runInteractiveApp");
  await runInteractiveApp({ ...startupPlan, programResumeToken });
}

await main().catch((error) => {
  process.stderr.write(formatCliError(explainNativeLibraryError(error)));
  process.exitCode = 1;
});
