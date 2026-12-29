/** Classic two-player ludo. Pure game logic: no timers, no network, no randomness. */

export type Seat = 0 | 1;

/** A pawn's position is its progress along its own route. */
export const YARD = -1;
export const LAST_TRACK = 50; // 0..50 shared track, 51..55 home column
export const HOME = 56;
export const TRACK_CELLS = 52;

/** Where each seat enters the shared track. The two seats sit at opposite corners. */
export const START_CELL: Record<Seat, number> = { 0: 0, 1: 26 };
/** Four start squares and four stars. */
export const SAFE_CELLS: ReadonlySet<number> = new Set([0, 8, 13, 21, 26, 34, 39, 47]);

export interface Game {
  pawns: [number[], number[]];
  turn: Seat;
  phase: 'roll' | 'move' | 'over';
  /** The roll waiting to be used while phase is 'move'. */
  die: number | null;
  /** Consecutive sixes rolled this turn. */
  sixes: number;
  winner: Seat | null;
}

export type GameEvent =
  | { e: 'start'; seat: Seat }
  | { e: 'roll'; seat: Seat; die: number }
  | { e: 'void'; seat: Seat } // third six in a row
  | { e: 'stuck'; seat: Seat } // no pawn can use the roll
  | { e: 'move'; seat: Seat; pawn: number; from: number; to: number; captured: number | null }
  | { e: 'win'; seat: Seat };

export const other = (seat: Seat): Seat => (seat === 0 ? 1 : 0);

export function newGame(first: Seat): Game {
  return {
    pawns: [Array(4).fill(YARD), Array(4).fill(YARD)],
    turn: first,
    phase: 'roll',
    die: null,
    sixes: 0,
    winner: null,
  };
}

/** Shared-track cell for a pawn, or null when it is in the yard, home column or home. */
export function cellOf(seat: Seat, progress: number): number | null {
  if (progress < 0 || progress > LAST_TRACK) return null;
  return (START_CELL[seat] + progress) % TRACK_CELLS;
}

function pawnsOn(game: Game, seat: Seat, cell: number): number[] {
  return game.pawns[seat].flatMap((p, i) => (cellOf(seat, p) === cell ? [i] : []));
}

/** Where a pawn would end up with this roll, or null if the move is not allowed. */
export function destination(game: Game, seat: Seat, pawn: number, die: number): number | null {
  const from = game.pawns[seat][pawn];
  if (from === undefined || from === HOME) return null;
  if (from === YARD) return die === 6 ? 0 : null;
  const to = from + die;
  if (to > HOME) return null;
  for (let p = from + 1; p <= to; p++) {
    const cell = cellOf(seat, p);
    if (cell === null) break;
    if (!SAFE_CELLS.has(cell) && pawnsOn(game, other(seat), cell).length >= 2) return null;
  }
  return to;
}

/** The opposing pawn that would be sent back by landing here, if any. */
export function capturedAt(game: Game, seat: Seat, to: number): number | null {
  const cell = cellOf(seat, to);
  if (cell === null || SAFE_CELLS.has(cell)) return null;
  // A pair would have blocked the move, so at most one pawn is here.
  return pawnsOn(game, other(seat), cell)[0] ?? null;
}

/** Pawns the current player may move with the waiting roll. */
export function legalMoves(game: Game): number[] {
  if (game.phase !== 'move' || game.die === null) return [];
  const die = game.die;
  return [0, 1, 2, 3].filter((i) => destination(game, game.turn, i, die) !== null);
}

function endRoll(game: Game, again: boolean): void {
  game.die = null;
  game.phase = 'roll';
  if (!again) {
    game.turn = other(game.turn);
    game.sixes = 0;
  }
}

export function applyRoll(game: Game, die: number): GameEvent[] {
  if (game.phase !== 'roll') throw new Error('not waiting for a roll');
  const seat = game.turn;
  const events: GameEvent[] = [{ e: 'roll', seat, die }];
  game.sixes = die === 6 ? game.sixes + 1 : 0;
  if (game.sixes === 3) {
    events.push({ e: 'void', seat });
    endRoll(game, false);
    return events;
  }
  game.die = die;
  game.phase = 'move';
  if (legalMoves(game).length === 0) {
    events.push({ e: 'stuck', seat });
    endRoll(game, die === 6);
  }
  return events;
}

export function applyMove(game: Game, pawn: number): GameEvent[] {
  if (!legalMoves(game).includes(pawn)) throw new Error('illegal move');
  const seat = game.turn;
  const foe = other(seat);
  const die = game.die!;
  const from = game.pawns[seat][pawn];
  const to = destination(game, seat, pawn, die)!;
  game.pawns[seat][pawn] = to;

  const captured = capturedAt(game, seat, to);
  if (captured !== null) game.pawns[foe][captured] = YARD;

  const events: GameEvent[] = [{ e: 'move', seat, pawn, from, to, captured }];
  if (game.pawns[seat].every((p) => p === HOME)) {
    game.phase = 'over';
    game.die = null;
    game.winner = seat;
    events.push({ e: 'win', seat });
  } else {
    endRoll(game, die === 6 || captured !== null || to === HOME);
  }
  return events;
}
