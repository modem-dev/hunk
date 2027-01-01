import type { SessionBootstrapResult } from "./sessionBootstrap";
import { createExtensionApplyNotices, createUnknownVcsNotice } from "../extensions/apply";
import type { loadStartupExtensions } from "../extensions/startup";
import { resolveConfiguredCliInput } from "../core/run/config";
import { HunkUserError } from "../core/run/errors";
import type { loadAppBootstrap } from "../core/changeset/loaders";
import { negotiateDiffLineMetadataVersion } from "../core/process/diffLineMetadata";
import { looksLikePatchInput } from "../core/process/pager";
import { sanitizeTerminalText } from "../lib/terminalText";
import {
  detectTerminalColors,
  themeModeForTerminalColors,
  type DetectTerminalThemeOptions,
} from "../core/theme/detection";
import { setDetectedTerminalColors, themeFollowsTerminal } from "../core/theme/terminalColors";
import {
  openControllingTerminal,
  resolveRuntimeCliInput,
  usesPipedPatchInput,
  type ControllingTerminal,
} from "../core/process/terminal";
import type { AppBootstrap } from "./types";
import type {
  CliInput,
  DaemonControlCommandInput,
  ExtensionCliInvocationInput,
  ExtensionManageCommandInput,
  HistoryCommandInput,
  MarkupRenderCommandInput,
  ParsedCliInput,
  SelfUpdateCommandInput,
  FeedbackCommandInput,
  SessionCommandInput,
} from "../core/run/commandInputs";
import { canReloadInput } from "../core/run/inputReload";
import { assertReliableWatchRuntime } from "../core/watch/runtime";
import { parseCli } from "./cli";
import { resolveSessionSelectorBoundary } from "./sessionSelector";
import type { VcsCatalog } from "../core/vcs/types";
import type { ExtensionReviewDescriptor } from "../extension-api/types";
import type { InteractiveSessionInitialization } from "../core/session/initialization";

/**
 * Load the bundled VCS catalog, memoized per call to `prepareStartupPlan`.
 *
 * The catalog reaches the VCS adapters, which reach changeset construction and from there the
 * diff engine and its syntax grammars. `--version`, `--help`, `daemon serve`, and the markup
 * and extension-management commands all answer without it, so it is resolved on demand rather
 * than at module load; every command paid for it otherwise.
 */
function createBundledVcsCatalogLoader() {
  let cached: VcsCatalog | undefined;
  return async () => {
    cached ??= (await import("./vcsCatalog")).getBundledVcsCatalog();
    return cached;
  };
}

export type StartupPlan =
  | { kind: "documents"; bootstrap: import("../core/documents/bootstrap").DocumentBrowserBootstrap }
  | {
      kind: "help";
      text: string;
    }
  | {
      kind: "daemon-serve";
    }
  | {
      kind: "daemon-control";
      input: DaemonControlCommandInput;
    }
  | {
      kind: "session-command";
      input: SessionCommandInput;
    }
  | {
      kind: "status-static" | "status-interactive";
      bootstrap: import("./statusBootstrap").StatusBootstrap;
    }
  | {
      kind: "history-static" | "history-interactive";
      bootstrap: import("./historyBootstrap").HistoryBootstrap;
      input: HistoryCommandInput;
    }
  | {
      kind: "plain-text-pager";
      text: string;
    }
  | {
      kind: "passthrough";
      text: string;
      preserveColor: boolean;
      /** Write the OSC 1717 handshake first; the host negotiated diff line metadata. */
      diffLineMetadata?: boolean;
    }
  | {
      kind: "static-diff-pager";
      text: string;
      options: CliInput["options"];
      customThemes?: AppBootstrap["customThemes"];
      /** Tag rendered rows with OSC 1717 records; the host negotiated diff line metadata. */
      diffLineMetadata?: boolean;
    }
  | {
      kind: "static-diff";
      bootstrap: AppBootstrap;
    }
  | {
      kind: "markup-render";
      input: MarkupRenderCommandInput;
    }
  | {
      kind: "markup-guide";
    }
  | {
      kind: "extension-manage";
      input: ExtensionManageCommandInput;
    }
  | {
      kind: "self-update";
      input: SelfUpdateCommandInput;
    }
  | {
      kind: "feedback";
      input: FeedbackCommandInput;
    }
  | {
      kind: "extension-cli-exit";
      exitCode: number;
    }
  | {
      /** A review with no terminal UI, served to a browser (`--web`). */
      kind: "web";
      bootstrap: AppBootstrap;
      cliInput: CliInput;
    }
  | {
      kind: "app";
      bootstrap: AppBootstrap;
      cliInput: CliInput;
      controllingTerminal: ControllingTerminal | null;
      initialization: InteractiveSessionInitialization;
      /** Present when `hunk resume` reopened a saved session instead of a typed review command. */
      resumed?: ResumedSessionLaunch;
    };

