import { expect, mock, test } from "bun:test";
import { createTestVcsAppBootstrap } from "../../../../test/helpers/app-bootstrap";
import { persistedViewPreferencesFromOptions } from "../core/run/config";
import { createEmptyExtensionLoadResult, type ExtensionLoadResult } from "../extensions/types";
import type { createProgramResumeSession } from "../app/session/programResumeSession";
import { isTerminalEndedQuit, runInteractiveApp } from "./runInteractiveApp";

const viewPreferences = persistedViewPreferencesFromOptions({});

/** Register one shutdown observer on a test bootstrap's explicit extension authority. */
function onShutdown(
  bootstrap: ReturnType<typeof createTestVcsAppBootstrap>,
  handler: () => void | Promise<void>,
) {
  bootstrap.extensions ??= createEmptyExtensionLoadResult(bootstrap.reloadContext.cwd);
  (bootstrap.extensions as ExtensionLoadResult).registry.eventHandlers.shutdown.push({
    extensionId: "test",
    handler,
  });
}

test("retires extensions and closes the controlling terminal when review runtime creation fails", async () => {
  const bootstrap = createTestVcsAppBootstrap({
    changesetId: "runtime-failure",
    files: [],
  });
  const close = mock(() => undefined);
  const shutdown = mock(async () => undefined);
  onShutdown(bootstrap, shutdown);
  const runSession = mock(async () => undefined);
  const failure = new Error("registration failed");

  await expect(
    runInteractiveApp(
      {
        bootstrap: bootstrap as never,
        initialization: { theme: { customThemes: [] }, viewPreferences },
        controllingTerminal: {
          stdin: { isTTY: true } as never,
          close,
        },
      },
      {
        createReviewRuntime: mock(() => {
          throw failure;
        }) as never,
        runSession: runSession as never,
      },
    ),
  ).rejects.toBe(failure);

  expect(runSession).not.toHaveBeenCalled();
  expect(shutdown).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
});

test("stops the broker and retires extensions before exceptional renderer teardown", async () => {
  const bootstrap = createTestVcsAppBootstrap({
    changesetId: "renderer-failure",
    files: [],
  });
  const events: string[] = [];
  const failure = new Error("render failed");
  const stop = mock(() => events.push("stop"));
  const shutdown = mock(async () => {
    events.push("retire-start");
    await Promise.resolve();
    events.push("retire-finish");
  });
  onShutdown(bootstrap, shutdown);
  const runSession = mock(
    async (options: Parameters<typeof import("./session/runHunkSession").runHunkSession>[0]) => {
      await options.onFailure?.(failure);
      events.push("destroy");
      throw failure;
    },
  );

  await expect(
    runInteractiveApp(
      {
        bootstrap: bootstrap as never,
        controllingTerminal: null,
        initialization: { theme: { customThemes: [] }, viewPreferences },
      },
      {
        createReviewRuntime: (() => ({
          hostClient: undefined,
          reviewProducer: undefined,
          stop,
        })) as never,
        runSession: runSession as never,
      },
    ),
  ).rejects.toBe(failure);

  expect(events).toEqual(["stop", "retire-start", "retire-finish", "destroy"]);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(shutdown).toHaveBeenCalledTimes(1);
});

test("retries broker cleanup before teardown when the exceptional stop attempt fails", async () => {
  const bootstrap = createTestVcsAppBootstrap({
    changesetId: "broker-stop-failure",
    files: [],
  });
  const events: string[] = [];
  const failure = new Error("render failed");
  let stopAttempts = 0;
  const stop = mock(() => {
    stopAttempts += 1;
    events.push(`stop-${stopAttempts}`);
    if (stopAttempts === 1) throw new Error("socket close failed");
  });
  onShutdown(bootstrap, async () => {
    events.push("retire");
  });
  const runSession = mock(
    async (options: Parameters<typeof import("./session/runHunkSession").runHunkSession>[0]) => {
      try {
        await options.onFailure?.(failure);
      } catch {}
      await options.beforeTeardown?.();
      events.push("destroy");
      throw failure;
    },
  );

  await expect(
    runInteractiveApp(
      {
        bootstrap: bootstrap as never,
        controllingTerminal: null,
        initialization: { theme: { customThemes: [] }, viewPreferences },
      },
      {
        createReviewRuntime: (() => ({
          hostClient: undefined,
          reviewProducer: undefined,
          stop,
        })) as never,
        runSession: runSession as never,
      },
    ),
  ).rejects.toBe(failure);

  expect(events).toEqual(["stop-1", "retire", "stop-2", "destroy"]);
  expect(stop).toHaveBeenCalledTimes(2);
});

