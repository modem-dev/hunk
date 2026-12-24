import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { connect, createServer } from "node:net";
import { platform } from "node:os";
import {
  createTestSessionRegistration,
  createTestSessionSnapshot,
} from "../../../../../test/helpers/session-daemon-fixtures";
import { createTestRuntimeDir } from "../../../../../test/helpers/runtime-dir";
import { SessionBrokerState } from "@hunk/session-broker-core";
import {
  SessionBrokerCallerClient,
  answerSessionBrokerHelloChallenge,
  createSessionBrokerHelloRequest,
  verifyProducerHelloAck,
  type SessionBrokerHelloChallenge,
  type SessionBrokerProducerHelloAck,
  type SessionBrokerSignedRequestInit,
} from "@hunk/session-broker";
import { HUNK_SESSION_API_VERSION, HUNK_SESSION_DAEMON_VERSION } from "../protocol";
import { serveSessionBrokerDaemon } from "./brokerServer";
import {
  probeHunkSessionDaemonAdminStatus,
  requestHunkSessionDaemonStop,
} from "../client/daemonAdmin";
import { resolveSessionBrokerConfig } from "./brokerConfig";
import { resolveCliVersion } from "../../core/run/version";
import { loadOrCreateHunkSessionBrokerCredentials } from "./credentials";
import { HUNK_SESSION_BROKER_APP_ID, HUNK_SESSION_BROKER_APP_REVISION } from "./appContract";

const originalHost = process.env.HUNK_MCP_HOST;
const originalPort = process.env.HUNK_MCP_PORT;
const originalUnsafeRemote = process.env.HUNK_MCP_UNSAFE_ALLOW_REMOTE;
const originalHunkRuntimeDir = process.env.HUNK_RUNTIME_DIR;
const originalRuntimeDir = process.env.XDG_RUNTIME_DIR;
// Served daemons and minted credentials write here instead of the developer's runtime dir.
const { path: testRuntimeDir, cleanup: cleanupTestRuntimeDir } = createTestRuntimeDir(
  "hunk-broker-server-runtime-",
);

interface HealthResponse {
  ok: boolean;
  pid?: number;
  sessions?: number;
  pendingCommands?: number;
  paths?: Record<string, string>;
  sessionApi?: string;
  sessionCapabilities?: string;
  sessionSocket?: string;
}

async function reserveLoopbackPort() {
  const listener = createServer(() => undefined);
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => resolve());
  });

  const address = listener.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  return port;
}

async function waitUntil<T>(
  label: string,
  fn: () => Promise<T | null> | T | null,
  timeoutMs = 1_500,
  intervalMs = 20,
) {
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const value = await fn();
    if (value !== null) {
      return value;
    }

    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for ${label}.`);
    }

    await Bun.sleep(intervalMs);
  }
}

async function readHealth(port: number) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`);
    if (!response.ok) {
      return null;
    }

    return (await response.json()) as HealthResponse;
  } catch {
    return null;
  }
}

async function waitForHealth(port: number) {
  return waitUntil("daemon health", () => readHealth(port));
}

async function waitForShutdown(port: number, timeoutMs = 1_500) {
  await waitUntil(
    "daemon shutdown",
    async () => ((await readHealth(port)) === null ? true : null),
    timeoutMs,
  );
}

async function authenticatedFetch(
  port: number,
  path: string,
  init: SessionBrokerSignedRequestInit = {},
  options: { targetSpecific?: boolean } = {},
) {
  const credentials = await loadOrCreateHunkSessionBrokerCredentials();
  const caller = new SessionBrokerCallerClient({
    appId: HUNK_SESSION_BROKER_APP_ID,
    appRevision: HUNK_SESSION_BROKER_APP_REVISION,
    origin: `http://127.0.0.1:${port}`,
    credential: credentials.caller,
    daemon: { keyId: credentials.daemonIdentity.keyId, publicKey: credentials.daemonPublicKey },
  });
  const action =
    typeof init.body === "string"
      ? ((JSON.parse(init.body) as { action?: string }).action ?? "")
      : "";
  return caller.request(path, init, {
    targetSpecific: options.targetSpecific ?? (path === "/session-api" && action !== "list"),
  });
}

