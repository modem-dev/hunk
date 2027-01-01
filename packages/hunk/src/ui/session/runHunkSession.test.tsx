import { describe, expect, mock, spyOn, test } from "bun:test";
import type { CliRenderer } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot } from "@opentui/react";
import { useEffect, useState } from "react";
import { runHunkSession, type HunkSessionRunnerDeps } from "./runHunkSession";

/** Build injected renderer/root dependencies without starting a terminal. */
function createTestDeps(events: string[]) {
  const renderer = {
    isDestroyed: false,
    keyInput: { on: mock(() => undefined), off: mock(() => undefined) },
    suspend: mock(() => undefined),
    resume: mock(() => undefined),
    destroy: mock(() => events.push("destroy")),
  } as unknown as CliRenderer;
  const root = {
    render: mock(() => events.push("render")),
    unmount: mock(() => events.push("unmount")),
  } as unknown as ReturnType<typeof createRoot>;
  const support = (name: string) => ({ dispose: () => events.push(name) });
  const deps: HunkSessionRunnerDeps = {
    createRenderer: (async () => renderer) as never,
    createReactRoot: (() => root) as never,
    installInterrupt: (() => support("interrupt")) as never,
    installSuspend: (() => support("suspend")) as never,
    installDisconnect: (() => support("disconnect")) as never,
    disposeWorker: () => events.push("worker"),
    onSignal: () => undefined,
    offSignal: () => undefined,
  };
  return { deps, renderer, root };
}

const stdin = { isTTY: true } as unknown as NodeJS.ReadStream & {
  on: never;
  off: never;
};
const stdout = {} as NodeJS.WriteStream;

describe("runHunkSession", () => {
  test("waits for host completion and tears down every process resource once", async () => {
    const events: string[] = [];
    const { deps } = createTestDeps(events);
    let finish: ((exitCode?: number) => void) | undefined;
    const running = runHunkSession(
      {
        stdin,
        stdout,
        useMouse: true,
        signals: ["SIGTERM"],
        beforeTeardown: async () => {
          events.push("cleanup-start");
          await Promise.resolve();
          events.push("cleanup-finish");
        },
        render: (context) => {
          finish = context.finish;
          return null;
        },
      },
      deps,
    );
    await Promise.resolve();
    expect(events).toEqual(["render"]);

    finish?.(7);
    finish?.(9);
    expect(await running).toBe(7);
    expect(events).toEqual([
      "render",
      "cleanup-start",
      "cleanup-finish",
      "interrupt",
      "suspend",
      "disconnect",
      "worker",
      "unmount",
      "destroy",
    ]);
  });

  test("requests graceful completion on a signal without tearing down early", async () => {
    const events: string[] = [];
    const { deps } = createTestDeps(events);
    let signalHandler: (() => void) | undefined;
    deps.onSignal = (_signal, listener) => {
      signalHandler = listener;
    };
    let finish: (() => void) | undefined;
    let quitSignal: AbortSignal | undefined;
    const running = runHunkSession(
      {
        stdin,
        stdout,
        useMouse: true,
        signals: ["SIGTERM"],
        signalExitCode: () => 143,
        render: (context) => {
          finish = context.finish;
          quitSignal = context.externalQuitSignal;
          return null;
        },
      },
      deps,
    );
    await Promise.resolve();

    signalHandler?.();
    expect(quitSignal?.aborted).toBe(true);
    expect(events).toEqual(["render"]);
    finish?.();
    expect(await running).toBe(143);
  });

  test("still tears down the terminal when awaited session cleanup fails", async () => {
    const events: string[] = [];
    const { deps } = createTestDeps(events);
    let finish: (() => void) | undefined;
    const running = runHunkSession(
      {
        stdin,
        stdout,
        useMouse: true,
        signals: [],
        beforeTeardown: async () => {
          events.push("cleanup");
          throw new Error("cleanup failed");
        },
        render: (context) => {
          finish = context.finish;
          return null;
        },
      },
      deps,
    );
    await Promise.resolve();
    finish?.();

    await expect(running).rejects.toThrow("cleanup failed");
    expect(events).toEqual([
      "render",
      "cleanup",
      "interrupt",
      "suspend",
      "disconnect",
      "worker",
      "unmount",
      "destroy",
    ]);
  });

  test("isolates disposer and unmount failures so renderer cleanup still completes", async () => {
    const events: string[] = [];
    const { deps, renderer, root } = createTestDeps(events);
    deps.installInterrupt = (() => ({
      dispose() {
        events.push("interrupt");
        throw new Error("interrupt failed");
      },
    })) as never;
    root.unmount = mock(() => {
      events.push("unmount");
      throw new Error("unmount failed");
    });
    renderer.destroy = mock(() => {
      events.push("destroy");
      throw new Error("destroy failed");
    });
    const rendererDestroyed = mock(() => events.push("renderer-callback"));
    let finish: (() => void) | undefined;
    const running = runHunkSession(
      {
        stdin,
        stdout,
        useMouse: true,
        signals: [],
        onRendererDestroy: rendererDestroyed,
        render(context) {
          finish = context.finish;
          return null;
        },
      },
      deps,
    );
    await Promise.resolve();
    finish?.();

    await expect(running).rejects.toThrow("interrupt failed");
    expect(events).toEqual([
      "render",
      "interrupt",
      "suspend",
      "disconnect",
      "worker",
      "unmount",
      "destroy",
      "renderer-callback",
    ]);
    expect(rendererDestroyed).toHaveBeenCalledTimes(1);
  });

  test("runs failure ownership cleanup before attempting terminal teardown", async () => {
    const events: string[] = [];
    const { deps, root } = createTestDeps(events);
    root.render = mock(() => {
      events.push("render");
      throw new Error("render failed");
    });

    await expect(
      runHunkSession(
        {
          stdin,
          stdout,
          useMouse: false,
          signals: [],
          onFailure: async () => {
            events.push("failure-start");
            await Promise.resolve();
            events.push("failure-finish");
          },
          render: () => null,
        },
        deps,
      ),
    ).rejects.toThrow("render failed");
    expect(events).toEqual([
      "render",
      "failure-start",
      "failure-finish",
      "interrupt",
      "suspend",
      "disconnect",
      "worker",
      "unmount",
      "destroy",
    ]);
  });

  test("destroys a renderer when root creation fails", async () => {
    const events: string[] = [];
    const { deps } = createTestDeps(events);
    deps.createReactRoot = (() => {
      throw new Error("root failed");
    }) as never;

    await expect(
      runHunkSession(
        {
          stdin,
          stdout,
          useMouse: false,
          signals: [],
          render: () => null,
        },
        deps,
      ),
    ).rejects.toThrow("root failed");
    expect(events).toEqual(["worker", "destroy"]);
  });

  test("disposes process-lifetime state when renderer creation fails", async () => {
    const events: string[] = [];
    const { deps } = createTestDeps(events);
    deps.createRenderer = (async () => {
      throw new Error("renderer failed");
    }) as never;

    await expect(
      runHunkSession(
        {
          stdin,
          stdout,
          useMouse: false,
          signals: [],
          render: () => null,
        },
        deps,
      ),
    ).rejects.toThrow("renderer failed");
    expect(events).toEqual(["worker"]);
  });
});

