import { type ClientMessage, REMOVED_CLOSE, type ServerMessage } from "../race-protocol";

export type CloseReason = "removed" | "refused" | "kicked" | "dropped";

type Handlers = {
  message: (message: ServerMessage) => void;
  /** Why the socket closed. A close before any room state arrived means the room refused the join. */
  close: (reason: CloseReason) => void;
};

/** The WebSocket to one race room. The room speaks JSON in both directions, see race-protocol.ts. */
export class RaceSocket {
  private socket: WebSocket | null = null;
  private joined = false;

  constructor(private readonly handlers: Handlers) {}

  connect(code: string, name: string | null): void {
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const query = name ? `?name=${encodeURIComponent(name)}` : "";
    const socket = new WebSocket(`${scheme}://${location.host}/api/race/${code}${query}`);
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      try {
        const message = JSON.parse(String(event.data)) as ServerMessage;
        if (message.t === "room") this.joined = true;
        this.handlers.message(message);
      } catch (error) {
        console.warn("race message", error);
      }
    });
    socket.addEventListener("close", (event) => {
      this.socket = null;
      this.handlers.close(closeReason(event.code, this.joined));
    });
  }

  send(message: ClientMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }
}

function closeReason(code: number, joined: boolean): CloseReason {
  if (code === REMOVED_CLOSE) return "removed";
  if (!joined) return "refused";
  // 1008 and 1009 are the room closing a socket that sent too much or too often
  if (code === 1008 || code === 1009) return "kicked";
  return "dropped";
}
