import {
  BoxGeometry, CircleGeometry, CylinderGeometry, type BufferGeometry, DirectionalLight, Group, HemisphereLight, LatheGeometry, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, PCFSoftShadowMap, PerspectiveCamera, PlaneGeometry, PMREMGenerator, Quaternion, RingGeometry,
  Scene, SRGBColorSpace, Vector2, Vector3, WebGLRenderer, Color,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { newGame, other, YARD, type GameEvent, type Seat } from '../shared/rules.ts';
import { layout, spotOf, TRAY, type Placement, type Spot } from './board.ts';
import { boardTexture, clothTexture, COLOURS, pipTexture, woodTexture } from './textures.ts';

/** Where a pawn could go: every square it passes, ending where it lands. */
export interface Route { pawn: number; path: Spot[]; captures: boolean }
export interface Insets { top: number; right: number; bottom: number; left: number }
type Pawns = [number[], number[]];
type Move = Extract<GameEvent, { e: 'move' }>;

const DIE = 1.25;
const NIGHT = '#171a3d';
/** Box faces in three.js order (+x -x +y -y +z -z). Opposite faces add up to seven. */
const FACES = [3, 4, 1, 6, 2, 5];
const NORMALS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map((n) => new Vector3(...n));
const UP = new Vector3(0, 1, 0);

const at = ([col, row]: Spot, y = 0) => new Vector3(col - 7, y, row - 7);
const ease = (t: number) => 1 - (1 - t) ** 3;

export class Table {
  onPawn: (pawn: number) => void = () => {};
  onDie: () => void = () => {};
  /** Called on every hop, landing and capture, so sounds match what is on screen. */
  onBeat: (beat: 'hop' | 'capture' | 'home' | 'knock') => void = () => {};
  /** Called after the camera moves, so page elements can follow the pawns. */
  onView: () => void = () => {};

  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(30, 1, 1, 200);
  private readonly board = new Group();
  private readonly pawns: [Group[], Group[]] = [[], []];
  private readonly rings: Mesh[] = [];
  /** Dots along each possible route, and a marker where it lands. */
  private readonly steps: Mesh[] = [];
  private readonly landings: Mesh[] = [];
  private readonly targets: Mesh[] = [];
  private readonly die: Mesh;
  private readonly dieRing: Mesh;
  private readonly tweens = new Set<{ start: number; ms: number; step(t: number): void; done(): void }>();
  private insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  private state: Pawns = newGame(0).pawns;
  private seat: Seat = 0;
  private dieSeat: Seat = 0;
  private movable: number[] = [];
  private frame = 0;
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)');

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas: canvas, antialias: true, powerPreference: 'low-power' });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFSoftShadowMap;
    this.scene.background = new Color(NIGHT);
    const pmrem = new PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.3;
    pmrem.dispose();

    this.scene.add(new HemisphereLight('#fff4e0', '#4a4a80', 0.95));
    const sun = new DirectionalLight('#ffeed2', 1.75);
    sun.position.set(-9, 18, 5);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -13, right: 13, top: 13, bottom: -13, near: 4, far: 40 });
    sun.shadow.radius = 4;
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.03;
    this.scene.add(sun, this.board);

    const flat = (size: number, map: MeshStandardMaterial, y: number) => {
      const mesh = new Mesh(new PlaneGeometry(size, size).rotateX(-Math.PI / 2), map);
      mesh.position.y = y;
      mesh.receiveShadow = true;
      return mesh;
    };
    this.scene.add(flat(56, new MeshStandardMaterial({ map: clothTexture(56), roughness: 1, transparent: true }), -0.62));
    this.board.add(flat(15, new MeshStandardMaterial({ map: boardTexture(), roughness: 0.55 }), 0));

    const wood = new MeshStandardMaterial({ map: woodTexture(), roughness: 0.45 });
    const base = new Mesh(new BoxGeometry(16.1, 0.56, 16.1), wood);
    base.position.y = -0.3;
    base.castShadow = base.receiveShadow = true;
    this.board.add(base);
    for (let i = 0; i < 4; i++) {
      const rail = new Mesh(new RoundedBoxGeometry(16.3, 0.62, 0.62, 3, 0.14), wood);
      const side = new Group();
      rail.position.set(0, 0.02, 7.83);
      rail.castShadow = rail.receiveShadow = true;
      side.rotation.y = (i * Math.PI) / 2;
      side.add(rail);
      this.board.add(side);
    }

    const profile = [
      [0, 0], [0.36, 0], [0.38, 0.05], [0.36, 0.13], [0.28, 0.19], [0.2, 0.3], [0.145, 0.52], [0.135, 0.66],
      [0.21, 0.71], [0.21, 0.76], [0.13, 0.8], [0.2, 0.87], [0.245, 0.98], [0.23, 1.1], [0.15, 1.2], [0, 1.24],
    ].map(([x, y]) => new Vector2(x, y));
    const shape = new LatheGeometry(profile, 28);
    const ringShape = new RingGeometry(0.42, 0.56, 36).rotateX(-Math.PI / 2);
    const seats: [Seat, string][] = [[0, COLOURS.red], [1, COLOURS.yellow]];
    for (const [seat, colour] of seats) {
      const paint = new MeshStandardMaterial({ color: colour, roughness: 0.28 });
      for (let i = 0; i < 4; i++) {
        const body = new Mesh(shape, paint);
        body.castShadow = true;
        const pawn = new Group();
        pawn.add(body);
        this.pawns[seat].push(pawn);
        this.board.add(pawn);
      }
    }
    for (let i = 0; i < 4; i++) {
      const ring = new Mesh(ringShape, new MeshBasicMaterial({ color: COLOURS.ink, transparent: true }));
      ring.visible = false;
      this.rings.push(ring);
      this.board.add(ring);
    }

    const flatMark = (shape: BufferGeometry, opacity: number, list: Mesh[], count: number) => {
      const paint = new MeshBasicMaterial({ color: COLOURS.ink, transparent: true, opacity });
      for (let i = 0; i < count; i++) {
        const mark = new Mesh(shape, paint);
        mark.visible = false;
        list.push(mark);
        this.board.add(mark);
      }
    };
    flatMark(new CircleGeometry(0.13, 16).rotateX(-Math.PI / 2), 0.55, this.steps, 24);
    flatMark(new CircleGeometry(0.24, 28).rotateX(-Math.PI / 2), 0.8, this.landings, 4);
    // A capture is a cross-hair around the pawn that would be sent back.
    const arc = (i: number) => new RingGeometry(0.4, 0.58, 10, 1, (i * Math.PI) / 2 + 0.3, Math.PI / 2 - 0.6).rotateX(-Math.PI / 2);
    flatMark(mergeGeometries([0, 1, 2, 3].map(arc)), 1, this.targets, 4);

    this.die = new Mesh(
      new RoundedBoxGeometry(DIE, DIE, DIE, 4, 0.2),
      FACES.map((n) => new MeshStandardMaterial({ map: pipTexture(n), roughness: 0.3 })),
    );
    this.die.castShadow = true;
    this.dieRing = new Mesh(new CylinderGeometry(1.5, 1.5, 0.03, 48), new MeshBasicMaterial({ color: COLOURS.yellow, transparent: true }));
    this.dieRing.visible = false;
    this.board.add(this.die, this.dieRing);
    this.restDie(6);

    canvas.addEventListener('click', (ev) => this.pick(ev.clientX, ev.clientY));
    addEventListener('resize', () => this.resize());
    // Animation frames stop in a hidden tab. Finish at once so the match can't fall behind.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.finishTweens();
      else this.wake();
    });
    this.setSeat(0);
    this.snap(this.state, 0);
    this.resize();
  }

  /** Turn the board so this player's yard is at the near left. */
  setSeat(seat: Seat): void {
    this.seat = seat;
    this.board.rotation.y = seat === 0 ? Math.PI / 2 : -Math.PI / 2;
    this.board.updateMatrixWorld(true);
    this.wake();
  }

  /** Screen edges covered by page elements. The board is fitted into what is left. */
  setInsets(insets: Insets): void {
    this.insets = insets;
    this.resize();
  }

  /** Jump straight to a position, with no animation. */
  snap(pawns: Pawns, turn: Seat): void {
    this.finishTweens();
    this.state = structuredClone(pawns);
    const spots = layout(this.state);
    for (const seat of [0, 1] as Seat[]) this.pawns[seat].forEach((pawn, i) => this.put(pawn, spots[seat][i]));
    this.dieSeat = turn;
    this.die.position.copy(at(TRAY[turn], DIE / 2));
    this.wake();
  }

  highlight(routes: Route[], die: boolean): void {
    const pawns = routes.map((r) => r.pawn);
    this.movable = pawns;
    const show = (mark: Mesh, spot: Spot, y: number) => {
      mark.position.copy(at(spot, y));
      mark.visible = true;
    };
    for (const mark of [...this.steps, ...this.landings, ...this.targets]) mark.visible = false;
    const dots = this.steps.values();
    routes.forEach(({ path, captures }, i) => {
      for (const spot of path.slice(0, -1)) show(dots.next().value!, spot, 0.015);
      show((captures ? this.targets : this.landings)[i], path.at(-1)!, 0.02);
    });
    this.rings.forEach((ring, i) => {
      ring.visible = pawns.includes(i);
      if (!ring.visible) return;
      const pawn = this.pawns[this.seat][i];
      ring.position.copy(pawn.position).setY(0.03);
      ring.scale.setScalar(pawn.scale.x);
    });
    this.dieRing.visible = die;
    this.dieRing.position.copy(at(TRAY[this.seat], 0.02));
    for (const pawn of this.pawns[this.seat]) pawn.position.y = 0;
    this.wake();
  }

  async passDie(seat: Seat): Promise<void> {
    if (seat === this.dieSeat) return;
    const from = at(TRAY[this.dieSeat], DIE / 2);
    const to = at(TRAY[seat], DIE / 2);
    this.dieSeat = seat;
    await this.tween(380, (t) => {
      this.die.position.lerpVectors(from, to, ease(t));
      this.die.position.y += Math.sin(t * Math.PI) * 2.2;
    });
  }

  async roll(seat: Seat, value: number): Promise<void> {
    await this.passDie(seat);
    const rest = at(TRAY[seat], DIE / 2);
    const face = NORMALS[FACES.indexOf(value)];
    const yaw = new Quaternion().setFromAxisAngle(UP, (Math.random() - 0.5) * 1.1 + Math.PI / 2);
    const final = yaw.multiply(new Quaternion().setFromUnitVectors(face, UP));
    const axis = new Vector3(Math.random() - 0.5, 0.3, Math.random() - 0.5).normalize();
    const spin = new Quaternion();
    let bounces = 0;
    this.onBeat('knock');
    await this.tween(900, (t) => {
      // Three arcs, each lower than the last.
      const [from, to, height] = t < 0.5 ? [0, 0.5, 3.4] : t < 0.8 ? [0.5, 0.8, 1.1] : [0.8, 1, 0.3];
      const arc = (t - from) / (to - from);
      const bounce = t < 0.5 ? 0 : t < 0.8 ? 1 : 2;
      if (bounce > bounces) { bounces = bounce; this.onBeat('knock'); }
      this.die.position.copy(rest);
      this.die.position.x += Math.sin(t * Math.PI) * 0.5;
      this.die.position.y += 4 * arc * (1 - arc) * height;
      spin.setFromAxisAngle(axis, (1 - ease(t)) * Math.PI * 7);
      this.die.quaternion.copy(spin).multiply(final);
    });
    await this.tween(260, () => {});
  }

  async move(ev: Move): Promise<void> {
    const pawn = this.pawns[ev.seat][ev.pawn];
    const start = pawn.position.clone().setY(0);
    const size = pawn.scale.x;
    const stops = ev.from === YARD
      ? [at(spotOf(ev.seat, ev.pawn, 0))]
      : Array.from({ length: ev.to - ev.from }, (_, i) => at(spotOf(ev.seat, ev.pawn, ev.from + 1 + i)));
    let from = start;
    for (const [i, to] of stops.entries()) {
      const height = ev.from === YARD ? 1.6 : 0.55;
      await this.tween(ev.from === YARD ? 340 : 165, (t) => {
        pawn.position.lerpVectors(from, to, t);
        pawn.position.y = Math.sin(t * Math.PI) * height;
        pawn.scale.setScalar(size + (1 - size) * Math.min(1, i + t));
      });
      this.onBeat('hop');
      from = to;
    }

    this.state[ev.seat][ev.pawn] = ev.to;
    if (ev.captured !== null) {
      const foe = other(ev.seat);
      const hit = this.pawns[foe][ev.captured];
      const away = hit.position.clone();
      const back = at(spotOf(foe, ev.captured, YARD));
      this.state[foe][ev.captured] = YARD;
      this.onBeat('capture');
      await this.tween(620, (t) => {
        hit.position.lerpVectors(away, back, ease(t));
        hit.position.y = Math.sin(t * Math.PI) * 3;
        hit.rotation.x = t * Math.PI * 2;
      });
      hit.rotation.x = 0;
    }
    if (ev.to === 56) this.onBeat('home');
    await this.settle();
  }

  /** Where a pawn's head is on the page, in CSS pixels. */
  pawnOnScreen(pawn: number): { x: number; y: number } {
    const p = this.pawns[this.seat][pawn];
    return this.project(p.position.clone().setY(0.55 * p.scale.x));
  }

  private put(pawn: Group, spot: Placement): void {
    pawn.position.copy(at([spot.col, spot.row]));
    pawn.scale.setScalar(spot.size);
    pawn.rotation.set(0, 0, 0);
  }

  /** Slide pawns that share a square apart, and back together when they no longer do. */
  private async settle(): Promise<void> {
    const spots = layout(this.state);
    const shifts = ([0, 1] as Seat[]).flatMap((seat) => this.pawns[seat].flatMap((pawn, i) => {
      const spot = spots[seat][i];
      const to = at([spot.col, spot.row]);
      const moved = pawn.position.distanceTo(to) > 0.001 || Math.abs(pawn.scale.x - spot.size) > 0.001;
      return moved ? [{ pawn, to, spot, from: pawn.position.clone(), size: pawn.scale.x }] : [];
    }));
    if (!shifts.length) return;
    await this.tween(140, (t) => {
      for (const s of shifts) {
        s.pawn.position.lerpVectors(s.from, s.to, t);
        s.pawn.scale.setScalar(s.size + (s.spot.size - s.size) * t);
      }
    });
  }

  private restDie(value: number): void {
    this.die.quaternion.setFromUnitVectors(NORMALS[FACES.indexOf(value)], UP);
  }

  private project(point: Vector3): { x: number; y: number } {
    const v = this.board.localToWorld(point).project(this.camera);
    return { x: ((v.x + 1) / 2) * innerWidth, y: ((1 - v.y) / 2) * innerHeight };
  }

  private pick(x: number, y: number): void {
    const gap = (p: { x: number; y: number }) => Math.hypot(p.x - x, p.y - y);
    if (this.dieRing.visible) {
      const centre = this.project(at(TRAY[this.seat], 0.3));
      const edge = this.project(at(TRAY[this.seat], 0.3).add(new Vector3(0, 0, 2.2)));
      if (gap(centre) <= Math.hypot(edge.x - centre.x, edge.y - centre.y)) this.onDie();
      return;
    }
    const near = this.movable.map((i) => ({ i, d: gap(this.pawnOnScreen(i)) })).sort((a, b) => a.d - b.d)[0];
    if (near && near.d < 44) this.onPawn(near.i);
  }

  private resize(): void {
    const w = innerWidth;
    const h = innerHeight;
    this.renderer.setSize(w, h, false);
    const { top, right, bottom, left } = this.insets;
    const room = { w: Math.max(80, w - left - right), h: Math.max(80, h - top - bottom) };
    this.camera.aspect = w / h;
    this.camera.clearViewOffset();

    // Steeper on tall screens, where the board is limited by width anyway.
    const tilt = room.h > room.w ? 1.12 : 0.95;
    const corners = [-8.2, 8.2].flatMap((x) => [-8.2, 8.2].flatMap((z) => [new Vector3(x, 0.3, z), new Vector3(x, -0.6, z)]));
    const box = (distance: number) => {
      this.camera.position.set(0, Math.sin(tilt) * distance, Math.cos(tilt) * distance);
      this.camera.lookAt(0, 0, 0);
      this.camera.updateMatrixWorld();
      this.camera.updateProjectionMatrix();
      const seen = corners.map((c) => c.clone().project(this.camera));
      const xs = seen.map((v) => ((v.x + 1) / 2) * w);
      const ys = seen.map((v) => ((1 - v.y) / 2) * h);
      return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    };
    let near = 16;
    let far = 190;
    for (let i = 0; i < 24; i++) {
      const mid = (near + far) / 2;
      const b = box(mid);
      if (b.x1 - b.x0 > room.w || b.y1 - b.y0 > room.h) near = mid;
      else far = mid;
    }
    const b = box(far);
    const dx = left + room.w / 2 - (b.x0 + b.x1) / 2;
    const dy = top + room.h / 2 - (b.y0 + b.y1) / 2;
    this.camera.setViewOffset(w, h, -dx, -dy, w, h);
    this.wake();
    this.onView();
  }

  private tween(ms: number, step: (t: number) => void): Promise<void> {
    if (document.hidden) { step(1); return Promise.resolve(); }
    return new Promise((done) => {
      this.tweens.add({ start: performance.now(), ms: this.calm.matches ? ms * 0.15 : ms, step, done });
      this.wake();
    });
  }

  private finishTweens(): void {
    for (const t of this.tweens) { t.step(1); t.done(); }
    this.tweens.clear();
  }

  /** Draw a frame, and keep drawing only while something is moving. */
  private wake(): void {
    this.frame ||= requestAnimationFrame((now) => {
      this.frame = 0;
      for (const t of this.tweens) {
        const k = Math.min(1, Math.max(0, (now - t.start) / t.ms));
        t.step(k);
        if (k === 1) { this.tweens.delete(t); t.done(); }
      }
      const waiting = this.movable.length > 0 || this.dieRing.visible;
      if (waiting && !this.calm.matches) {
        const beat = (Math.sin(now / 190) + 1) / 2;
        for (const i of this.movable) this.pawns[this.seat][i].position.y = beat * 0.22;
        for (const ring of this.rings) (ring.material as MeshBasicMaterial).opacity = 0.45 + beat * 0.55;
        (this.dieRing.material as MeshBasicMaterial).opacity = 0.45 + beat * 0.55;
      }
      this.renderer.render(this.scene, this.camera);
      if (this.tweens.size || (waiting && !this.calm.matches)) this.wake();
    });
  }
}