describe("runHunkSession render errors", () => {
  /** Draw one frame, then fail the next render the way a state change in a live review would. */
  function FailsAfterFirstFrameTest() {
    const [failed, setFailed] = useState(false);
    useEffect(() => setFailed(true), []);
    if (failed) throw new Error("update failed");
    return <text>first frame</text>;
  }

  /** Fail before the session draws anything. */
  function FailsOnFirstFrameTest(): never {
    throw new Error("first render failed");
  }

  for (const { name, surface, message } of [
    { name: "first", surface: <FailsOnFirstFrameTest />, message: "first render failed" },
    { name: "later", surface: <FailsAfterFirstFrameTest />, message: "update failed" },
  ]) {
    test(`ends the session and restores the terminal when the ${name} render throws`, async () => {
      const events: string[] = [];
      const { deps } = createTestDeps(events);
      // A real root is needed: OpenTUI wraps it in the boundary that used to swallow the error.
      const { renderer } = await createTestRenderer({ width: 40, height: 10 });
      deps.createRenderer = (async () => renderer) as never;
      deps.createReactRoot = createRoot;
      const reactError = spyOn(console, "error").mockImplementation(() => undefined);

      try {
        const running = runHunkSession(
          {
            stdin,
            stdout,
            useMouse: false,
            signals: [],
            onFailure: () => void events.push("failure"),
            render: () => surface,
          },
          deps,
        ).then(
          () => "finished",
          (error: unknown) => error,
        );
        // Bounded so a session that never settles fails here instead of timing out the test.
        const outcome = await Promise.race([running, Bun.sleep(2_000).then(() => "still running")]);

        expect(outcome).toBeInstanceOf(Error);
        expect((outcome as Error).message).toBe(message);
        expect(events).toEqual(["failure", "interrupt", "suspend", "disconnect", "worker"]);
        expect(renderer.isDestroyed).toBe(true);
      } finally {
        reactError.mockRestore();
        if (!renderer.isDestroyed) renderer.destroy();
      }
    });
  }
});

