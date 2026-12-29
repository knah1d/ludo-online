import { randomInt, randomUUID } from 'node:crypto';
import {
  CHAT_KEPT, CHAT_MAX, CODE_ALPHABET, CODE_LENGTH, NAME_MAX, TURN_MS,
  type ChatLine, type ClientMessage, type ErrorCode, type ServerMessage,
} from '../shared/protocol.ts';
import {
  applyMove, applyRoll, legalMoves, newGame, other,
  type Game, type GameEvent, type Seat,
} from '../shared/rules.ts';

export interface Conn {
  send(msg: ServerMessage): void;
  /** Called when the same seat is opened somewhere else. */
  replaced(): void;
}

interface Player {
  name: string;
  token: string;
  conn: Conn | null;
  ready: boolean;
  /** Created the room. Belongs to the person, so it never passes to a later player. */
  host: boolean;
  /** When this player's recent chat messages were sent. */
  spoke: number[];
}

interface Room {
  code: string;
  players: [Player | null, Player | null];
  game: Game | null;
  first: Seat;
  timer: NodeJS.Timeout | null;
  deadline: number;
  /** When the last connected player dropped, or null while someone is here. */
  emptySince: number | null;
  /** Only ever held in memory, and cleared when either player leaves. */
  chat: ChatLine[];
}

const EMPTY_ROOM_MS = 10 * 60_000;
const MAX_ROOMS = 5_000;
const CHAT_BURST = 5;
const CHAT_WINDOW_MS = 10_000;

const cleanName = (raw: unknown): string =>
  typeof raw === 'string'
    ? [...raw.replace(/\p{C}/gu, '').replace(/\s+/g, ' ').trim()].slice(0, NAME_MAX).join('')
    : '';

/** Keeps joiners, which Bangla and emoji need, but drops control and text-direction characters. */
const cleanChat = (raw: unknown): string =>
  typeof raw === 'string'
    ? [...raw.replace(/[\p{Cc}\u2028-\u202E\u2066-\u2069]+/gu, ' ').trim()].slice(0, CHAT_MAX).join('')
    : '';

const cleanCode = (raw: unknown): string => (typeof raw === 'string' ? raw.trim().toUpperCase() : '');

export class Rooms {
  readonly rooms = new Map<string, Room>();
  private readonly where = new Map<Conn, { room: Room; seat: Seat }>();
  private readonly rollDie: () => number;
  private readonly turnMs: number;

  constructor(options: { rollDie?: () => number; turnMs?: number } = {}) {
    this.rollDie = options.rollDie ?? (() => randomInt(1, 7));
    this.turnMs = options.turnMs ?? TURN_MS;
  }

  handle(conn: Conn, msg: ClientMessage): void {
    switch (msg.t) {
      case 'create': return this.create(conn, msg.name);
      case 'join': return this.join(conn, msg.code, msg.name);
      case 'rejoin': return this.rejoin(conn, msg.code, msg.token);
    }
    const at = this.where.get(conn);
    if (!at) return;
    const { room, seat } = at;
    const game = room.game;
    switch (msg.t) {
      case 'roll':
        if (game?.phase === 'roll' && game.turn === seat) {
          this.roll(room, game, room.players[seat]!.host ? msg.die : undefined);
        }
        return;
      case 'move':
        if (game?.turn === seat && legalMoves(game).includes(msg.pawn)) {
          this.commit(room, applyMove(game, msg.pawn));
        }
        return;
      case 'chat': return this.chat(conn, room, seat, msg.text);
      case 'again': return this.again(room, seat);
      case 'leave': return this.leave(conn);
    }
  }

  /** The connection was lost. The seat is kept so the player can come back. */
  drop(conn: Conn): void {
    const at = this.where.get(conn);
    if (!at) return;
    this.where.delete(conn);
    at.room.players[at.seat]!.conn = null;
    if (!at.room.players.some((p) => p?.conn)) {
      at.room.emptySince = Date.now();
      this.stopClock(at.room);
    }
    this.broadcast(at.room);
  }

  /** Delete rooms nobody has been connected to for a while. */
  sweep(): void {
    for (const room of this.rooms.values()) {
      if (room.emptySince !== null && Date.now() - room.emptySince >= EMPTY_ROOM_MS) this.remove(room);
    }
  }

  private create(conn: Conn, rawName: unknown): void {
    const name = cleanName(rawName);
    if (!name) return this.fail(conn, 'name');
    if (this.rooms.size >= MAX_ROOMS) return this.fail(conn, 'busy');
    this.leave(conn);
    const room: Room = {
      code: this.freshCode(),
      players: [null, null],
      game: null,
      first: randomInt(2) as Seat,
      timer: null,
      deadline: 0,
      emptySince: null,
      chat: [],
    };
    this.rooms.set(room.code, room);
    this.sit(conn, room, 0, name, true);
  }

  private join(conn: Conn, rawCode: unknown, rawName: unknown): void {
    const name = cleanName(rawName);
    if (!name) return this.fail(conn, 'name');
    const room = this.rooms.get(cleanCode(rawCode));
    if (!room) return this.fail(conn, 'not-found');
    const seat = room.players.indexOf(null);
    if (seat === -1 || room.game || this.where.get(conn)?.room === room) return this.fail(conn, 'full');
    this.leave(conn);
    this.sit(conn, room, seat as Seat, name, false);
  }