const RESUMED_SESSION_ID = "0b6f1c1e-52e4-4c7b-9d0a-6a4f5d3c2b1a";
const RESUMED_OWNER = { pid: 4242, savedAt: "2026-01-02T03:04:05.000Z" };

type RunSessionOptions = Parameters<typeof import("./session/runHunkSession").runHunkSession>[0];

/** Run the interactive app with a recording resume session and a scripted renderer session. */
async function runTestResumableApp({
  input = {},
  ownerAlive = false,
  session,
}: {
  input?: Partial<Parameters<typeof runInteractiveApp>[0]>;
  ownerAlive?: boolean;
  session: (options: RunSessionOptions) => Promise<void> | void;
}) {
  const bootstrap = createTestVcsAppBootstrap({ changesetId: "resume", files: [] });
  bootstrap.extensions ??= createEmptyExtensionLoadResult(bootstrap.reloadContext.cwd);
  const events: string[] = [];
  let created: Parameters<typeof createProgramResumeSession>[0] | undefined;
  let runtimeSessionId: string | undefined;
  let routedResume: unknown;
  const resumeSession = {
    sessionId: "",
    start: () => events.push("start"),
    setTerminalWriter: (write: unknown) =>
      events.push(write === rendererWriter ? "writer:renderer" : "writer:terminal"),
    terminalRegained: () => events.push("regained"),
    end: (cause: string) => events.push(`end:${cause}`),
    takeRestoredReview: () => undefined,
    recordInput: () => undefined,
    recordViewPreferences: () => undefined,
    recordReview: () => undefined,
  };
  const rendererWriter = () => undefined;

  const result = runInteractiveApp(
    {
      bootstrap: bootstrap as never,
      controllingTerminal: null,
      initialization: { theme: { customThemes: [] }, viewPreferences },
      ...input,
    },
    {
      createReviewRuntime: ((
        _bootstrap: unknown,
        _cwd: unknown,
        options: { sessionId?: string },
      ) => {
        runtimeSessionId = options.sessionId;
        events.push("runtime");
        return { hostClient: undefined, reviewProducer: undefined, stop: () => undefined };
      }) as never,
      createResumeSession: ((options: Parameters<typeof createProgramResumeSession>[0]) => {
        created = options;
        resumeSession.sessionId = options.sessionId;
        return resumeSession;
      }) as never,
      isResumeOwnerAlive: () => ownerAlive,
      runSession: (async (options: RunSessionOptions) => {
        events.push("session");
        routedResume = (
          options.render({
            externalQuitSignal: new AbortController().signal,
            finish: () => {},
          }) as {
            props: { initialRoute: { resume?: unknown } };
          }
        ).props.initialRoute.resume;
        options.onRawTerminalWriter?.(rendererWriter);
        await session(options);
      }) as never,
    },
  );

  return {
    result,
    events,
    bootstrap,
    resumeSession,
    created: () => created,
    runtimeSessionId: () => runtimeSessionId,
    routedResume: () => routedResume,
  };
}

test("a launch in a resume-capable terminal reports before the renderer starts and registers under the reported id", async () => {
  const run = await runTestResumableApp({
    input: { programResumeToken: "terminal-token" },
    session: () => undefined,
  });
  await run.result;

  expect(run.created()).toMatchObject({
    token: "terminal-token",
    cwd: run.bootstrap.reloadContext.cwd,
    input: run.bootstrap.input,
  });
  expect(run.created()?.sessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-/);
  // The daemon session id is the id in the reported command.
  expect(run.runtimeSessionId()).toBe(run.created()?.sessionId);
  expect(run.routedResume()).toBe(run.resumeSession);
  expect(run.events).toEqual([
    "runtime",
    "start",
    "session",
    "writer:renderer",
    "writer:terminal",
    "end:user",
  ]);
});