async function waitForSessionCount(port: number, count: number) {
  await waitUntil("session registration", async () => {
    try {
      const response = await authenticatedFetch(port, "/session-api", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "list" }),
      });
      const body = (await response.json()) as { sessions?: unknown[] };
      return body.sessions?.length === count ? body : null;
    } catch {
      return null;
    }
  });
}

async function openSessionSocket(port: number) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/session`);

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Timed out waiting for websocket open.")),
      500,
    );

    socket.addEventListener(
      "open",
      () => {
        clearTimeout(timeout);
        resolve();
      },
      { once: true },
    );
    socket.addEventListener(
      "error",
      () => {
        clearTimeout(timeout);
        reject(new Error("Websocket failed to open."));
      },
      { once: true },
    );
  });

  return socket;
}

async function readRawWebSocketHandshake(port: number, headers: string[]) {
  return new Promise<string>((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port }, () => {
      const key = randomBytes(16).toString("base64");
      socket.write(
        [
          "GET /session HTTP/1.1",
          `Host: 127.0.0.1:${port}`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Key: ${key}`,
          "Sec-WebSocket-Version: 13",
          ...headers,
          "",
          "",
        ].join("\r\n"),
      );
    });
    let response = "";
    const timeout = setTimeout(() => {
      socket.destroy();
      reject(new Error("Timed out waiting for raw websocket handshake response."));
    }, 1_000);

    socket.on("data", (chunk) => {
      response += chunk.toString("utf8");
      if (!response.includes("\r\n\r\n")) {
        return;
      }

      clearTimeout(timeout);
      socket.destroy();
      resolve(response);
    });
    socket.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
}

async function openRegisteredSession(
  port: number,
  sessionId = "session-1",
  snapshotOverrides: Parameters<typeof createTestSessionSnapshot>[0] = {},
) {
  const socket = await openSessionSocket(port);
  const credentials = await loadOrCreateHunkSessionBrokerCredentials();
  const options = {
    appId: HUNK_SESSION_BROKER_APP_ID,
    appRevision: HUNK_SESSION_BROKER_APP_REVISION,
    endpoint: `ws://127.0.0.1:${port}/session`,
    credential: credentials.producer,
    daemon: { keyId: credentials.daemonIdentity.keyId, publicKey: credentials.daemonPublicKey },
  };
  const hello = createSessionBrokerHelloRequest(options);
  socket.send(JSON.stringify({ type: "hello-init", hello }));
  const challenge = await new Promise<SessionBrokerHelloChallenge>((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Timed out waiting for producer challenge.")),
      1_000,
    );
    socket.addEventListener(
      "message",
      (event) => {
        clearTimeout(timeout);
        resolve(
          (JSON.parse(String(event.data)) as { challenge: SessionBrokerHelloChallenge }).challenge,
        );
      },
      { once: true },
    );
  });
  const pending = await answerSessionBrokerHelloChallenge(options, hello, challenge);
  socket.send(JSON.stringify({ type: "hello-proof", proof: pending.proof }));
  const ack = await new Promise<SessionBrokerProducerHelloAck>((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Timed out waiting for producer acknowledgement.")),
      1_000,
    );
    socket.addEventListener(
      "message",
      (event) => {
        clearTimeout(timeout);
        resolve((JSON.parse(String(event.data)) as { ack: SessionBrokerProducerHelloAck }).ack);
      },
      { once: true },
    );
  });
  await verifyProducerHelloAck(pending, ack);

  socket.send(
    JSON.stringify({
      type: "register",
      registration: createTestSessionRegistration({
        launchedAt: "2026-03-24T00:00:00.000Z",
        pid: process.pid,
        sessionId,
      }),
      snapshot: createTestSessionSnapshot({
        updatedAt: "2026-03-24T00:00:00.000Z",
        ...snapshotOverrides,
      }),
    }),
  );

  await waitForSessionCount(port, 1);
  return socket;
}