  private rejoin(conn: Conn, rawCode: unknown, token: unknown): void {
    const room = this.rooms.get(cleanCode(rawCode));
    const seat = room ? room.players.findIndex((p) => p?.token === token) : -1;
    if (!room || seat === -1) return this.fail(conn, 'gone');
    const player = room.players[seat]!;
    if (player.conn && player.conn !== conn) {
      this.where.delete(player.conn);
      player.conn.replaced();
    }
    this.attach(conn, room, seat as Seat, player);
    if (room.chat.length) conn.send({ t: 'chat', lines: room.chat, history: true });
    if (room.game && room.game.phase !== 'over' && !room.timer) this.startClock(room);
    this.broadcast(room);
  }

  private sit(conn: Conn, room: Room, seat: Seat, name: string, host: boolean): void {
    const player: Player = { name, token: randomUUID(), conn: null, ready: true, host, spoke: [] };
    room.players[seat] = player;
    this.attach(conn, room, seat, player);
    if (!this.startIfReady(room)) this.broadcast(room);
  }

  private attach(conn: Conn, room: Room, seat: Seat, player: Player): void {
    player.conn = conn;
    room.emptySince = null;
    this.where.set(conn, { room, seat });
    conn.send({ t: 'joined', code: room.code, seat, token: player.token, ...(player.host && { host: true }) });
  }

  private startIfReady(room: Room): boolean {
    if (!room.players.every((p) => p?.ready)) return false;
    for (const p of room.players) p!.ready = false;
    room.game = newGame(room.first);
    const start: GameEvent = { e: 'start', seat: room.first };
    room.first = other(room.first);
    this.commit(room, [start]);
    return true;
  }

  private again(room: Room, seat: Seat): void {
    if (room.game?.phase !== 'over') return;
    room.players[seat]!.ready = true;
    if (!room.players[other(seat)]) room.game = null; // back to waiting, same code
    if (!this.startIfReady(room)) this.broadcast(room);
  }

  private chat(conn: Conn, room: Room, seat: Seat, raw: unknown): void {
    const text = cleanChat(raw);
    if (!text) return;
    const player = room.players[seat]!;
    const now = Date.now();
    player.spoke = player.spoke.filter((t) => now - t < CHAT_WINDOW_MS);
    if (player.spoke.length >= CHAT_BURST) return this.fail(conn, 'slow');
    player.spoke.push(now);
    const line: ChatLine = { seat, text };
    room.chat = [...room.chat, line].slice(-CHAT_KEPT);
    for (const p of room.players) p?.conn?.send({ t: 'chat', lines: [line], history: false });
  }

  private leave(conn: Conn): void {
    const at = this.where.get(conn);
    if (!at) return;
    this.where.delete(conn);
    const { room, seat } = at;
    room.players[seat] = null;
    room.chat = []; // a later player must not see it
    const rest = room.players[other(seat)];
    if (!rest) return this.remove(room);
    if (!rest.conn) room.emptySince ??= Date.now();
    if (room.game && room.game.phase !== 'over') {
      room.game.phase = 'over';
      room.game.die = null;
      room.game.winner = other(seat);
      this.commit(room, [{ e: 'win', seat: other(seat) }]);
    } else {
      if (room.game && rest.ready) room.game = null; // they were waiting for a rematch
      this.broadcast(room);
    }
  }

  private roll(room: Room, game: Game, chosen?: unknown): void {
    const picked = [1, 2, 3, 4, 5, 6].find((n) => n === chosen);
    const events = applyRoll(game, picked ?? this.rollDie());
    // Don't ask when every legal pawn would make the same move.
    const moves = legalMoves(game);
    if (new Set(moves.map((i) => game.pawns[game.turn][i])).size === 1) {
      events.push(...applyMove(game, moves[0]));
    }
    this.commit(room, events);
  }

  /** Play for whoever let the clock run out. */
  private timeUp(room: Room): void {
    const game = room.game;
    if (!game || game.phase === 'over') return;
    if (game.phase === 'roll') this.roll(room, game);
    if (game.phase === 'move') {
      const mine = game.pawns[game.turn];
      const front = legalMoves(game).reduce((a, b) => (mine[b] > mine[a] ? b : a));
      this.commit(room, applyMove(game, front));
    }
  }

  private commit(room: Room, events: GameEvent[]): void {
    if (room.game?.phase === 'over') this.stopClock(room);
    else this.startClock(room);
    this.broadcast(room, events);
  }

  private startClock(room: Room): void {
    this.stopClock(room);
    if (room.emptySince !== null) return;
    room.deadline = Date.now() + this.turnMs;
    room.timer = setTimeout(() => {
      room.timer = null;
      this.timeUp(room);
    }, this.turnMs);
  }

  private stopClock(room: Room): void {
    if (room.timer) clearTimeout(room.timer);
    room.timer = null;
  }

  private broadcast(room: Room, events: GameEvent[] = []): void {
    const view = (p: Player | null) => p && { name: p.name, online: p.conn !== null, ready: p.ready };
    const msg: ServerMessage = {
      t: 'update',
      events,
      game: room.game,
      players: [view(room.players[0]), view(room.players[1])],
      msLeft: room.timer ? Math.max(0, room.deadline - Date.now()) : null,
    };
    for (const p of room.players) p?.conn?.send(msg);
  }

  private remove(room: Room): void {
    this.stopClock(room);
    this.rooms.delete(room.code);
  }

  private freshCode(): string {
    for (;;) {
      const code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
      if (!this.rooms.has(code)) return code;
    }
  }

  private fail(conn: Conn, code: ErrorCode): void {
    conn.send({ t: 'error', code });
  }
}
