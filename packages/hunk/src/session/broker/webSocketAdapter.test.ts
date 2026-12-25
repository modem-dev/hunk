import { describe, expect, test } from "bun:test";
import { adaptWebSocket } from "./webSocketAdapter";

/** Records calls and lets a test raise the platform events a real socket would. */
function createFakeWebSocket() {
  const calls: unknown[][] = [];
  const socket = {
    readyState: 0,
    send: (...args: unknown[]) => calls.push(["send", ...args]),
    close: (...args: unknown[]) => calls.push(["close", ...args]),
    onopen: null as ((event: Event) => void) | null,
    onmessage: null as ((event: MessageEvent) => void) | null,
    onclose: null as ((event: CloseEvent) => void) | null,
    onerror: null as ((event: Event) => void) | null,
  };
  return { socket, calls, adapter: adaptWebSocket(socket as unknown as WebSocket) };
}

describe("adaptWebSocket", () => {
  test("forwards readyState, send, and close", () => {
    const { socket, calls, adapter } = createFakeWebSocket();

    socket.readyState = 1;
    adapter.send("hello");
    adapter.close(4001, "bye");

    expect(adapter.readyState).toBe(1);
    expect(calls).toEqual([
      ["send", "hello"],
      ["close", 4001, "bye"],
    ]);
  });

  test("normalizes open, message, close, and error events", () => {
    const { socket, adapter } = createFakeWebSocket();
    const seen: unknown[][] = [];
    adapter.onopen = (...args: unknown[]) => seen.push(["open", ...args]);
    adapter.onmessage = (event) => seen.push(["message", event]);
    adapter.onclose = (event) => seen.push(["close", event]);
    adapter.onerror = (...args: unknown[]) => seen.push(["error", ...args]);

    socket.onopen?.(new Event("open"));
    socket.onmessage?.(new MessageEvent("message", { data: "payload" }));
    socket.onclose?.(new CloseEvent("close", { code: 1008, reason: "denied" }));
    socket.onerror?.(new Event("error"));

    expect(seen).toEqual([
      ["open"],
      ["message", { data: "payload" }],
      ["close", { code: 1008, reason: "denied" }],
      ["error"],
    ]);
  });

  test("ignores events nobody is listening for", () => {
    const { socket } = createFakeWebSocket();

    expect(() => socket.onmessage?.(new MessageEvent("message", { data: "x" }))).not.toThrow();
  });
});
