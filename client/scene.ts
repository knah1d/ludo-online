import {
  BackSide, BoxGeometry, CircleGeometry, Color, ExtrudeGeometry, Group, HemisphereLight, LatheGeometry, Mesh, MeshBasicMaterial, MeshPhysicalMaterial,
  MeshStandardMaterial, NeutralToneMapping, PCFShadowMap, PerspectiveCamera, PlaneGeometry, PMREMGenerator, Quaternion, RepeatWrapping,
  RingGeometry, Scene, Shape, SphereGeometry, SRGBColorSpace, TextureLoader, Vector2, Vector3, WebGLRenderer,
  type BufferGeometry, type Texture,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { HOME, newGame, other, YARD, type GameEvent, type Seat } from '../shared/rules.ts';
import frameColour from './assets/frame.webp';
import frameNormal from './assets/frame-normal.webp';
import tableColour from './assets/table.webp';
import tableNormal from './assets/table-normal.webp';
import { layout, spotOf, TRAY, type Placement, type Spot } from './board.ts';
import { Candle } from './candle.ts';
import { boardTexture, cardBump, contactTexture, pipTexture, underTexture } from './textures.ts';

/** Where a pawn could go: every square it passes, ending where it lands. */
export interface Route { pawn: number; path: Spot[]; captures: boolean }
export interface Insets { top: number; right: number; bottom: number; left: number }
/** The menus look across the table. The match looks down on it, from your chair. */
export type View = 'menu' | 'match';
type Pawns = [number[], number[]];
type Move = Extract<GameEvent, { e: 'move' }>;
/** Everything that decides what the camera sees. */
interface Pose { tilt: number; turn: number; distance: number; dx: number; dy: number; candle: Vector3; size: number }

const DIE = 1.2;
const PAWN_COLOURS: Record<Seat, string> = { 0: '#b5171d', 1: '#f7c02a' };
const MARK = '#2b150b';
const TABLE_Y = -0.62;
/** Half the width of the board with its frame. */
const EDGE = 8.27;
/** Box faces in three.js order (+x -x +y -y +z -z). Opposite faces add up to seven. */
const FACES = [3, 4, 1, 6, 2, 5];
const NORMALS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map((n) => new Vector3(...n));
const UP = new Vector3(0, 1, 0);
/** A resting table needs no more than this for a flickering flame. */
const IDLE_FRAME_MS = 1000 / 30;

const at = ([col, row]: Spot, y = 0) => new Vector3(col - 7, y, row - 7);
const ease = (t: number) => 1 - (1 - t) ** 3;
const glide = (t: number) => t * t * (3 - 2 * t);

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
  private readonly candle = new Candle();
  private readonly board = new Group();
  private readonly pawns: [Group[], Group[]] = [[], []];
  /** Soft shadows that stay on the board while their piece is in the air. */
  private readonly contacts: { piece: Group | Mesh; blot: Mesh<PlaneGeometry, MeshBasicMaterial>; rest: number }[] = [];
  private readonly rings: Mesh[] = [];
  /** Dots along each possible route, and a marker where it lands. */
  private readonly steps: Mesh[] = [];
  private readonly landings: Mesh[] = [];
  private readonly targets: Mesh[] = [];
  private readonly die: Mesh;
  private readonly dieRing: Mesh;
  private readonly tweens = new Set<{ start: number; ms: number; step(t: number): void; done(): void }>();
  private view: View = 'menu';
  private insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  private pose: Pose | null = null;
  private poseMove: { from: Pose; to: Pose; start: number; ms: number } | null = null;
  private state: Pawns = newGame(0).pawns;
  private seat: Seat = 0;
  private dieSeat: Seat = 0;
  private movable: number[] = [];
  private frame = 0;
  private drawn = 0;
  private stale = true;
  private readonly timings: number[] = [];
  private slow = 0;
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)');

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'low-power' });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false; // only when a piece moves
    this.scene.background = new Color('#0a0503');

    this.lightRoom();
    this.scene.add(this.board, this.candle);
    void this.layTable(canvas);

    const card = new Mesh(new PlaneGeometry(15, 15).rotateX(-Math.PI / 2), new MeshPhysicalMaterial({
      map: boardTexture(Math.min(innerWidth, innerHeight) * devicePixelRatio > 900 ? 128 : 96),
      bumpMap: cardBump(), bumpScale: 0.5, roughness: 0.6, clearcoat: 0.18, clearcoatRoughness: 0.45,
    }));
    card.receiveShadow = true;
    this.board.add(card);

    const profile = [[0, 0], [0.35, 0], [0.385, 0.03], [0.385, 0.1], [0.34, 0.16], [0.26, 0.21], [0.2, 0.3], [0.155, 0.45], [0.13, 0.62],
      [0.135, 0.68], [0.215, 0.71], [0.225, 0.745], [0.2, 0.775], [0.135, 0.795]].map(([x, y]) => new Vector2(x, y));
    for (let a = -1.05; a <= Math.PI / 2 + 0.01; a += 0.13) profile.push(new Vector2(Math.max(0, Math.cos(a) * 0.235), 0.995 + Math.sin(a) * 0.235));
    const shape = new LatheGeometry(profile, 32);
    const blot = contactTexture();
    const ground = (piece: Group | Mesh, size: number, rest: number) => {
      const mark = new Mesh(new PlaneGeometry(size, size).rotateX(-Math.PI / 2), new MeshBasicMaterial({ map: blot, transparent: true, depthWrite: false }));
      this.contacts.push({ piece, blot: mark, rest });
      this.board.add(mark);
    };
    for (const seat of [0, 1] as Seat[]) {
      const paint = new MeshPhysicalMaterial({ color: PAWN_COLOURS[seat], roughness: 0.36, clearcoat: 0.8, clearcoatRoughness: 0.18 });
      for (let i = 0; i < 4; i++) {
        const body = new Mesh(shape, paint);
        body.castShadow = body.receiveShadow = true;
        const pawn = new Group();
        pawn.add(body);
        this.pawns[seat].push(pawn);
        this.board.add(pawn);
        ground(pawn, 1.25, 0);
      }
    }
    const ringShape = new RingGeometry(0.44, 0.58, 40).rotateX(-Math.PI / 2);
    for (let i = 0; i < 4; i++) {
      const ring = new Mesh(ringShape, new MeshBasicMaterial({ color: MARK, transparent: true }));
      ring.visible = false;
      this.rings.push(ring);
      this.board.add(ring);
    }

    const flatMark = (form: BufferGeometry, opacity: number, list: Mesh[], count: number) => {
      const paint = new MeshBasicMaterial({ color: MARK, transparent: true, opacity });
      for (let i = 0; i < count; i++) {
        const mark = new Mesh(form, paint);
        mark.visible = false;
        list.push(mark);
        this.board.add(mark);
      }
    };
    flatMark(new CircleGeometry(0.13, 16).rotateX(-Math.PI / 2), 0.6, this.steps, 24);
    flatMark(new CircleGeometry(0.24, 28).rotateX(-Math.PI / 2), 0.85, this.landings, 4);
    // A capture is a cross-hair around the pawn that would be sent back.
    const arc = (i: number) => new RingGeometry(0.4, 0.58, 10, 1, (i * Math.PI) / 2 + 0.3, Math.PI / 2 - 0.6).rotateX(-Math.PI / 2);
    flatMark(mergeGeometries([0, 1, 2, 3].map(arc)), 1, this.targets, 4);

    this.die = new Mesh(
      new RoundedBoxGeometry(DIE, DIE, DIE, 5, 0.2),
      FACES.map((n) => new MeshPhysicalMaterial({ map: pipTexture(n, false), bumpMap: pipTexture(n, true), bumpScale: 2, roughness: 0.32, clearcoat: 0.5, clearcoatRoughness: 0.2 })),
    );
    this.die.castShadow = this.die.receiveShadow = true;
    ground(this.die, 2.3, DIE / 2);
    this.dieRing = new Mesh(new RingGeometry(1.62, 1.86, 64).rotateX(-Math.PI / 2), new MeshBasicMaterial({ color: '#c4242a', transparent: true }));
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

  /** The candle is the only lamp. What little else there is stands for its light coming back off the walls. */
  private lightRoom(): void {
    this.scene.add(new HemisphereLight('#ffc692', '#6a3c20', 0.42));
    const room = new Scene();
    room.add(new Mesh(new SphereGeometry(40, 24, 16), new MeshBasicMaterial({ color: '#170a04', side: BackSide })));
    const flame = new Mesh(new SphereGeometry(1.6, 16, 12), new MeshBasicMaterial({ color: new Color(26, 17, 9) }));
    flame.position.set(-11, 8, -6);
    room.add(flame);
    const pmrem = new PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(room, 0.03).texture;
    pmrem.dispose();
  }

  /** Photographed wood for the table and frame. The board can be used before it arrives. */
  private async layTable(canvas: HTMLCanvasElement): Promise<void> {
    const table = new MeshStandardMaterial({ color: '#3a2012', roughness: 0.78 });
    const top = new Mesh(new PlaneGeometry(130, 130).rotateX(-Math.PI / 2), table);
    top.position.y = TABLE_Y;
    top.receiveShadow = true;
    const under = new Mesh(new PlaneGeometry(22.6, 22.6).rotateX(-Math.PI / 2), new MeshBasicMaterial({ map: underTexture(), transparent: true, opacity: 0.8, depthWrite: false }));
    under.position.y = TABLE_Y + 0.012;
    this.scene.add(top, under);

    const wood = new MeshPhysicalMaterial({ color: '#5a2c18', roughness: 0.44, clearcoat: 0.45, clearcoatRoughness: 0.3 });
    const [inner, outer] = [7.5, EDGE - 0.05];
    const rail = new Shape([new Vector2(-outer, -outer), new Vector2(outer, -outer), new Vector2(inner, -inner), new Vector2(-inner, -inner)]);
    const form = new ExtrudeGeometry(rail, { depth: 0.74, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.07, bevelSegments: 3 }).rotateX(-Math.PI / 2);
    for (let i = 0; i < 4; i++) {
      const side = new Mesh(form, wood);
      side.position.y = -0.55;
      side.rotation.y = (i * Math.PI) / 2;
      side.receiveShadow = true;
      this.board.add(side);
    }
    // One hidden block casts the frame's shadow on the table. The rails themselves would leave a ragged line on the card.
    const block = new Mesh(new BoxGeometry(EDGE * 2, 0.56, EDGE * 2), new MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
    block.position.y = -0.3;
    block.castShadow = true;
    this.board.add(block);

    const loader = new TextureLoader();
    const photo = async (url: string, repeat: number, colour: boolean, turned = false): Promise<Texture> => {
      const texture = await loader.loadAsync(url);
      texture.wrapS = texture.wrapT = RepeatWrapping;
      texture.repeat.set(repeat, repeat);
      texture.anisotropy = 8;
      if (turned) texture.rotation = Math.PI / 2;
      if (colour) texture.colorSpace = SRGBColorSpace;
      return texture;
    };
    try {
      [table.map, table.normalMap, wood.map, wood.normalMap] = await Promise.all([
        photo(tableColour, 3.7, true), photo(tableNormal, 3.7, false), photo(frameColour, 0.09, true, true), photo(frameNormal, 0.09, false, true),
      ]);
      table.color.set('#e6b58c');
      wood.color.set('#d9a07c');
      table.needsUpdate = wood.needsUpdate = true;
    } catch {
      // Plain wood colour is a fine fallback on a bad connection.
    }
    canvas.classList.add('lit');
    this.wake();
  }

  /** Turn the board so this player's yard is at the near left. */
  setSeat(seat: Seat): void {
    this.seat = seat;
    this.board.rotation.y = seat === 0 ? Math.PI / 2 : -Math.PI / 2;
    this.board.updateMatrixWorld(true);
    this.wake();
  }

  /** Screen edges covered by page elements. The board is fitted into what is left. */
  setInsets(insets: Insets, view: View): void {
    const moved = view !== this.view;
    this.insets = insets;
    this.view = view;
    this.aim(moved ? 1400 : 320);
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
    if (ev.to === HOME) this.onBeat('home');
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
    this.renderer.setSize(innerWidth, innerHeight, false);
    this.aim(0);
  }

  /** Move the camera to where it should be for this view and the free part of the screen. */
  private aim(ms: number): void {
    const to = this.fitPose();
    if (!this.pose || !ms || this.calm.matches || document.hidden) {
      this.poseMove = null;
      this.apply(to);
    } else {
      this.poseMove = { from: this.pose, to, start: performance.now(), ms };
    }
    this.wake();
  }

  /** The closest view that keeps the whole board clear of the page's own controls. */
  private fitPose(): Pose {
    const [w, h] = [innerWidth, innerHeight];
    const { top, right, bottom, left } = this.insets;
    const room = { w: Math.max(80, w - left - right), h: Math.max(80, h - top - bottom) };
    const portrait = h > w;
    const menu = this.view === 'menu';
    const candle = menu
      ? new Vector3(portrait ? -4.6 : -6.2, TABLE_Y, -10.4)
      : portrait ? new Vector3(-3.4, TABLE_Y, -10.2) : new Vector3(-10.9, TABLE_Y, h <= 480 ? 1.8 : -0.6);
    const size = menu && portrait ? 0.68 : 1;
    const turn = menu && !portrait ? -0.2 : 0;
    // Looking down more steeply makes the board taller on screen, so use the tilt that fills the space best.
    const tilts = menu ? [portrait ? 0.9 : 0.66] : [0.96, 1.02, 1.08, 1.14, 1.2, 1.26];
    let best: Pose | null = null;
    let area = 0;
    for (const tilt of tilts) {
      const at: Pose = { tilt, turn, distance: 0, dx: 0, dy: 0, candle, size };
      let [near, far] = [14, 190];
      for (let i = 0; i < 22; i++) {
        at.distance = (near + far) / 2;
        const box = this.outline(at);
        if (box.x1 - box.x0 > room.w || box.y1 - box.y0 > room.h) near = at.distance;
        else far = at.distance;
      }
      at.distance = far;
      const box = this.outline(at);
      const filled = (box.x1 - box.x0) * (box.y1 - box.y0);
      if (filled <= area) continue;
      area = filled;
      // Spare height goes above the board, where the candle stands.
      const spare = room.h - (box.y1 - box.y0);
      best = { ...at, dx: left + room.w / 2 - (box.x0 + box.x1) / 2, dy: top + spare * (menu ? 0.9 : portrait ? 0.62 : 0.5) - box.y0 };
    }
    if (this.pose) this.apply(this.pose);
    return best!;
  }

  /** Screen rectangle the framed board would fill from this pose. */
  private outline(pose: Pose): { x0: number; x1: number; y0: number; y1: number } {
    this.place({ ...pose, dx: 0, dy: 0 });
    const xs: number[] = [];
    const ys: number[] = [];
    for (const x of [-EDGE, EDGE]) for (const z of [-EDGE, EDGE]) for (const y of [0.3, -0.6]) {
      const v = new Vector3(x, y, z).project(this.camera);
      xs.push(((v.x + 1) / 2) * innerWidth);
      ys.push(((1 - v.y) / 2) * innerHeight);
    }
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  }

  private place({ tilt, turn, distance, dx, dy }: Pose): void {
    const flat = Math.cos(tilt) * distance;
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.position.set(Math.sin(turn) * flat, Math.sin(tilt) * distance, Math.cos(turn) * flat);
    this.camera.lookAt(0, 0, 0);
    this.camera.setViewOffset(innerWidth, innerHeight, -dx, -dy, innerWidth, innerHeight);
    this.camera.updateMatrixWorld();
  }

  private apply(pose: Pose): void {
    this.pose = pose;
    this.place(pose);
    if (!this.candle.position.equals(pose.candle)) {
      this.candle.position.copy(pose.candle);
      this.candle.scale.setScalar(pose.size);
      this.stale = true;
    }
    this.onView();
  }

  private stepCamera(now: number): void {
    if (!this.poseMove) return;
    const { from, to, start, ms } = this.poseMove;
    const t = Math.min(1, Math.max(0, (now - start) / ms));
    const k = glide(t);
    const mix = (a: number, b: number) => a + (b - a) * k;
    if (t === 1) this.poseMove = null;
    this.apply(t === 1 ? to : {
      tilt: mix(from.tilt, to.tilt), turn: mix(from.turn, to.turn), distance: mix(from.distance, to.distance),
      dx: mix(from.dx, to.dx), dy: mix(from.dy, to.dy), candle: from.candle.clone().lerp(to.candle, k), size: mix(from.size, to.size),
    });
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

  /** Ask for another frame. A still table only flickers, so it draws at a slower pace. */
  private wake(): void {
    this.stale = true;
    this.frame ||= requestAnimationFrame(this.draw);
  }

  private readonly draw = (now: number): void => {
    this.frame = 0;
    const waiting = this.movable.length > 0 || this.dieRing.visible;
    const busy = this.tweens.size > 0 || this.poseMove !== null || this.stale || (waiting && !this.calm.matches);
    if (busy || now - this.drawn >= IDLE_FRAME_MS - 4) {
      if (this.tweens.size || this.poseMove) this.pace(now - this.drawn);
      this.drawn = now;
      for (const t of this.tweens) {
        const k = Math.min(1, Math.max(0, (now - t.start) / t.ms));
        t.step(k);
        if (k === 1) { this.tweens.delete(t); t.done(); }
      }
      this.stepCamera(now);
      if (waiting && !this.calm.matches) {
        const beat = (Math.sin(now / 190) + 1) / 2;
        for (const i of this.movable) this.pawns[this.seat][i].position.y = beat * 0.22;
        for (const ring of this.rings) (ring.material as MeshBasicMaterial).opacity = 0.5 + beat * 0.5;
        (this.dieRing.material as MeshBasicMaterial).opacity = 0.4 + beat * 0.6;
      }
      for (const { piece, blot, rest } of this.contacts) {
        const lift = Math.max(0, piece.position.y - rest);
        blot.position.set(piece.position.x, 0.012, piece.position.z);
        blot.scale.setScalar(piece.scale.x * (1 + lift * 0.35));
        blot.material.opacity = 0.62 / (1 + lift * 2.4);
      }
      if (busy) this.renderer.shadowMap.needsUpdate = true;
      this.stale = false;
      this.candle.burn(this.calm.matches ? 0 : now / 1000, this.camera);
      this.renderer.render(this.scene, this.camera);
    }
    if (this.calm.matches && !this.tweens.size && !this.poseMove && !this.stale) return;
    this.frame ||= requestAnimationFrame(this.draw);
  };

  /** Slower phones get a softer picture rather than a stuttering one. */
  private pace(ms: number): void {
    if (ms > 250) return; // came back from a pause
    this.timings.push(ms);
    if (this.timings.length < 40) return;
    const typical = this.timings.sort((a, b) => a - b)[20];
    this.timings.length = 0;
    // One slow spell can be anything. Two in a row is the phone.
    this.slow = typical < 26 ? 0 : this.slow + 1;
    if (this.slow < 2) return;
    this.slow = 0;
    const ratio = this.renderer.getPixelRatio();
    const { shadow } = this.candle.light;
    if (ratio > 1.5) this.renderer.setPixelRatio(1.5);
    else if (shadow.mapSize.x > 512) {
      shadow.mapSize.set(512, 512);
      shadow.map?.dispose();
      shadow.map = null;
    } else if (ratio > 1) this.renderer.setPixelRatio(ratio > 1.25 ? 1.25 : 1);
    else return;
    this.renderer.setSize(innerWidth, innerHeight, false);
    this.stale = true;
  }
}
