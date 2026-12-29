import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DIE, FACES, faceUp, prepareThrows, throwDie } from '../client/dice.ts';

test('a thrown die always comes to rest flat in the tray, showing the number asked for', async () => {
  prepareThrows();
  await new Promise((done) => setTimeout(done, 400)); // some are taken from the ones made in advance
  for (const opposite of [false, true]) {
    for (let i = 0; i < 60; i++) {
      const value = 1 + (i % 6);
      const { ms, frames, knocks } = throwDie(value, opposite);
      const { at, turn } = frames.at(-1)!;
      const face = faceUp(turn);
      // It comes in from the player's own side.
      assert.equal(frames[0].at.x > 0, opposite);
      assert.equal(FACES[face], value);
      assert.ok(Math.abs(at.y - DIE / 2) < 1e-6);
      assert.ok(Math.hypot(at.x, at.z) < 0.6);
      assert.ok(ms > 0 && ms < 1700);
      assert.ok(knocks.every((k) => k.ms <= ms && k.force > 0 && k.force <= 1));
    }
  }
});