test("without a token and without a resume, nothing tracks the session", async () => {
  const run = await runTestResumableApp({ session: () => undefined });
  await run.result;

  expect(run.created()).toBeUndefined();
  expect(run.runtimeSessionId()).toBeUndefined();
  expect(run.routedResume()).toBeUndefined();
  expect(run.events).toEqual(["runtime", "session"]);
});

test("a resumed launch keeps its session id and hands over the saved review", async () => {
  const review = {
    showAgentNotes: true,
    liveNotes: [],
    userNotes: [],
    noteFileContentIdentities: {},
  };
  const run = await runTestResumableApp({
    input: {
      programResumeToken: "terminal-token",
      resumed: { sessionId: RESUMED_SESSION_ID, owner: RESUMED_OWNER, review },
    },
    session: () => undefined,
  });
  await run.result;

  expect(run.created()?.sessionId).toBe(RESUMED_SESSION_ID);
  expect(run.created()?.restoredReview).toBe(review);
  expect(run.runtimeSessionId()).toBe(RESUMED_SESSION_ID);
});

test("a resume of a session whose owner still runs continues under a new id", async () => {
  const run = await runTestResumableApp({
    input: {
      programResumeToken: "terminal-token",
      resumed: { sessionId: RESUMED_SESSION_ID, owner: RESUMED_OWNER },
    },
    ownerAlive: true,
    session: () => undefined,
  });
  await run.result;

  expect(run.created()?.sessionId).not.toBe(RESUMED_SESSION_ID);
  expect(run.runtimeSessionId()).toBe(run.created()?.sessionId);
});

test("a resume typed outside a resume-capable terminal still restores under the saved id", async () => {
  const run = await runTestResumableApp({
    input: { resumed: { sessionId: RESUMED_SESSION_ID, owner: RESUMED_OWNER } },
    session: () => undefined,
  });
  await run.result;

  expect(run.created()).toMatchObject({ token: undefined, sessionId: RESUMED_SESSION_ID });
});

test("the terminal ending the session keeps its record; the user ending it clears the record", async () => {
  const causes: Array<[Parameters<NonNullable<RunSessionOptions["onExternalQuit"]>>[0], string]> = [
    [{ kind: "signal", signal: "SIGHUP" }, "end:terminal"],
    [{ kind: "signal", signal: "SIGTERM" }, "end:terminal"],
    [{ kind: "signal", signal: "SIGPIPE" }, "end:terminal"],
    [{ kind: "disconnect" }, "end:terminal"],
    [{ kind: "signal", signal: "SIGINT" }, "end:user"],
    [{ kind: "signal", signal: "SIGQUIT" }, "end:user"],
    [{ kind: "interrupt" }, "end:user"],
  ];

  for (const [cause, expected] of causes) {
    const run = await runTestResumableApp({
      input: { programResumeToken: "terminal-token" },
      session: (options) => options.onExternalQuit?.(cause),
    });
    await run.result;

    expect([cause, run.events.at(-1)]).toEqual([cause, expected]);
    expect(isTerminalEndedQuit(cause)).toBe(expected === "end:terminal");
  }
});

test("a hangup is not overridden by a later interrupt", async () => {
  const run = await runTestResumableApp({
    input: { programResumeToken: "terminal-token" },
    session: (options) => {
      options.onExternalQuit?.({ kind: "signal", signal: "SIGHUP" });
      options.onExternalQuit?.({ kind: "interrupt" });
    },
  });
  await run.result;

  expect(run.events.at(-1)).toBe("end:terminal");
});

test("a crash keeps the record, since only a quit is known to be the user's choice", async () => {
  const failure = new Error("render failed");
  const run = await runTestResumableApp({
    input: { programResumeToken: "terminal-token" },
    session: () => {
      throw failure;
    },
  });

  await expect(run.result).rejects.toBe(failure);
  expect(run.events.at(-1)).toBe("end:terminal");
});

test("regaining the terminal is forwarded to the resume session", async () => {
  const run = await runTestResumableApp({
    input: { programResumeToken: "terminal-token" },
    session: (options) => options.onTerminalRegained?.(),
  });
  await run.result;

  expect(run.events).toContain("regained");
});
