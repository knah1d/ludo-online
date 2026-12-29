import type { Game, GameEvent, Seat } from './rules.ts';

export const CODE_LENGTH = 6;
/** No 0/O, 1/I/L: codes get read aloud and typed by hand. */
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const NAME_MAX = 16;
export const TURN_MS = 30_000;
export const CHAT_MAX = 200;
export const CHAT_KEPT = 50;

export type ClientMessage =
  | { t: 'create'; name: string }
  | { t: 'join'; code: string; name: string }
  | { t: 'rejoin'; code: string; token: string }
  /** `die` picks the result. Only honoured for the player who created the room. */
  | { t: 'roll'; die?: number }
  | { t: 'move'; pawn: number }
  | { t: 'again' }
  | { t: 'chat'; text: string }
  | { t: 'leave' };

export interface ChatLine {
  seat: Seat;
  text: string;
}

export interface PlayerView {
  name: string;
  online: boolean;
  ready: boolean;
}

export type ErrorCode = 'name' | 'not-found' | 'full' | 'gone' | 'busy' | 'slow';

export type ServerMessage =
  /** `host` is only ever present for the player who created the room. */
  | { t: 'joined'; code: string; seat: Seat; token: string; host?: true }
  | {
      t: 'update';
      /** What just happened, oldest first. Empty when only the players changed. */
      events: GameEvent[];
      /** Null while waiting for the second player. */
      game: Game | null;
      players: [PlayerView | null, PlayerView | null];
      /** Time left for the current player, or null when no clock is running. */
      msLeft: number | null;
    }
  /** One new message, or everything so far when `history` is set. */
  | { t: 'chat'; lines: ChatLine[]; history: boolean }
  | { t: 'error'; code: ErrorCode };
