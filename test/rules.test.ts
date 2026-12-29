import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyMove, applyRoll, cellOf, destination, HOME, legalMoves, newGame, SAFE_CELLS, YARD,
  type Game, type Seat,
} from '../shared/rules.ts';

function game(red: number[], yellow: number[], turn: Seat = 0): Game {
  return { ...newGame(turn), pawns: [red, yellow] };
}
const Y = YARD;

test('only a six leaves the yard', () => {
  for (const die of [1, 2, 3, 4, 5]) {
    const g = newGame(0);
    assert.deepEqual(applyRoll(g, die).map((e) => e.e), ['roll', 'stuck']);
    assert.equal(g.turn, 1);
  }
  const g = newGame(0);
  applyRoll(g, 6);
  assert.deepEqual(legalMoves(g), [0, 1, 2, 3]);
  applyMove(g, 2);
  assert.deepEqual(g.pawns[0], [Y, Y, 0, Y]);
});

test('a six gives another roll, an ordinary move does not', () => {
  const g = game([5, Y, Y, Y], [Y, Y, Y, Y]);
  applyRoll(g, 6);
  applyMove(g, 0);
  assert.deepEqual([g.turn, g.phase], [0, 'roll']);
  applyRoll(g, 2);
  applyMove(g, 0);
  assert.deepEqual([g.turn, g.phase], [1, 'roll']);
});

test('the third six in a row is void and passes the turn', () => {
  const g = game([5, Y, Y, Y], [Y, Y, Y, Y]);
  for (let i = 0; i < 2; i++) { applyRoll(g, 6); applyMove(g, 0); }
  assert.deepEqual(applyRoll(g, 6).map((e) => e.e), ['roll', 'void']);
  assert.equal(g.pawns[0][0], 17);
  assert.deepEqual([g.turn, g.sixes], [1, 0]);
});

test('sixes must be consecutive to count', () => {
  const g = game([5, Y, Y, Y], [24, Y, Y, Y]); // yellow stands on cell 50
  g.pawns[1][0] = 45; // cell 19
  applyRoll(g, 6); applyMove(g, 0); // 11
  applyRoll(g, 6); applyMove(g, 0); // 17
  applyRoll(g, 2); applyMove(g, 0); // captures on 19, rolls again
  assert.equal(g.turn, 0);
  assert.equal(g.sixes, 0);
});

test('landing on a single opposing pawn captures it and gives another roll', () => {
  const g = game([3, Y, Y, Y], [31, Y, Y, Y]); // yellow 31 -> cell 5
  assert.equal(cellOf(1, 31), 5);
  applyRoll(g, 2);
  const [move] = applyMove(g, 0);
  assert.equal(move.e === 'move' && move.captured, 0);
  assert.equal(g.pawns[1][0], YARD);
  assert.deepEqual([g.turn, g.phase], [0, 'roll']);
});

test('no capture on star or start squares', () => {
  for (const cell of [8, 26]) {
    const yellow = (cell - 26 + 52) % 52;
    const g = game([cell - 2, Y, Y, Y], [yellow, Y, Y, Y]);
    applyRoll(g, 2);
    applyMove(g, 0);
    assert.equal(g.pawns[1][0], yellow);
    assert.equal(g.turn, 1);
  }
});

test('a pair blocks landing and passing, but not its own side', () => {
  const g = game([3, Y, Y, Y], [31, 31, Y, Y]); // pair on cell 5
  assert.equal(destination(g, 0, 0, 1), 4);
  for (const die of [2, 3, 4, 5, 6]) assert.equal(destination(g, 0, 0, die), null);
  g.pawns[1][2] = 30;
  assert.equal(destination(g, 1, 2, 3), 33);
});

test('a pair on a safe square does not block', () => {
  const g = game([6, Y, Y, Y], [34, 34, Y, Y]); // pair on star cell 8
  assert.equal(destination(g, 0, 0, 2), 8);
  assert.equal(destination(g, 0, 0, 4), 10);
});

test('a pair on the start square cannot lock pawns in the yard', () => {
  const g = game([Y, Y, Y, Y], [26, 26, Y, Y]);
  assert.equal(destination(g, 0, 0, 6), 0);
});

test('home needs the exact roll and gives another roll', () => {
  const g = game([53, Y, Y, Y], [Y, Y, Y, Y]);
  assert.equal(destination(g, 0, 0, 4), null);
  applyRoll(g, 3);
  applyMove(g, 0);
  assert.equal(g.pawns[0][0], HOME);
  assert.deepEqual([g.turn, g.phase], [0, 'roll']);
});

test('a six that no pawn can use still gives another roll', () => {
  const g = game([53, HOME, HOME, HOME], [Y, Y, Y, Y]);
  assert.deepEqual(applyRoll(g, 6).map((e) => e.e), ['roll', 'stuck']);
  assert.equal(g.turn, 0);
});

test('fourth pawn home wins', () => {
  const g = game([55, HOME, HOME, HOME], [Y, Y, Y, Y]);
  applyRoll(g, 1);
  assert.deepEqual(applyMove(g, 0).map((e) => e.e), ['move', 'win']);
  assert.deepEqual([g.phase, g.winner], ['over', 0]);
  assert.throws(() => applyRoll(g, 1));
});

test('illegal moves are rejected', () => {
  const g = newGame(0);
  assert.throws(() => applyMove(g, 0));
  applyRoll(g, 6);
  assert.throws(() => applyMove(g, 4));
  assert.throws(() => applyRoll(g, 6));
});

test('5000 random games all finish with a sound board', () => {
  const wins = [0, 0];
  for (let n = 0; n < 5000; n++) {
    const g = newGame((n % 2) as Seat);
    let rolls = 0;
    while (g.phase !== 'over') {
      assert.ok(++rolls < 5000, 'game got stuck');
      applyRoll(g, 1 + Math.floor(Math.random() * 6));
      const moves = legalMoves(g);
      if (moves.length) applyMove(g, moves[Math.floor(Math.random() * moves.length)]);
      const reds = g.pawns[0].map((p) => cellOf(0, p));
      for (const p of g.pawns[1]) {
        const cell = cellOf(1, p);
        assert.ok(cell === null || SAFE_CELLS.has(cell) || !reds.includes(cell), 'both colours on an unsafe square');
      }
    }
    wins[g.winner!]++;
  }
  assert.ok(Math.min(...wins) > 2200, `lopsided results: ${wins}`);
});