async function waitForSocketClose(socket: WebSocket) {
  return new Promise<{ code: number; reason: string }>((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Timed out waiting for websocket close.")),
      1_000,
    );

    socket.addEventListener(
      "close",
      (event) => {
        clearTimeout(timeout);
        resolve({ code: event.code, reason: event.reason });
      },
      { once: true },
    );
  });
}

beforeAll(() => {
  delete process.env.HUNK_RUNTIME_DIR;
  process.env.XDG_RUNTIME_DIR = testRuntimeDir;
});

afterEach(() => {
  if (originalHost === undefined) {
    delete process.env.HUNK_MCP_HOST;
  } else {
    process.env.HUNK_MCP_HOST = originalHost;
  }

  if (originalPort === undefined) {
    delete process.env.HUNK_MCP_PORT;
  } else {
    process.env.HUNK_MCP_PORT = originalPort;
  }

  if (originalUnsafeRemote === undefined) {
    delete process.env.HUNK_MCP_UNSAFE_ALLOW_REMOTE;
  } else {
    process.env.HUNK_MCP_UNSAFE_ALLOW_REMOTE = originalUnsafeRemote;
  }

  // Undo per-test runtime overrides without exposing the real runtime dir between tests.
  delete process.env.HUNK_RUNTIME_DIR;
  process.env.XDG_RUNTIME_DIR = testRuntimeDir;
});

afterAll(async () => {
  // Restore the ambient runtime dir only after the file, so a stray timer between tests still
  // resolves the private one.
  if (originalHunkRuntimeDir === undefined) {
    delete process.env.HUNK_RUNTIME_DIR;
  } else {
    process.env.HUNK_RUNTIME_DIR = originalHunkRuntimeDir;
  }
  if (originalRuntimeDir === undefined) {
    delete process.env.XDG_RUNTIME_DIR;
  } else {
    process.env.XDG_RUNTIME_DIR = originalRuntimeDir;
  }

  await cleanupTestRuntimeDir();
});

