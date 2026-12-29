import type { ClientMessage, ServerMessage } from '../shared/protocol.ts';

export interface Session { code: string; token: string }

const KEY = 'ludo-session';
const read = (store: Storage): Session | null => JSON.parse(store.getItem(KEY) ?? 'null');

/**
 * This tab's seat survives a refresh through sessionStorage. localStorage keeps a copy, so a
 * closed tab can be picked up again without two open tabs fighting over one seat.
 */
export const session = {
  tab: () => read(sessionStorage),
  lastUsed: () => read(localStorage),
  save(s: Session) {
    for (const store of [sessionStorage, localStorage]) store.setItem(KEY, JSON.stringify(s));
  },
  clear() {
    const mine = read(sessionStorage) ?? read(localStorage);
    sessionStorage.removeItem(KEY);
    if (read(localStorage)?.token === mine?.token) localStorage.removeItem(KEY);
  },
};

export class Net {
  onMessage: (msg: ServerMessage) => void = () => {};
  onStatus: (online: boolean) => void = () => {};
  onReplaced: () => void = () => {};
  private ws: WebSocket | null = null;
  private wait = 500;
  private retry = 0;

  connect(): void {
    clearTimeout(this.retry);
    if (this.ws) return;
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.wait = 500;
      const seat = session.tab();
      if (seat) this.send({ t: 'rejoin', ...seat });
      this.onStatus(true);
    };
    ws.onmessage = (ev) => this.onMessage(JSON.parse(ev.data));
    ws.onclose = (ev) => {
      this.ws = null;
      this.onStatus(false);
      if (ev.code === 4000) return this.onReplaced();
      this.retry = window.setTimeout(() => this.connect(), this.wait);
      this.wait = Math.min(this.wait * 2, 8_000);
    };
  }

  send(msg: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }
}
