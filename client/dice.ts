import { Quaternion, Vector3 } from 'three';

/** Box faces in three.js order (+x -x +y -y +z -z). Opposite faces add up to seven. */
export const FACES = [3, 4, 1, 6, 2, 5];
export const NORMALS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map((n) => new Vector3(...n));
export const DIE = 1.2;
/** Radius of the die's rounded corners. */
export const ROUND = 0.2;

/** A die's flight from the hand to rest, measured from the middle of the tray. */
export interface Throw {
  /** Length in ms. */
  ms: number;
  frames: { at: Vector3; turn: Quaternion }[];
  /** When the die strikes the board, and how hard, from 0 to 1. */
  knocks: { ms: number; force: number }[];
}

const UP = new Vector3(0, 1, 0);
const STEP = 1 / 720;
/** Steps between recorded frames. */
const KEEP = 6;
const GRAVITY = 92;
const FRICTION = 0.42;
const BOUNCE = 0.46;
/** One over the moment of inertia of a cube of mass 1. */
const SPIN = 6 / DIE ** 2;
/** How long the hand takes to bring the die up to speed. */
const SWING = 0.1;
const CORNERS = [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => new Vector3(x, y, z).multiplyScalar(DIE / 2 - ROUND))));

const between = (a: number, b: number) => a + Math.random() * (b - a);

/** The face that points up, as an index into NORMALS. */
export function faceUp(turn: Quaternion): number {
  const heights = NORMALS.map((n) => n.clone().applyQuaternion(turn).y);
  return heights.indexOf(Math.max(...heights));
}

/** Throw a die along a direction and let it fall, bounce and roll until it lies flat. */
function tumble(along: Vector3): Throw | null {
  const at = new Vector3(0, between(2.8, 3.6), 0);
  const speed = along.clone().multiplyScalar(between(8, 11)).setY(between(-2, 4));
  const turn = new Quaternion().random();
  // Mostly rolling forwards, as it would off the fingers, with some sideways spin.
  const spin = new Vector3().crossVectors(UP, along).multiplyScalar(between(12, 22))
    .add(new Vector3(between(-5, 5), between(-7, 7), between(-5, 5)));
  const out: Throw = { ms: 0, frames: [], knocks: [] };
  const rotate = (q: Quaternion, by: Vector3, time: number) => {
    const angle = by.length() * time;
    return angle ? q.premultiply(new Quaternion().setFromAxisAngle(by.clone().normalize(), angle)) : q;
  };
  for (let t = 0; t < SWING; t += STEP * KEEP) {
    // Distance still to go when speeding up evenly from a standstill.
    const behind = -(SWING - (t * t) / SWING) / 2;
    out.frames.push({ at: at.clone().addScaledVector(speed, behind), turn: rotate(turn.clone(), spin, behind) });
  }

  const arm = new Vector3();
  const slip = new Vector3();
  const push = (impulse: Vector3) => {
    speed.add(impulse);
    spin.addScaledVector(slip.crossVectors(arm, impulse), SPIN);
  };
  let quiet = 0;
  let lastKnock = -1;
  const start = out.frames.length * STEP * KEEP;
  for (let i = 0; i < 1.6 / STEP; i++) {
    if (i % KEEP === 0) out.frames.push({ at: at.clone(), turn: turn.clone() });
    speed.y -= GRAVITY * STEP;
    at.addScaledVector(speed, STEP);
    rotate(turn, spin, STEP);

    let sunk = 0;
    let force = 0;
    const touching = CORNERS.map((c) => c.clone().applyQuaternion(turn)).filter((c) => at.y + c.y < ROUND);
    for (const corner of touching) sunk = Math.max(sunk, ROUND - at.y - corner.y);
    for (let pass = 0; pass < 4; pass++) for (const corner of touching) {
      arm.copy(corner).setY(corner.y - ROUND);
      const point = spin.clone().cross(arm).add(speed);
      if (point.y >= 0) continue;
      const reach = arm.x ** 2 + arm.z ** 2;
      const bounce = pass === 0 && point.y < -3 ? BOUNCE : 0;
      const lift = (-point.y * (1 + bounce)) / (1 + SPIN * reach);
      force = Math.max(force, -point.y);
      push(new Vector3(0, lift, 0));
      const drag = new Vector3(point.x, 0, point.z);
      const slide = drag.length();
      if (slide > 1e-5) push(drag.multiplyScalar(-Math.min(FRICTION * lift, slide / (1 + SPIN * arm.lengthSq())) / slide));
    }
    at.y += sunk;

    const now = start + i * STEP;
    if (force > 3 && now - lastKnock > 0.035) {
      lastKnock = now;
      out.knocks.push({ ms: now * 1000, force: Math.min(1, force / 26) });
    }
    const flat = NORMALS[faceUp(turn)].clone().applyQuaternion(turn).y > 0.9995;
    quiet = flat && speed.length() < 0.6 && spin.length() < 0.6 ? quiet + STEP : 0;
    if (quiet > 0.03) {
      // Take out the last sliver of tilt.
      const end = turn.clone().premultiply(new Quaternion().setFromUnitVectors(NORMALS[faceUp(turn)].clone().applyQuaternion(turn), UP));
      out.frames.push({ at: at.clone().setY(DIE / 2), turn: end });
      out.ms = (out.frames.length - 1) * STEP * KEEP * 1000;
      for (const frame of out.frames) frame.at.sub(new Vector3(at.x, 0, at.z));
      return out;
    }
  }
  return null;
}

/** The board's wooden rim starts this far from the tray's middle, and stands this high. */
const RIM = { from: 3, top: 0.27 };

/** Whether the die passes over the rim without cutting through it, and first lands inside. */
function clears(t: Throw, sides: Vector3[]): boolean {
  const corner = new Vector3();
  return t.frames.every(({ at, turn }) => CORNERS.every((c) => {
    corner.copy(c).applyQuaternion(turn).add(at);
    return corner.y - ROUND > RIM.top || sides.every((side) => corner.dot(side) + ROUND < RIM.from);
  }));
}

/**
 * A natural throw that shows the given number, from a player who sits on the `near` side with the tray at their right.
 * The fall is simulated first, whatever it lands on. Then the die is turned inside it so that the right face ends on top.
 */
export function throwDie(value: number, near: Vector3, right: Vector3): Throw {
  let best: Throw | null = null;
  for (let tries = 0; tries < 80 || !best; tries++) {
    const angle = between(0.1, 0.6);
    const next = tumble(near.clone().multiplyScalar(-Math.cos(angle)).addScaledVector(right, -Math.sin(angle)));
    if (!next) continue;
    // Nobody hits the exact middle.
    const rest = near.clone().multiplyScalar(between(-0.45, 0.2)).addScaledVector(right, between(-0.35, 0.35));
    for (const frame of next.frames) frame.at.add(rest);
    best = next;
    if (next.knocks.length > 2 && next.ms > 750 && next.ms < 1250 && clears(next, [near, right])) break;
  }
  const top = NORMALS[faceUp(best.frames.at(-1)!.turn)];
  const swap = new Quaternion().setFromUnitVectors(NORMALS[FACES.indexOf(value)], top);
  for (const frame of best.frames) frame.turn.multiply(swap);
  return best;
}