/** What `hunk resume <session-id>` loaded for the review it reopens. */
export interface ResumedSessionLaunch {
  sessionId: string;
  /** Who last saved the session; while that process lives, it still owns the session id. */
  owner: import("./session/resumeState").ResumeOwner;
  review?: import("./review/reviewResumeState").ReviewResumeState;
}

function isCapturedPagerHost(env: NodeJS.ProcessEnv) {
  return (
    env.TERM === "dumb" &&
    (env.LV === "-c" ||
      Boolean(env.GIT_PAGER) ||
      Object.keys(env).some((key) => key.startsWith("LAZYGIT")))
  );
}

export interface StartupDeps {
  parseCliImpl?: (argv: string[]) => Promise<ParsedCliInput>;
  readStdinText?: () => Promise<string>;
  looksLikePatchInputImpl?: (text: string) => boolean;
  resolveRuntimeCliInputImpl?: typeof resolveRuntimeCliInput;
  resolveConfiguredCliInputImpl?: typeof resolveConfiguredCliInput;
  loadAppBootstrapImpl?: typeof loadAppBootstrap;
  loadStartupExtensionsImpl?: typeof loadStartupExtensions;
  readResumeStateImpl?: typeof import("./session/resumeState").readResumeState;
  usesPipedPatchInputImpl?: typeof usesPipedPatchInput;
  openControllingTerminalImpl?: typeof openControllingTerminal;
  detectTerminalColorsImpl?: typeof detectTerminalColors;
  stdinIsTTY?: boolean;
  stdoutIsTTY?: boolean;
  stdout?: NodeJS.WriteStream;
  stderr?: NodeJS.WriteStream;
  extensionCliStdin?: AsyncIterable<string | Uint8Array>;
  extensionCliSignals?: import("../extensions/cliCommandRuntime").ExtensionCliSignalSource;
  resolveExtensionCliBootstrapImpl?: typeof import("./extensionCliBootstrap").resolveExtensionCliBootstrap;
  runExtensionCliCommandImpl?: typeof import("../extensions/cliCommandRuntime").runExtensionCliCommand;
  env?: NodeJS.ProcessEnv;
  bunVersion?: string;
  /** Override process cwd for an embedded review bootstrap. */
  cwd?: string;
  /** Reuse the owning renderer's detected terminal mode. */
  terminalThemeMode?: "dark" | "light";
  /** Cancel provider-backed startup for an abandoned embedded surface. */
  signal?: AbortSignal;
  /** Called when a review for this terminal starts loading, so its UI can load at the same time. */
  onInteractiveReviewLoading?: () => void;
  /** Borrow the owning history session's already-loaded extension authority. */
  borrowedExtensionLoad?: import("../extensions/types").ExtensionLoadResult;
}

/** Carry the invocation's authoritative extension paths into a delegated review input. */
function applyDelegatedExtensionFlags(
  input: ParsedCliInput,
  invocation: ExtensionCliInvocationInput,
): ParsedCliInput {
  if (input.kind === "history") {
    return {
      ...input,
      extensionsEnabled: invocation.extensionsEnabled,
      extensionPaths: [...invocation.extensionPaths],
      extensionSelectionOverrides: [...(invocation.extensionSelectionOverrides ?? [])],
    };
  }
  if (!("options" in input)) return input;
  return {
    ...input,
    options: {
      ...input.options,
      extensions: invocation.extensionsEnabled,
      extensionPaths:
        invocation.extensionPaths.length > 0 ? [...invocation.extensionPaths] : undefined,
      extensionSelectionOverrides: [...(invocation.extensionSelectionOverrides ?? [])],
    },
  } as ParsedCliInput;
}

