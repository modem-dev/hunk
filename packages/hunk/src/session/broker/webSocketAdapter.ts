import type { SessionBrokerSocketLike } from "@hunk/session-broker";

/** Translate a platform WebSocket into the runtime-neutral socket the broker connection drives. */
export function adaptWebSocket(socket: WebSocket): SessionBrokerSocketLike {
  const adapter: SessionBrokerSocketLike = {
    get readyState() {
      return socket.readyState;
    },
    send: (data) => socket.send(data),
    close: (code, reason) => socket.close(code, reason),
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };

  socket.onopen = () => adapter.onopen?.();
  socket.onmessage = ({ data }) => adapter.onmessage?.({ data });
  socket.onclose = ({ code, reason }) => adapter.onclose?.({ code, reason });
  socket.onerror = () => adapter.onerror?.();

  return adapter;
}