describe("Hunk session daemon server", () => {
  test("refuses non-loopback binding unless explicitly allowed", async () => {
    process.env.HUNK_MCP_HOST = "0.0.0.0";
    process.env.HUNK_MCP_PORT = "47657";
    delete process.env.HUNK_MCP_UNSAFE_ALLOW_REMOTE;

    await expect(serveSessionBrokerDaemon()).rejects.toThrow("local-only by default");
  });

  test("reports a clear error when the daemon port is already in use", async () => {
    const listener = createServer(() => undefined);
    await new Promise<void>((resolve, reject) => {
      listener.once("error", reject);
      listener.listen(0, "127.0.0.1", () => resolve());
    });

    const address = listener.address();
    const port = typeof address === "object" && address ? address.port : 0;
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);

    try {
      await expect(serveSessionBrokerDaemon()).rejects.toThrow("port is already in use");
    } finally {
      await new Promise<void>((resolve) => listener.close(() => resolve()));
    }
  });

  test("exposes only Hunk session endpoints and rejects the old MCP tool endpoint", async () => {
    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);

    const server = await serveSessionBrokerDaemon();

    try {
      const health = await fetch(`http://127.0.0.1:${port}/health`);
      expect(health.status).toBe(200);
      const healthPayload = (await health.json()) as HealthResponse;
      expect(healthPayload).toEqual({ ok: true });

      const genericCapabilities = await fetch(`http://127.0.0.1:${port}/broker/capabilities`);
      expect(genericCapabilities.status).toBe(404);

      const genericBroker = await fetch(`http://127.0.0.1:${port}/broker`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "list" }),
      });
      expect(genericBroker.status).toBe(404);

      const capabilities = await authenticatedFetch(port, "/session-api/capabilities");
      expect(capabilities.status).toBe(200);
      await expect(capabilities.json()).resolves.toMatchObject({
        version: HUNK_SESSION_API_VERSION,
        daemonVersion: HUNK_SESSION_DAEMON_VERSION,
        actions: [
          "list",
          "get",
          "context",
          "review",
          "navigate",
          "reload",
          "comment-add",
          "comment-apply",
          "comment-list",
          "comment-rm",
          "comment-clear",
          "highlight-add",
          "highlight-clear",
          "open",
        ],
      });

      const legacyMcp = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({}),
      });
      expect(legacyMcp.status).toBe(410);
      await expect(legacyMcp.json()).resolves.toMatchObject({
        error: "This app no longer exposes agent-facing MCP tools. Use the session CLI instead.",
      });
    } finally {
      server.stop(true);
    }
  });

  test("keeps generic caller and browser-review authority independent", async () => {
    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);
    const server = await serveSessionBrokerDaemon();
    try {
      await expect(authenticatedFetch(port, "/review-api/missing/publication")).rejects.toThrow(
        "daemon identity could not be verified",
      );
      const genericHeadersWithoutReviewCapability = await fetch(
        `http://127.0.0.1:${port}/review-api/missing/publication`,
        { headers: { "x-session-broker-caller-session": "generic-only" } },
      );
      expect(genericHeadersWithoutReviewCapability.status).toBe(401);

      const reviewCapabilityOnSession = await fetch(`http://127.0.0.1:${port}/session-api`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "hunk-review-capability": "review-only-capability",
        },
        body: JSON.stringify({ action: "list" }),
      });
      expect(reviewCapabilityOnSession.status).toBe(401);
    } finally {
      server.stop(true);
    }
  });

  test("rejects HTTP requests with non-loopback or wrong-port Host headers", async () => {
    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);

    const server = await serveSessionBrokerDaemon();

    try {
      const attackerHostResponse = await fetch(`http://127.0.0.1:${port}/health`, {
        headers: { host: `attacker.example:${port}` },
      });

      expect(attackerHostResponse.status).toBe(403);
      await expect(attackerHostResponse.json()).resolves.toEqual({
        error: "Host header is not allowed for the local session broker.",
      });

      const missingPortResponse = await fetch(`http://127.0.0.1:${port}/health`, {
        headers: { host: "127.0.0.1" },
      });

      expect(missingPortResponse.status).toBe(403);
      await expect(missingPortResponse.json()).resolves.toEqual({
        error: "Host header is not allowed for the local session broker.",
      });
    } finally {
      server.stop(true);
    }
  });

  test("rejects non-local Origin headers for HTTP and websocket requests", async () => {
    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);

    const server = await serveSessionBrokerDaemon();

    try {
      const response = await fetch(`http://127.0.0.1:${port}/session-api/capabilities`, {
        headers: { origin: "https://attacker.example" },
      });
      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({
        error: "Origin is not allowed for the local session broker.",
      });

      const handshake = await readRawWebSocketHandshake(port, ["Origin: https://attacker.example"]);
      expect(handshake).toStartWith("HTTP/1.1 403");
    } finally {
      server.stop(true);
    }
  });

  test("requires GET with an empty body for authenticated Hunk capabilities", async () => {
    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);
    const server = await serveSessionBrokerDaemon();
    try {
      const wrongMethod = await authenticatedFetch(port, "/session-api/capabilities", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(wrongMethod.status).toBe(405);
      await expect(wrongMethod.json()).resolves.toEqual({
        error: "Capabilities require GET with an empty body.",
      });
    } finally {
      server.stop(true);
    }
  });

  test("requires JSON content type for session API posts", async () => {
    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);

    const server = await serveSessionBrokerDaemon();

    try {
      const response = await authenticatedFetch(port, "/session-api", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify({ action: "list" }),
      });

      expect(response.status).toBe(415);
      await expect(response.json()).resolves.toEqual({
        error: "Expected Content-Type application/json.",
      });
    } finally {
      server.stop(true);
    }
  });

  test("rejects session API bodies that exceed the size limit", async () => {
    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);

    const server = await serveSessionBrokerDaemon();

    try {
      const response = await fetch(`http://127.0.0.1:${port}/session-api`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-session-broker-caller-session": "oversized-test-session",
        },
        body: JSON.stringify({ action: "list", filler: "x".repeat(5 * 1024 * 1024) }),
      });

      expect(response.status).toBe(413);
      await expect(response.json()).resolves.toMatchObject({
        error: "capacity-exceeded",
        resource: "maxHttpBodyBytes",
      });
    } finally {
      server.stop(true);
    }
  });

  test("closes snapshot assertions from peers that do not own the session", async () => {
    // Bun's Windows WebSocket client does not reliably surface this immediate server close.
    // The daemon-core test covers the close code/reason without the flaky transport layer.
    if (platform() === "win32") {
      return;
    }

    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);

    const server = await serveSessionBrokerDaemon({
      idleTimeoutMs: 250,
      staleSessionTtlMs: 500,
      staleSessionSweepIntervalMs: 25,
    });
    const socket = await openSessionSocket(port);

    try {
      const closed = waitForSocketClose(socket);
      socket.send(
        JSON.stringify({
          type: "snapshot",
          sessionId: "missing-session",
          snapshot: createTestSessionSnapshot({ updatedAt: "2026-03-24T00:00:00.000Z" }),
        }),
      );

      await expect(closed).resolves.toEqual({
        code: 1008,
        reason: "Session broker authentication required; upgrade Hunk.",
      });
    } finally {
      socket.close();
      server.stop(true);
    }
  });

  test("ignores incompatible registration payloads instead of poisoning session list", async () => {
    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);

    const server = await serveSessionBrokerDaemon({
      idleTimeoutMs: 250,
      staleSessionTtlMs: 500,
      staleSessionSweepIntervalMs: 25,
    });
    const badSocket = await openSessionSocket(port);

    try {
      badSocket.send(
        JSON.stringify({
          type: "register",
          registration: {
            ...createTestSessionRegistration({
              launchedAt: "2026-03-24T00:00:00.000Z",
              pid: process.pid,
              sessionId: "stale-session",
            }),
            registrationVersion: 0,
            files: undefined,
          },
          snapshot: createTestSessionSnapshot({ updatedAt: "2026-03-24T00:00:00.000Z" }),
        }),
      );

      await waitUntil(
        "incompatible socket close",
        () => (badSocket.readyState === WebSocket.CLOSED ? true : null),
        1_000,
      );

      const emptyList = await authenticatedFetch(port, "/session-api", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "list" }),
      });
      expect(emptyList.status).toBe(200);
      await expect(emptyList.json()).resolves.toMatchObject({ sessions: [] });

      const goodSocket = await openRegisteredSession(port, "session-good");
      try {
        const response = await authenticatedFetch(port, "/session-api", {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({ action: "list" }),
        });

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toMatchObject({
          sessions: [{ sessionId: "session-good" }],
        });
      } finally {
        goodSocket.close();
      }
    } finally {
      badSocket.close();
      server.stop(true);
    }
  });

  test("stays alive while at least one live session remains registered", async () => {
    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);

    const server = await serveSessionBrokerDaemon({
      idleTimeoutMs: 60,
      staleSessionTtlMs: 500,
      staleSessionSweepIntervalMs: 25,
    });
    const socket = await openRegisteredSession(port);

    try {
      await Bun.sleep(150);
      await expect(waitForHealth(port)).resolves.toEqual({ ok: true });
    } finally {
      socket.close();
      server.stop(true);
    }
  });

  // Intent: `hunk daemon status` / `restart` and the TUI's skew notice all read the daemon
  // through the admin scope, which must answer with the same credential regardless of app
  // revision and must retire attached windows with the restart reason on stop.
  test("serves admin status and stop for the on-disk caller credential", async () => {
    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);
    const config = resolveSessionBrokerConfig();

    const server = await serveSessionBrokerDaemon({
      idleTimeoutMs: 250,
      staleSessionTtlMs: 500,
      staleSessionSweepIntervalMs: 25,
    });
    const socket = await openRegisteredSession(port, "session-admin");
    const closeReason = new Promise<string>((resolve) => {
      socket.addEventListener("close", (event) => resolve(event.reason));
    });

    try {
      const probe = await probeHunkSessionDaemonAdminStatus(config);
      expect(probe).toMatchObject({
        kind: "status",
        status: {
          adminScopeVersion: 1,
          daemonVersion: HUNK_SESSION_DAEMON_VERSION,
          appVersion: resolveCliVersion(),
          sessions: [
            {
              sessionId: "session-admin",
              pid: expect.any(Number),
              cwd: expect.any(String),
              title: expect.any(String),
              clientDaemonVersion: HUNK_SESSION_DAEMON_VERSION,
            },
          ],
        },
      });

      await expect(requestHunkSessionDaemonStop(config)).resolves.toBe("stopping");
      await expect(closeReason).resolves.toBe("Session daemon restarting.");
      await waitForShutdown(port, 1_500);
      await expect(probeHunkSessionDaemonAdminStatus(config)).resolves.toEqual({
        kind: "unavailable",
      });
    } finally {
      socket.close();
      server.stop(true);
    }
  });

  test("shuts down after the last live session disconnects", async () => {
    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);

    const server = await serveSessionBrokerDaemon({
      idleTimeoutMs: 75,
      staleSessionTtlMs: 500,
      staleSessionSweepIntervalMs: 25,
    });
    const socket = await openRegisteredSession(port);

    try {
      socket.close();
      await waitForSessionCount(port, 0);
      await waitForShutdown(port, 800);
    } finally {
      socket.close();
      server.stop(true);
    }
  });

  // A silent producer whose transport stays connected is suspended (SIGSTOP), not dead, so the
  // daemon must stay alive for it; only the transport close lets quiescent shutdown proceed.
  test("keeps a silent session past the stale TTL and shuts down once its transport closes", async () => {
    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);

    const server = await serveSessionBrokerDaemon({
      idleTimeoutMs: 75,
      staleSessionTtlMs: 80,
      staleSessionSweepIntervalMs: 20,
    });
    const socket = await openRegisteredSession(port);

    try {
      await Bun.sleep(200);
      await expect(waitForHealth(port)).resolves.toEqual({ ok: true });

      socket.close();
      await waitForSessionCount(port, 0);
      await waitForShutdown(port, 1_000);
    } finally {
      socket.close();
      server.stop(true);
    }
  });

  test("forwards review options through the session API", async () => {
    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);

    const original = SessionBrokerState.prototype.getSessionReview;
    SessionBrokerState.prototype.getSessionReview = function (selector, options) {
      expect(selector).toEqual({ sessionId: "session-1" });
      expect(options).toEqual({ includePatch: true, includeNotes: true });

      return {
        sessionId: "session-1",
        title: "repo diff",
        sourceLabel: "/repo",
        repoRoot: "/repo",
        inputKind: "vcs",
        selectedFile: {
          id: "file-1",
          path: "src/example.ts",
          additions: 1,
          deletions: 1,
          hunkCount: 1,
          patch: "@@ -1,1 +1,1 @@",
          hunks: [
            {
              index: 0,
              header: "@@ -1,1 +1,1 @@",
              oldRange: [1, 1],
              newRange: [1, 1],
            },
          ],
        },
        selectedHunk: {
          index: 0,
          header: "@@ -1,1 +1,1 @@",
          oldRange: [1, 1],
          newRange: [1, 1],
        },
        showAgentNotes: false,
        liveCommentCount: 0,
        files: [
          {
            id: "file-1",
            path: "src/example.ts",
            additions: 1,
            deletions: 1,
            hunkCount: 1,
            patch: "@@ -1,1 +1,1 @@",
            hunks: [
              {
                index: 0,
                header: "@@ -1,1 +1,1 @@",
                oldRange: [1, 1],
                newRange: [1, 1],
              },
            ],
          },
        ],
      };
    };

    const server = await serveSessionBrokerDaemon();

    try {
      const response = await authenticatedFetch(port, "/session-api", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          action: "review",
          selector: { sessionId: "session-1" },
          includePatch: true,
          includeNotes: true,
        }),
      });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        review: {
          files: [
            {
              path: "src/example.ts",
              patch: "@@ -1,1 +1,1 @@",
            },
          ],
        },
      });
    } finally {
      SessionBrokerState.prototype.getSessionReview = original;
      server.stop(true);
    }
  });

  test("forwards reload sourcePath and structured endpoints through the session API", async () => {
    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);

    const original = SessionBrokerState.prototype.dispatchCommand;
    SessionBrokerState.prototype.dispatchCommand = (({ command, input }: any) => {
      expect(command).toBe("reload_session");
      expect(input).toMatchObject({
        sessionId: "session-1",
        sourcePath: "/tmp/source-repo",
        nextInput: {
          kind: "vcs",
          rangeEndpoints: { from: "main", to: "feature" },
          staged: false,
          options: {},
        },
      });

      return Promise.resolve({
        sessionId: "session-1",
        inputKind: "vcs",
        title: "source-repo working tree",
        sourceLabel: "/tmp/source-repo",
        fileCount: 0,
        selectedHunkIndex: 0,
      });
    }) as SessionBrokerState["dispatchCommand"];

    const server = await serveSessionBrokerDaemon();

    try {
      const response = await authenticatedFetch(port, "/session-api", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          action: "reload",
          selector: { sessionId: "session-1" },
          sourcePath: "/tmp/source-repo",
          nextInput: {
            kind: "vcs",
            rangeEndpoints: { from: "main", to: "feature" },
            staged: false,
            options: {},
          },
        }),
      });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        result: {
          sessionId: "session-1",
          inputKind: "vcs",
          sourceLabel: "/tmp/source-repo",
        },
      });
    } finally {
      SessionBrokerState.prototype.dispatchCommand = original;
      server.stop(true);
    }
  });

  test("keeps a session API connection open for as long as its client waits", async () => {
    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);

    const server = await serveSessionBrokerDaemon();
    // Bun's own ten-second limit would otherwise close a slow reload or comment batch early.
    const timeout = spyOn(server, "timeout");

    try {
      const response = await authenticatedFetch(port, "/session-api", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "list" }),
      });

      expect(response.status).toBe(200);
      expect(timeout.mock.calls.map(([, seconds]) => seconds)).toEqual([35]);
    } finally {
      timeout.mockRestore();
      server.stop(true);
    }
  });

  test("reports why a repo selector matched no session instead of a redacted failure", async () => {
    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);

    const original = SessionBrokerState.prototype.dispatchCommand;
    const dispatched: string[] = [];
    SessionBrokerState.prototype.dispatchCommand = (({ command }: { command: string }) => {
      dispatched.push(command);
      return Promise.reject(new Error("A selector miss must not dispatch."));
    }) as SessionBrokerState["dispatchCommand"];

    const server = await serveSessionBrokerDaemon();
    let socket: WebSocket | undefined;

    try {
      // The live window is showing /repo; the caller is in a different checkout.
      socket = await openRegisteredSession(port);
      for (const request of [
        { action: "get", selector: { repoRoot: "/elsewhere" } },
        {
          action: "reload",
          selector: { repoRoot: "/elsewhere" },
          nextInput: { kind: "vcs", staged: false, options: {} },
        },
      ]) {
        const response = await authenticatedFetch(port, "/session-api", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(request),
        });

        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toEqual({
          error: "No active session matches repoRoot /elsewhere.",
        });
      }
      expect(dispatched).toEqual([]);
    } finally {
      SessionBrokerState.prototype.dispatchCommand = original;
      socket?.close();
      server.stop(true);
    }
  });

  test("keeps malformed session API bodies redacted", async () => {
    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);

    const server = await serveSessionBrokerDaemon();

    try {
      const response = await authenticatedFetch(
        port,
        "/session-api",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "reload",
            selector: { repoRoot: "/repo" },
            nextInput: { kind: "vcs", staged: false, options: { notAnOption: true } },
          }),
        },
        // An unparseable body has no trustworthy target, so the daemon signs it untargeted.
        { targetSpecific: false },
      );

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: "protocol-validation-failed" });
    } finally {
      server.stop(true);
    }
  });

  test("serves review notes through the session API", async () => {
    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);

    const server = await serveSessionBrokerDaemon();
    const socket = await openRegisteredSession(port, "session-1", {
      reviewNoteCount: 2,
      reviewNotes: [
        {
          noteId: "user:1",
          source: "user",
          filePath: "src/example.ts",
          hunkIndex: 0,
          body: "Human note",
          createdAt: "2026-05-10T00:00:00.000Z",
          editable: true,
        },
        {
          noteId: "agent:1",
          source: "agent",
          filePath: "src/other.ts",
          body: "Agent note",
          createdAt: "2026-05-10T00:00:00.000Z",
          editable: false,
        },
      ],
    });

    try {
      const listResponse = await authenticatedFetch(port, "/session-api", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "comment-list",
          selector: { sessionId: "session-1" },
          type: "user",
        }),
      });

      expect(listResponse.status).toBe(200);
      await expect(listResponse.json()).resolves.toMatchObject({
        comments: [{ noteId: "user:1", body: "Human note" }],
      });
    } finally {
      socket.close();
      server.stop(true);
    }
  });

  test("forwards comment batches through the session API", async () => {
    const port = await reserveLoopbackPort();
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);

    const original = SessionBrokerState.prototype.dispatchCommand;
    SessionBrokerState.prototype.dispatchCommand = (({ command, input }: any) => {
      expect(command).toBe("comment_batch");
      expect(input).toMatchObject({
        sessionId: "session-1",
        revealMode: "none",
        comments: [
          {
            filePath: "src/example.ts",
            hunkIndex: 0,
            summary: "First",
            author: "Pi",
          },
          {
            filePath: "src/example.ts",
            hunkIndex: 1,
            summary: "Second",
            rationale: "Applied together.",
            author: "Pi",
          },
        ],
      });

      return Promise.resolve({
        applied: [
          {
            commentId: "comment-1",
            fileId: "file-1",
            filePath: "src/example.ts",
            hunkIndex: 0,
            side: "new",
            line: 2,
          },
          {
            commentId: "comment-2",
            fileId: "file-1",
            filePath: "src/example.ts",
            hunkIndex: 1,
            side: "new",
            line: 13,
          },
        ],
      });
    }) as SessionBrokerState["dispatchCommand"];

    const server = await serveSessionBrokerDaemon();

    try {
      const response = await authenticatedFetch(port, "/session-api", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          action: "comment-apply",
          selector: { sessionId: "session-1" },
          revealMode: "none",
          comments: [
            {
              filePath: "src/example.ts",
              hunkNumber: 1,
              summary: "First",
              author: "Pi",
            },
            {
              filePath: "src/example.ts",
              hunkNumber: 2,
              summary: "Second",
              rationale: "Applied together.",
              author: "Pi",
            },
          ],
        }),
      });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        result: {
          applied: [
            { commentId: "comment-1", hunkIndex: 0, side: "new", line: 2 },
            { commentId: "comment-2", hunkIndex: 1, side: "new", line: 13 },
          ],
        },
      });
    } finally {
      SessionBrokerState.prototype.dispatchCommand = original;
      server.stop(true);
    }
  });
});
