import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { Component, type ReactNode } from "react";
import {
  installJobControlInterruptSupport,
  installJobControlSuspendSupport,
  type JobControlInterruptSupport,
  type JobControlSuspendSupport,
} from "../../core/process/jobControl";
import {
  installTerminalDisconnectSupport,
  type TerminalDisconnectSupport,
  type TerminalInputEvents,
} from "../../core/process/terminal";
import { installJsxDevRuntimeFallback } from "../../lib/reactJsxDevRuntime";
import { disposeHighlightWorker } from "../diff/worker";
import { setHalfwidthSoundMarksShareCell } from "../lib/text";
import { rendererRawWriter } from "../theme/terminalColorWatcher";

type Renderer = Awaited<ReturnType<typeof createCliRenderer>>;
type Root = ReturnType<typeof createRoot>;
type SignalListener = () => void;

/**
 * What asked a session to end from outside its mounted surface.
 *
 * A surface's own quit command never appears here. The distinction matters to anything that
 * outlives the process, such as a terminal's resume record: a hangup means the terminal is going
 * away, while Ctrl-C is the user ending the session.
 */
export type ExternalQuitCause =
  | { kind: "signal"; signal: NodeJS.Signals }
  | { kind: "interrupt" }
  | { kind: "disconnect" };

export interface HunkSessionRenderContext {
  externalQuitSignal: AbortSignal;
  finish(exitCode?: number): void;
}

/**
 * Describes the stdin surface the renderer and disconnect watcher rely on, so both `process.stdin`
 * and the controlling-terminal input are checked structurally instead of cast.
 *
 * OpenTUI 0.5.x reads `isTTY`, `setRawMode`, `on`/`removeListener("data")`, `pause`/`resume`,
 * `read`, and `readableLength`; the disconnect watcher adds its `TerminalInputEvents`. OpenTUI
 * declares the whole socket-backed `NodeJS.ReadStream`, so this type cannot catch it reading a new
 * member: re-audit `CliRenderer`'s stdin use when bumping `@opentui/core`.
 */
export type RendererInput = NodeJS.ReadableStream &
  TerminalInputEvents & {
    readonly isTTY: boolean;
    readonly readableLength: number;
    setRawMode(mode: boolean): unknown;
  };

export interface HunkSessionRunnerOptions {
  stdin: RendererInput;
  stdout: NodeJS.WriteStream;
  useMouse: boolean;
  signals: readonly NodeJS.Signals[];
  /** Preserve the entry surface's exit status when an OS signal asks it to quit. */
  signalExitCode?: (signal: NodeJS.Signals) => number | undefined;
  /** Preserve the entry surface's exit status when raw-mode Ctrl-C asks it to quit. */
  interruptExitCode?: number;
  onRendererDestroy?: () => void;
  /** Observe each signal, raw-mode Ctrl-C, or terminal disconnect that asks the session to end. */
  onExternalQuit?: (cause: ExternalQuitCause) => void;
  /**
   * Receive the renderer's frame-ordered raw writer once the renderer exists.
   *
   * An out-of-band terminal report made while the renderer draws has to go through it; a direct
   * stdout write could land inside a frame. Absent when this OpenTUI build exposes no such writer.
   */
  onRawTerminalWriter?: (write: (data: string) => void) => void;
  /**
   * Observe the renderer resuming after a suspend: Hunk has the terminal back, from a Ctrl-Z stop
   * or from a child such as `$EDITOR` that it handed the terminal to.
   */
  onTerminalRegained?: () => void;
  /** Settle ownership that must transfer only when session setup or rendering fails. */
  onFailure?: (error: unknown) => void | Promise<void>;
  /** Settle process-level resources that must close while the terminal surface is still mounted. */
  beforeTeardown?: () => void | Promise<void>;
  render(context: HunkSessionRenderContext): ReactNode;
}

export interface HunkSessionRunnerDeps {
  createRenderer?: typeof createCliRenderer;
  createReactRoot?: typeof createRoot;
  installInterrupt?: typeof installJobControlInterruptSupport;
  installSuspend?: typeof installJobControlSuspendSupport;
  installDisconnect?: typeof installTerminalDisconnectSupport;
  disposeWorker?: typeof disposeHighlightWorker;
  onSignal?: (signal: NodeJS.Signals, listener: SignalListener) => unknown;
  offSignal?: (signal: NodeJS.Signals, listener: SignalListener) => unknown;
}

/**
 * Reports a render error to the session runner and draws nothing in its place.
 *
 * OpenTUI's own root boundary would keep the renderer open with the session host unmounted, and
 * only the host can answer a quit key, a signal, or a closed terminal.
 */
class SessionErrorBoundary extends Component<
  { children: ReactNode; onError: (error: unknown) => void },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown) {
    this.props.onError(error);
  }

  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * Call `listener` after every renderer resume.
 *
 * OpenTUI emits no resume event, and both paths that give the terminal away (Ctrl-Z job control
 * and the editor launcher) end in `renderer.resume()`, so the instance method is wrapped once
 * here instead of threading a callback through each of them.
 */
function observeRendererResume(renderer: Pick<Renderer, "resume">, listener: () => void) {
  const resume = renderer.resume.bind(renderer);
  renderer.resume = () => {
    resume();
    listener();
  };
}

/**
 * Run one interactive Hunk session through one renderer and one React root.
 *
 * Surface hosts acknowledge graceful completion with `finish`; signals only request that
 * completion, so extension retirement and started writes settle before terminal teardown.
 * A render error that no surface contains ends the session and rejects with that error.
 */