describe("runHunkSession terminal ownership reports", () => {
  /** Start a session with every quit source captured, and return handles to trigger each. */
  function startTestSession(options: Partial<Parameters<typeof runHunkSession>[0]> = {}) {
    const events: string[] = [];
    const { deps, renderer } = createTestDeps(events);
    const signalHandlers = new Map<string, () => void>();
    let interrupt: (() => void) | undefined;
    let disconnect: (() => void) | undefined;
    let finish: (() => void) | undefined;
    deps.onSignal = (signal, listener) => {
      signalHandlers.set(signal, listener);
    };
    deps.installInterrupt = ((_renderer: unknown, onInterrupt: () => void) => {
      interrupt = onInterrupt;
      return { dispose: () => undefined };
    }) as never;
    deps.installDisconnect = ((_stdin: unknown, onDisconnect: () => void) => {
      disconnect = onDisconnect;
      return { dispose: () => undefined };
    }) as never;
    const running = runHunkSession(
      {
        stdin,
        stdout,
        useMouse: true,
        signals: ["SIGHUP", "SIGTERM", "SIGINT"],
        render: (context) => {
          finish = () => context.finish();
          context.externalQuitSignal.addEventListener("abort", () => context.finish());
          return null;
        },
        ...options,
      },
      deps,
    );

    return {
      running,
      renderer,
      signal: (name: string) => signalHandlers.get(name)?.(),
      interrupt: () => interrupt?.(),
      disconnect: () => disconnect?.(),
      finish: () => finish?.(),
    };
  }

  test("names the signal, raw-mode interrupt, or disconnect that asked the session to end", async () => {
    const causes: unknown[] = [];
    const onExternalQuit = (cause: unknown) => causes.push(cause);

    const hangup = startTestSession({ onExternalQuit });
    await Promise.resolve();
    hangup.signal("SIGHUP");
    await hangup.running;

    const interrupted = startTestSession({ onExternalQuit });
    await Promise.resolve();
    interrupted.interrupt();
    await interrupted.running;

    const disconnected = startTestSession({ onExternalQuit });
    await Promise.resolve();
    disconnected.disconnect();
    await disconnected.running;

    expect(causes).toEqual([
      { kind: "signal", signal: "SIGHUP" },
      { kind: "interrupt" },
      { kind: "disconnect" },
    ]);
  });

  test("reports no external cause when the surface itself quits", async () => {
    const onExternalQuit = mock(() => undefined);
    const session = startTestSession({ onExternalQuit });
    await Promise.resolve();

    session.finish();
    await session.running;

    expect(onExternalQuit).not.toHaveBeenCalled();
  });

  test("still ends the session when the quit observer throws", async () => {
    const session = startTestSession({
      onExternalQuit: () => {
        throw new Error("observer failed");
      },
    });
    await Promise.resolve();

    expect(() => session.signal("SIGTERM")).toThrow("observer failed");
    await session.running;
  });

  test("reports each renderer resume as the terminal being regained", async () => {
    const onTerminalRegained = mock(() => undefined);
    const session = startTestSession({ onTerminalRegained });
    await Promise.resolve();
    const resume = session.renderer.resume;

    // Ctrl-Z job control and the editor launcher both end in `renderer.resume()`.
    session.renderer.suspend();
    session.renderer.resume();
    session.renderer.resume();

    expect(onTerminalRegained).toHaveBeenCalledTimes(2);
    expect(resume).not.toBe(undefined);
    session.finish();
    await session.running;
  });

  test("hands over the renderer's frame-ordered raw writer when the renderer has one", async () => {
    const written: string[] = [];
    let rawWriter: ((data: string) => void) | undefined;
    const events: string[] = [];
    const { deps, renderer } = createTestDeps(events);
    (renderer as unknown as { writeOut: (data: string) => void }).writeOut = function (
      this: unknown,
      data: string,
    ) {
      // The writer must stay bound to the renderer it came from.
      if (this === renderer) written.push(data);
    };
    let finish: (() => void) | undefined;
    const running = runHunkSession(
      {
        stdin,
        stdout,
        useMouse: true,
        signals: [],
        onRawTerminalWriter: (write) => {
          rawWriter = write;
        },
        render: (context) => {
          finish = () => context.finish();
          return null;
        },
      },
      deps,
    );
    await Promise.resolve();

    rawWriter?.("\x1b]7577;report\x1b\\");

    expect(written).toEqual(["\x1b]7577;report\x1b\\"]);
    finish?.();
    await running;
  });

  test("offers no raw writer when the renderer exposes none", async () => {
    const onRawTerminalWriter = mock(() => undefined);
    const session = startTestSession({ onRawTerminalWriter });
    await Promise.resolve();

    expect(onRawTerminalWriter).not.toHaveBeenCalled();
    session.finish();
    await session.running;
  });
});