/** Choose the history surface from terminal ownership unless static output was forced. */
export function shouldUseInteractiveHistory({
  forceStatic,
  stdinIsTTY,
  stdoutIsTTY,
}: {
  forceStatic: boolean;
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
}) {
  return !forceStatic && stdinIsTTY && stdoutIsTTY;
}

/** Normalize startup work so help, pager, and app-bootstrap paths can be tested directly. */
export async function prepareStartupPlan(
  argv: string[] = process.argv,
  deps: StartupDeps = {},
): Promise<StartupPlan> {
  const parseCliImpl = deps.parseCliImpl ?? parseCli;
  const readStdinText = deps.readStdinText ?? (() => new Response(Bun.stdin.stream()).text());
  const looksLikePatchInputImpl = deps.looksLikePatchInputImpl ?? looksLikePatchInput;
  const resolveRuntimeCliInputImpl = deps.resolveRuntimeCliInputImpl ?? resolveRuntimeCliInput;
  const resolveConfiguredCliInputImpl =
    deps.resolveConfiguredCliInputImpl ?? resolveConfiguredCliInput;
  const usesPipedPatchInputImpl = deps.usesPipedPatchInputImpl ?? usesPipedPatchInput;
  const openControllingTerminalImpl = deps.openControllingTerminalImpl ?? openControllingTerminal;
  const detectTerminalColorsImpl = deps.detectTerminalColorsImpl ?? detectTerminalColors;
  const stdinIsTTY = deps.stdinIsTTY ?? Boolean(process.stdin.isTTY);
  const stdoutIsTTY = deps.stdoutIsTTY ?? Boolean(process.stdout.isTTY);
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const env = deps.env ?? process.env;
  const bunVersion = deps.bunVersion ?? Bun.version;
  const loadBaseVcsCatalog = createBundledVcsCatalogLoader();
  let startupCwd = deps.cwd ?? process.cwd();
  deps.signal?.throwIfAborted();

  let parsedCliInput = await parseCliImpl(argv);
  let resumed: ResumedSessionLaunch | undefined;

  // A terminal restarting Hunk runs `hunk resume <session-id>`. The rest of startup sees the
  // review input that session saved, launched from the directory it was first launched in, so
  // config discovery, VCS detection, and relative paths resolve as they did then.
  if (parsedCliInput.kind === "resume") {
    const { sessionId } = parsedCliInput;
    const { isResumeSessionId, readResumeState } = await import("./session/resumeState");
    if (!isResumeSessionId(sessionId)) {
      throw new HunkUserError("`hunk resume` expects the session id of a saved review.", [
        "A terminal runs this command to bring a review back after it restarts.",
      ]);
    }

    const saved = (deps.readResumeStateImpl ?? readResumeState)(sessionId, env);
    if (!saved) {
      throw new HunkUserError(`No saved review matches session ${sessionId}.`, [
        "Its state is removed when the review is quit, and after 30 days without use.",
        "Start a new review with `hunk diff` or `hunk show`.",
      ]);
    }

    if (!deps.cwd) {
      try {
        process.chdir(saved.cwd);
      } catch {
        throw new HunkUserError(
          `The directory of saved review ${sessionId} is no longer available.`,
          [sanitizeTerminalText(saved.cwd)],
        );
      }
    }
    startupCwd = saved.cwd;
    parsedCliInput = saved.input;
    resumed = {
      sessionId,
      owner: { pid: saved.pid, savedAt: saved.savedAt },
      ...(saved.review ? { review: saved.review } : {}),
    };
  }
  let controllingTerminal: ControllingTerminal | null = null;
  let preloadedExtensions: import("../extensions/types").ExtensionLoadResult | undefined =
    deps.borrowedExtensionLoad;
  const ownsPreloadedExtensions = !deps.borrowedExtensionLoad;
  let delegatedDiscoveryCatalog: VcsCatalog | undefined;
  let delegatedReview: ExtensionReviewDescriptor | undefined;

  /** Retire startup-owned extension state before returning a non-app plan. */
  const retirePreloadedExtensions = async () => {
    if (!preloadedExtensions || !ownsPreloadedExtensions) return;
    await (await import("../extensions/events")).retireExtensionLoadResult(preloadedExtensions);
    preloadedExtensions = undefined;
  };
  const finishHeadlessPlan = async <Plan extends StartupPlan>(plan: Plan): Promise<Plan> => {
    await retirePreloadedExtensions();
    return plan;
  };
  async function whileStartupOwnsExtensions<Value>(
    operation: () => Value | Promise<Value>,
  ): Promise<Value> {
    try {
      return await operation();
    } catch (error) {
      await retirePreloadedExtensions();
      throw error;
    }
  }

  /**
   * Resolves the light/dark mode a surface starts with. Embedded surfaces inherit their owner's
   * mode, because that owner holds the terminal; otherwise a theme that follows the terminal
   * probes `input`, and a null `input` means this launch has no terminal to query.
   */
  const resolveInitialThemeMode = async (
    theme: string | undefined,
    customThemes: Parameters<typeof themeFollowsTerminal>[1],
    input: DetectTerminalThemeOptions["input"] | null,
  ) => {
    if (deps.terminalThemeMode) return deps.terminalThemeMode;
    if (!input || !themeFollowsTerminal(theme, customThemes)) return undefined;

    const terminalColors = await detectTerminalColorsImpl({ input, output: stdout });
    setDetectedTerminalColors(terminalColors ?? undefined);
    return themeModeForTerminalColors(terminalColors);
  };

  if (parsedCliInput.kind === "extension-cli") {
    const invocation = parsedCliInput;
    const baseVcsCatalog = await loadBaseVcsCatalog();
    const resolveExtensionCliBootstrapImpl =
      deps.resolveExtensionCliBootstrapImpl ??
      (await import("./extensionCliBootstrap")).resolveExtensionCliBootstrap;
    const runExtensionCliCommandImpl =
      deps.runExtensionCliCommandImpl ??
      (await import("../extensions/cliCommandRuntime")).runExtensionCliCommand;
    const resolved = await resolveExtensionCliBootstrapImpl({
      input: invocation,
      cwd: startupCwd,
      env,
      baseVcsCatalog,
    });
    preloadedExtensions = resolved.extensions;

    try {
      const registered = resolved.commands.commands.get(invocation.commandName);
      if (!registered) {
        const bundledDefinition = (
          await import("../extensions/default/core")
        ).findBundledCoreExtensionByCommand(invocation.commandName);
        if (bundledDefinition) {
          const decision = (
            await import("../core/run/extensionSelection")
          ).resolveExtensionSelection({
            id: bundledDefinition.selectionId,
            kind: "bundled",
            userDisabled: resolved.configured.extensions.userDisabled,
            repoDisabled: resolved.configured.extensions.repoDisabled,
            cliOverrides: invocation.extensionSelectionOverrides,
          });
          if (!decision.enabled) {
            throw new HunkUserError(`Extension "${bundledDefinition.selectionId}" is disabled.`, [
              `Enable it for this run by adding \`--enable-extension ${bundledDefinition.selectionId}\` before \`${invocation.commandName}\`.`,
              `Enable it permanently by removing ${bundledDefinition.selectionId} from [extensions].disabled.`,
            ]);
          }
        }

        const suggestions: string[] = [];
        // The registry is already loaded, so name what the loaded extensions do offer rather
        // than reporting only the token that failed.
        const available = (await import("../extensions/cliCommands")).describeExtensionCliCommands(
          resolved.commands,
        );
        if (available.length > 0) {
          suggestions.push("Extension commands available here:", ...available);
        }
        if (resolved.extensions.pendingTrustRepoRoot) {
          suggestions.push(
            `Open a normal review in ${resolved.extensions.pendingTrustRepoRoot} to decide whether to trust its extensions, then retry.`,
          );
        }
        if (resolved.extensions.issues.length > 0) {
          suggestions.push(
            "One or more extensions failed to load; rerun with HUNK_DEBUG=1 or open a review to inspect startup notices.",
          );
        }
        if (suggestions.length > 0) {
          throw new HunkUserError(`Unknown command: ${invocation.commandName}`, suggestions);
        }
        throw new Error(`Unknown command: ${invocation.commandName}`);
      }

      const warningMessages = [
        ...(resolved.configured.startupNotices ?? []).map((notice) => notice.message),
        ...resolved.collisionIssues.map(
          (issue) =>
            sanitizeTerminalText(issue.message).split("\n")[0] ?? "Extension CLI command collision",
        ),
      ];
      for (const message of warningMessages) {
        await new Promise<void>((resolveWrite, rejectWrite) => {
          stderr.write(`hunk: warning: ${message}\n`, (error) => {
            if (error) rejectWrite(error);
            else resolveWrite();
          });
        });
      }
      (await import("../extensions/events")).bindExtensionEventBus(resolved.extensions);
      const execution = await runExtensionCliCommandImpl({
        extensionId: registered.extensionId,
        commandName: invocation.commandName,
        args: invocation.args,
        handler: registered.handler,
        cwd: startupCwd,
        stdin: deps.extensionCliStdin,
        stdout,
        stderr,
        signals: deps.extensionCliSignals,
      });
      if (execution.result.kind === "exit") {
        const exitCode = execution.result.code ?? 0;
        await retirePreloadedExtensions();
        return { kind: "extension-cli-exit", exitCode };
      }

      if (execution.stdinReadStarted) {
        throw new HunkUserError(
          "The extension read stdin before delegating to a built-in Hunk command.",
          [
            "Delegating handlers must leave ctx.stdin untouched; return an exit result after reading it.",
          ],
        );
      }
      const delegated = await parseCliImpl([
        argv[0] ?? "hunk-runtime",
        argv[1] ?? "hunk",
        ...execution.result.argv,
      ]);
      if (delegated.kind === "extension-cli") {
        throw new HunkUserError(
          "Extension CLI commands may delegate only to built-in Hunk commands.",
        );
      }
      // A saved session is reopened only by the terminal that holds its record, never by an
      // extension naming an id.
      if (delegated.kind === "resume") {
        throw new HunkUserError("Extension CLI commands cannot delegate to `hunk resume`.");
      }
      if (execution.result.review && delegated.kind !== "patch") {
        throw new HunkUserError(
          "Extension review metadata may be attached only to a delegated patch command.",
        );
      }
      delegatedReview = execution.result.review;
      parsedCliInput = applyDelegatedExtensionFlags(delegated, invocation);
      delegatedDiscoveryCatalog = resolved.discoveryCatalog;
    } catch (error) {
      await retirePreloadedExtensions();
      throw error;
    }
  }

  if (parsedCliInput.kind === "extension-cli" || parsedCliInput.kind === "resume") {
    throw new Error("Unreachable extension CLI delegation state.");
  }

  if (parsedCliInput.kind === "open" && parsedCliInput.options.web) {
    const openInput = parsedCliInput;
    parsedCliInput = await whileStartupOwnsExtensions(async () => {
      const { resolveOpenWebInput } = await import("./openWebInput");
      return await resolveOpenWebInput(openInput, startupCwd);
    });
  }

  if (parsedCliInput.kind === "open") {
    const documentInput = parsedCliInput;
    return await whileStartupOwnsExtensions(async () => {
      if (!stdinIsTTY || !stdoutIsTTY)
        throw new HunkUserError("The `hunk open` browser requires a terminal.");
      const { prepareDocumentBrowser } = await import("./documents/bootstrap");
      return await finishHeadlessPlan({
        kind: "documents",
        bootstrap: await prepareDocumentBrowser(documentInput, startupCwd, env),
      });
    });
  }

  if (parsedCliInput.kind === "help") {
    return await finishHeadlessPlan({
      kind: "help",
      text: parsedCliInput.text,
    });
  }

  if (parsedCliInput.kind === "daemon-serve") {
    return await finishHeadlessPlan({
      kind: "daemon-serve",
    });
  }

  if (parsedCliInput.kind === "daemon-status" || parsedCliInput.kind === "daemon-restart") {
    return await finishHeadlessPlan({ kind: "daemon-control", input: parsedCliInput });
  }

  if (parsedCliInput.kind === "session") {
    const sessionInput =
      "selector" in parsedCliInput
        ? {
            ...parsedCliInput,
            selector: resolveSessionSelectorBoundary(
              parsedCliInput.selector,
              await loadBaseVcsCatalog(),
            ),
          }
        : parsedCliInput;
    return await finishHeadlessPlan({
      kind: "session-command",
      input: sessionInput,
    });
  }

  if (parsedCliInput.kind === "markup-render") {
    return await finishHeadlessPlan({
      kind: "markup-render",
      input: parsedCliInput,
    });
  }

  if (parsedCliInput.kind === "markup-guide") {
    return await finishHeadlessPlan({
      kind: "markup-guide",
    });
  }

  if (parsedCliInput.kind === "extension-manage") {
    return await finishHeadlessPlan({
      kind: "extension-manage",
      input: parsedCliInput,
    });
  }

  if (parsedCliInput.kind === "update") {
    return await finishHeadlessPlan({
      kind: "self-update",
      input: parsedCliInput,
    });
  }

  if (parsedCliInput.kind === "feedback") {
    return await finishHeadlessPlan({
      kind: "feedback",
      input: parsedCliInput,
    });
  }

  if (parsedCliInput.kind === "status") {
    const { loadStatusBootstrap } = await import("./statusBootstrap");
    const bootstrap = await loadStatusBootstrap({
      input: parsedCliInput,
      cwd: startupCwd,
      env,
      baseVcsCatalog: await loadBaseVcsCatalog(),
      previousLoad: preloadedExtensions,
      signal: deps.signal,
    });
    preloadedExtensions = undefined;
    const interactive = shouldUseInteractiveHistory({
      forceStatic: parsedCliInput.static || parsedCliInput.json,
      stdinIsTTY,
      stdoutIsTTY,
    });
    try {
      bootstrap.initialization.theme.initialThemeMode = await resolveInitialThemeMode(
        bootstrap.launchOptions.theme,
        bootstrap.initialization.theme.customThemes,
        interactive ? process.stdin : null,
      );
      deps.signal?.throwIfAborted();
      return { kind: interactive ? "status-interactive" : "status-static", bootstrap };
    } catch (error) {
      await bootstrap.close();
      await bootstrap.extensionSession.shutdown();
      throw error;
    }
  }

  if (parsedCliInput.kind === "history") {
    const baseVcsCatalog = await loadBaseVcsCatalog();
    const { loadHistoryBootstrap } = await import("./historyBootstrap");
    const bootstrap = await loadHistoryBootstrap({
      input: parsedCliInput,
      cwd: startupCwd,
      env,
      baseVcsCatalog,
      previousLoad: preloadedExtensions,
    });
    // The runner owns source/extension retirement; unlike ordinary headless plans, history must
    // retain its provider cursor until every page has been consumed.
    preloadedExtensions = undefined;
    const useInteractiveHistory = shouldUseInteractiveHistory({
      forceStatic: parsedCliInput.static,
      stdinIsTTY,
      stdoutIsTTY,
    });
    try {
      bootstrap.initialization.theme.initialThemeMode = await resolveInitialThemeMode(
        bootstrap.initialization.theme.initialTheme,
        bootstrap.initialization.theme.customThemes,
        useInteractiveHistory ? process.stdin : null,
      );
    } catch (error) {
      await bootstrap.close();
      await bootstrap.extensionSession.shutdown();
      throw error;
    }
    return {
      kind: useInteractiveHistory ? "history-interactive" : "history-static",
      bootstrap,
      input: parsedCliInput,
    };
  }

  if (parsedCliInput.kind === "pager") {
    const stdinText = await whileStartupOwnsExtensions(readStdinText);
    const pagerOptions = parsedCliInput.options;
    const capturedPagerHost = isCapturedPagerHost(env);
    // A host that negotiates diff line metadata renders Hunk's output in its own panel, so it
    // always gets static output, and the handshake even for input with nothing to tag: LazyGit
    // probes support by running the pager on empty stdin with its stdout captured.
    const diffLineMetadata = negotiateDiffLineMetadataVersion(env) !== null;
    const staticPagerPlan = async () => {
      const staticPatchInput: CliInput = {
        kind: "patch",
        file: "-",
        text: stdinText,
        options: {
          ...pagerOptions,
          pager: true,
        },
      };
      const configuredStatic = resolveConfiguredCliInputImpl(
        resolveRuntimeCliInputImpl(staticPatchInput),
        {
          vcsCatalog: await loadBaseVcsCatalog(),
        },
      );
      const staticPlan = {
        kind: "static-diff-pager" as const,
        text: stdinText,
        options: configuredStatic.input.options,
        ...(diffLineMetadata ? { diffLineMetadata } : {}),
      };

      // Extensions never load on the static pager path, so config themes are the whole set here.
      return configuredStatic.customThemes.length > 0
        ? { ...staticPlan, customThemes: configuredStatic.customThemes }
        : staticPlan;
    };

    // Captured hosts render Hunk's stdout in their own panel, so passed-through text keeps
    // the color Git already put in it.
    const passthroughPlan = {
      kind: "passthrough" as const,
      text: stdinText,
      preserveColor: capturedPagerHost || diffLineMetadata,
      ...(diffLineMetadata ? { diffLineMetadata } : {}),
    };

    if (!looksLikePatchInputImpl(stdinText)) {
      // Dumb-terminal and captured pager hosts cannot safely own an interactive text pager.
      if (env.TERM === "dumb" || diffLineMetadata) {
        return await finishHeadlessPlan(passthroughPlan);
      }

      return await finishHeadlessPlan({
        kind: "plain-text-pager",
        text: stdinText,
      });
    }

    if (diffLineMetadata) {
      return await finishHeadlessPlan(await staticPagerPlan());
    }

    if (!stdoutIsTTY) {
      return await finishHeadlessPlan(passthroughPlan);
    }

    if (env.TERM === "dumb" && !capturedPagerHost) {
      return await finishHeadlessPlan(passthroughPlan);
    }

    // Captured pager hosts like LazyGit can provide a PTY while advertising TERM=dumb.
    // In that mode, emit static colored diff output instead of launching the TUI.
    if (capturedPagerHost) {
      return await finishHeadlessPlan(await staticPagerPlan());
    }

    controllingTerminal = openControllingTerminalImpl();
    if (!controllingTerminal) {
      return await finishHeadlessPlan(await staticPagerPlan());
    }

    parsedCliInput = {
      kind: "patch",
      file: "-",
      text: stdinText,
      options: {
        ...parsedCliInput.options,
        pager: true,
      },
    };
  }

  const runtimeCliInput = await whileStartupOwnsExtensions(() =>
    resolveRuntimeCliInputImpl(parsedCliInput),
  );
  // Past this point the plan always builds a changeset, so the catalog and the loading pipeline
  // are needed for certain; resolve them together rather than at each use.
  const baseVcsCatalog = await loadBaseVcsCatalog();
  let configured = await whileStartupOwnsExtensions(() =>
    resolveConfiguredCliInputImpl(runtimeCliInput, {
      cwd: startupCwd,
      env,
      vcsCatalog: delegatedDiscoveryCatalog ?? baseVcsCatalog,
    }),
  );
  // Reassigned once below if an extension VCS backend claims this checkout.
  let cliInput = configured.input;
  // A web review owns no terminal: it needs no TTY, opens no controlling terminal, and never
  // probes terminal colors.
  const headlessWeb = cliInput.options.web === true;
  // `--web` implies `--watch` for a reopenable input inside config resolution, so an explicit
  // `--no-watch` or config `watch = false` still wins; only an explicit `--watch` on an input that
  // cannot be reopened is an error, below.

  if (cliInput.options.watch) {
    await whileStartupOwnsExtensions(() => {
      if (!stdoutIsTTY && !headlessWeb) {
        throw new HunkUserError("`--watch` requires an interactive output terminal.", [
          "Remove `--watch` when redirecting or piping Hunk's output.",
        ]);
      }
      assertReliableWatchRuntime(bunVersion);
      if (!canReloadInput(cliInput)) {
        throw new HunkUserError(
          "`--watch` requires a file- or Git-backed input that Hunk can reopen.",
          [
            "Use a patch file path instead of stdin, and avoid `--agent-context -` for watched sessions.",
          ],
        );
      }
    });
  }

  // Any app session launched with piped stdin still needs a real terminal input stream for
  // keyboard, mouse, and terminal query responses. Auto-theme happened to open this path during
  // probing; make it unconditional so concrete themes behave the same way.
  if (!headlessWeb && !controllingTerminal && !stdinIsTTY && stdoutIsTTY) {
    controllingTerminal = openControllingTerminalImpl();
  }

  const themeInput =
    !headlessWeb && stdoutIsTTY
      ? (controllingTerminal?.stdin ?? (stdinIsTTY ? process.stdin : null))
      : null;
  const initialThemeMode = await whileStartupOwnsExtensions(() =>
    resolveInitialThemeMode(cliInput.options.theme, configured.customThemes, themeInput),
  );

  // Extensions load before the changeset so later stages can hand their VCS adapters and
  // changeset transforms to the loading pipeline. External adapters may settle a root the
  // bundled catalog could not; the shared resolver then appends newly discovered repo
  // candidates without executing the provisional factory prefix twice.
  const [{ resolveConfiguredExtensions }, { loadConfiguredSessionBootstrap }, startupExtensions] =
    await whileStartupOwnsExtensions(() =>
      Promise.all([
        import("./extensionBootstrap"),
        import("./sessionBootstrap"),
        import("../extensions/startup"),
      ]),
    );
  const loadAppBootstrapImpl =
    deps.loadAppBootstrapImpl ??
    (await whileStartupOwnsExtensions(() => import("../core/changeset/loaders"))).loadAppBootstrap;
  const loadStartupExtensionsImpl =
    deps.loadStartupExtensionsImpl ?? startupExtensions.loadStartupExtensions;

  const resolvedExtensions = await resolveConfiguredExtensions(
    {
      runtimeInput: runtimeCliInput,
      configured,
      cwd: startupCwd,
      env,
      baseVcsCatalog,
      discoveryCatalog: delegatedDiscoveryCatalog,
      previousLoad: deps.borrowedExtensionLoad ? undefined : preloadedExtensions,
      borrowedLoad: deps.borrowedExtensionLoad,
      assertActive: () => deps.signal?.throwIfAborted(),
    },
    { resolveConfiguredCliInputImpl, loadStartupExtensionsImpl },
  );
  configured = resolvedExtensions.configured;
  cliInput = configured.input;
  const extensionResult = resolvedExtensions.extensions;
  preloadedExtensions = extensionResult;
  if (deps.signal?.aborted) {
    await retirePreloadedExtensions();
    deps.signal.throwIfAborted();
  }

  if (stdoutIsTTY && !headlessWeb) deps.onInteractiveReviewLoading?.();

  let preparedSession: SessionBootstrapResult;
  try {
    preparedSession = await loadConfiguredSessionBootstrap({
      configured,
      cwd: startupCwd,
      extensions: extensionResult,
      initialThemeMode,
      loadAppBootstrapImpl,
      baseVcsCatalog,
      signal: deps.signal,
    });
  } catch (error) {
    controllingTerminal?.close();
    await retirePreloadedExtensions();
    throw error;
  }
  const {
    applied,
    bootstrap,
    input: resolvedInput,
    sessionThemes,
    sessionVcs,
    initialization,
  } = preparedSession;
  cliInput = resolvedInput;
  if (delegatedReview) {
    bootstrap.review = delegatedReview;
    bootstrap.reviewSource = "caller";
  }

  // Built after adapter resolution so the notice names the backend the session really loads with.
  const unknownVcsNotices =
    sessionVcs.unknownVcsId !== undefined
      ? [createUnknownVcsNotice(sessionVcs.unknownVcsId, String(cliInput.options.vcs))]
      : [];

  // Bundled extensions load with the VCS adapters, well before this point, so a
  // failure there is reported here rather than lost. It should be unreachable —
  // these factories are Hunk's own — but the isolation contract is the contract.
  const { loadBundledExtensions } = await import("../extensions/default/vcs");
  const bundledNotices = startupExtensions.createExtensionLoadNotices(
    loadBundledExtensions().issues,
  );

  bootstrap.startupNotices = startupExtensions.mergeStartupNotices(
    // Keep the resolved array identity when extensions contributed no theme notices.
    sessionThemes.notices.length > 0 ||
      applied.issues.length > 0 ||
      bundledNotices.length > 0 ||
      unknownVcsNotices.length > 0
      ? [
          ...(configured.startupNotices ?? []),
          ...sessionThemes.notices,
          ...createExtensionApplyNotices(applied.issues),
          ...bundledNotices,
          ...unknownVcsNotices,
        ]
      : configured.startupNotices,
    extensionResult,
  );
  if (headlessWeb) {
    // The headless runner now owns the registry and performs its one eventual shutdown.
    preloadedExtensions = undefined;
    return { kind: "web", bootstrap, cliInput };
  }

  controllingTerminal ??=
    stdoutIsTTY && usesPipedPatchInputImpl(cliInput) ? openControllingTerminalImpl() : null;

  // The selected runner now owns the registry and performs its one eventual shutdown.
  preloadedExtensions = undefined;
  if (!stdoutIsTTY) {
    return {
      kind: "static-diff",
      bootstrap,
    };
  }

  return {
    kind: "app",
    bootstrap,
    cliInput,
    controllingTerminal,
    initialization,
    ...(resumed ? { resumed } : {}),
  };
}