export async function runHunkSession(
  options: HunkSessionRunnerOptions,
  deps: HunkSessionRunnerDeps = {},
): Promise<number | undefined> {
  const createRenderer = deps.createRenderer ?? createCliRenderer;
  const createReactRoot = deps.createReactRoot ?? createRoot;
  const installInterrupt = deps.installInterrupt ?? installJobControlInterruptSupport;
  const installSuspend = deps.installSuspend ?? installJobControlSuspendSupport;
  const installDisconnect = deps.installDisconnect ?? installTerminalDisconnectSupport;
  const disposeWorker = deps.disposeWorker ?? disposeHighlightWorker;
  const onSignal = deps.onSignal ?? process.once.bind(process);
  const offSignal = deps.offSignal ?? process.off.bind(process);

  const quitController = new AbortController();
  let renderer: Renderer | undefined;
  let root: Root | undefined;
  let interrupt: JobControlInterruptSupport = { dispose: () => undefined };
  let suspend: JobControlSuspendSupport = { dispose: () => undefined };
  let disconnect: TerminalDisconnectSupport = { dispose: () => undefined };
  let settled = false;
  let requestedExitCode: number | undefined;
  let finishOutcome!: (exitCode?: number) => void;
  let failOutcome!: (error: unknown) => void;
  const outcome = new Promise<number | undefined>((resolve, reject) => {
    finishOutcome = (exitCode) => {
      if (settled) return;
      settled = true;
      resolve(exitCode ?? requestedExitCode);
    };
    failOutcome = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
  });
  const requestQuit = (exitCode?: number) => {
    if (requestedExitCode === undefined) requestedExitCode = exitCode;
    if (!quitController.signal.aborted) quitController.abort();
  };
  const requestExternalQuit = (cause: ExternalQuitCause, exitCode?: number) => {
    try {
      options.onExternalQuit?.(cause);
    } finally {
      requestQuit(exitCode);
    }
  };
  const signalHandlers = new Map<NodeJS.Signals, SignalListener>(
    options.signals.map((signal) => [
      signal,
      () => requestExternalQuit({ kind: "signal", signal }, options.signalExitCode?.(signal)),
    ]),
  );
  let rendererDestroyNotified = false;
  const notifyRendererDestroy = () => {
    if (rendererDestroyNotified) return;
    rendererDestroyNotified = true;
    options.onRendererDestroy?.();
  };
  let result: number | undefined;
  let failure: unknown;
  let failed = false;
  const recordFailure = (error: unknown) => {
    if (failed) return;
    failed = true;
    failure = error;
  };
  const attempt = (action: () => void) => {
    try {
      action();
    } catch (error) {
      recordFailure(error);
    }
  };

  try {
    renderer = await createRenderer({
      // OpenTUI declares the socket-backed `NodeJS.ReadStream` but only touches `RendererInput`.
      stdin: options.stdin as NodeJS.ReadStream,
      stdout: options.stdout,
      useMouse: options.useMouse,
      screenMode: "alternate-screen",
      exitOnCtrlC: false,
      // OpenTUI's destroy-only handlers can strand sessions with active broker handles.
      exitSignals: [],
      openConsoleOnError: true,
      onDestroy: notifyRendererDestroy,
    });
    // OpenTUI counts code points in tmux, Terminal.app, and similar terminals, graphemes elsewhere.
    setHalfwidthSoundMarksShareCell(renderer.widthMethod === "unicode");
    // OpenTUI's root error boundary paints an uncaught render error through `jsxDEV`.
    installJsxDevRuntimeFallback();
    root = createReactRoot(renderer);
    const rawWriter = rendererRawWriter(renderer);
    if (rawWriter) options.onRawTerminalWriter?.(rawWriter);
    if (options.onTerminalRegained) observeRendererResume(renderer, options.onTerminalRegained);
    interrupt = installInterrupt(renderer, () =>
      requestExternalQuit({ kind: "interrupt" }, options.interruptExitCode),
    );
    suspend = installSuspend(renderer);
    disconnect = installDisconnect(options.stdin, () =>
      requestExternalQuit({ kind: "disconnect" }),
    );
    for (const [signal, handler] of signalHandlers) onSignal(signal, handler);
    root.render(
      <SessionErrorBoundary onError={failOutcome}>
        {options.render({
          externalQuitSignal: quitController.signal,
          finish: finishOutcome,
        })}
      </SessionErrorBoundary>,
    );
    result = await outcome;
  } catch (error) {
    recordFailure(error);
    try {
      await options.onFailure?.(error);
    } catch (cleanupError) {
      recordFailure(cleanupError);
    }
  } finally {
    try {
      await options.beforeTeardown?.();
    } catch (error) {
      recordFailure(error);
    }
    for (const [signal, handler] of signalHandlers) {
      attempt(() => offSignal(signal, handler));
    }
    attempt(() => interrupt.dispose());
    attempt(() => suspend.dispose());
    attempt(() => disconnect.dispose());
    attempt(disposeWorker);
    const mountedRoot = root;
    const activeRenderer = renderer;
    if (mountedRoot) attempt(() => mountedRoot.unmount());
    if (activeRenderer) attempt(() => activeRenderer.destroy());
    attempt(notifyRendererDestroy);
  }

  if (failed) throw failure;
  return result;
}
