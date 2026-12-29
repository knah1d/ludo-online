import { cellOf, HOME, LAST_TRACK, YARD, type Seat } from '../shared/rules.ts';

/** Column and row on the 15 x 15 board. Red's yard is top left, yellow's is bottom right. */
export type Spot = [col: number, row: number];

const line = (n: number, at: (i: number) => Spot): Spot[] => Array.from({ length: n }, (_, i) => at(i));

/** The 52 shared cells, clockwise from red's start square. */
export const TRACK: Spot[] = [
  ...line(5, (i) => [1 + i, 6]), ...line(6, (i) => [6, 5 - i]), [7, 0],
  ...line(6, (i) => [8, i]), ...line(6, (i) => [9 + i, 6]), [14, 7],
  ...line(6, (i) => [14 - i, 8]), ...line(6, (i) => [8, 9 + i]), [7, 14],
  ...line(6, (i) => [6, 14 - i]), ...line(6, (i) => [5 - i, 8]), [0, 7], [0, 6],
];

export const YARD_CENTRE: Record<Seat, Spot> = { 0: [2.5, 2.5], 1: [11.5, 11.5] };
/** The two unused yards hold the die: each player's tray is on their own near right. */
export const TRAY: Record<Seat, Spot> = { 0: [2.5, 11.5], 1: [11.5, 2.5] };

export function spotOf(seat: Seat, pawn: number, progress: number): Spot {
  if (progress === YARD) {
    const [c, r] = YARD_CENTRE[seat];
    return [c + (pawn % 2 ? 0.95 : -0.95), r + (pawn < 2 ? -0.95 : 0.95)];
  }
  if (progress === HOME) return [seat === 0 ? 5.98 : 8.02, 7 + (pawn - 1.5) * 0.56];
  if (progress > LAST_TRACK) return [seat === 0 ? progress - 50 : 64 - progress, 7];
  return TRACK[cellOf(seat, progress)!];
}

export interface Placement { col: number; row: number; size: number }

/** Final resting place of all eight pawns, making room where they share a square. */
export function layout(pawns: [number[], number[]]): [Placement[], Placement[]] {
  const groups = new Map<string, number>();
  const key = (seat: Seat, i: number): string | null => {
    const p = pawns[seat][i];
    return p === YARD || p === HOME ? null : String(spotOf(seat, i, p));
  };
  const seats: Seat[] = [0, 1];
  for (const seat of seats) for (let i = 0; i < 4; i++) {
    const k = key(seat, i);
    if (k) groups.set(k, (groups.get(k) ?? 0) + 1);
  }
  const used = new Map<string, number>();
  const place = (seat: Seat): Placement[] => pawns[seat].map((p, i) => {
    const [col, row] = spotOf(seat, i, p);
    const k = key(seat, i);
    const n = k ? groups.get(k)! : 1;
    if (n === 1) return { col, row, size: p === HOME ? 0.62 : 1 };
    const slot = used.get(k!) ?? 0;
    used.set(k!, slot + 1);
    // Boards are viewed from the side, so a row step reads as left/right on screen.
    const angle = Math.PI / 2 + (slot / n) * Math.PI * 2;
    return { col: col + Math.cos(angle) * 0.24, row: row + Math.sin(angle) * 0.24, size: n === 2 ? 0.76 : 0.62 };
  });
  return [place(0), place(1)];
}
