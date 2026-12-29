import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { DIE, FACES, faceUp, throwDie } from '../client/dice.ts';

test('a thrown die always comes to rest flat in the tray, showing the number asked for', () => {
  for (const near of [new Vector3(-1, 0, 0), new Vector3(1, 0, 0)]) {
    const right = new Vector3(0, 0, -near.x);
    for (let i = 0; i < 60; i++) {
      const value = 1 + (i % 6);
      const { ms, frames, knocks } = throwDie(value, near, right);
      const { at, turn } = frames.at(-1)!;
      const face = faceUp(turn);
      assert.equal(FACES[face], value);
      assert.ok(Math.abs(at.y - DIE / 2) < 1e-6);
      assert.ok(Math.hypot(at.x, at.z) < 0.6);
      assert.ok(ms > 0 && ms < 1700);
      assert.ok(knocks.every((k) => k.ms <= ms && k.force > 0 && k.force <= 1));
    }
  }
});
