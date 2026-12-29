import {
  BackSide, BoxGeometry, CircleGeometry, Color, ExtrudeGeometry, Fog, Group, HemisphereLight, LatheGeometry, Mesh, MeshBasicMaterial, MeshPhysicalMaterial,
  MeshLambertMaterial, MeshPhongMaterial, MeshStandardMaterial, NeutralToneMapping, PCFShadowMap, PerspectiveCamera, PlaneGeometry, PMREMGenerator, Quaternion, RepeatWrapping,
  RingGeometry, Scene, Shape, SphereGeometry, SRGBColorSpace, TextureLoader, Vector2, Vector3, WebGLRenderer,
  type BufferGeometry, type Material, type Texture, type WebGLRenderTarget,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { HOME, LAST_TRACK, newGame, other, YARD, type GameEvent, type Seat } from '../shared/rules.ts';
import frameColour from './assets/frame.webp';
import frameNormal from './assets/frame-normal.webp';
import tableColour from './assets/table.webp';
import tableNormal from './assets/table-normal.webp';
import { layout, spotOf, TRAY, type Placement, type Spot } from './board.ts';
import { Candle, CANDLE_TOP } from './candle.ts';
import { DIE, FACES, NORMALS, prepareThrows, ROUND, throwDie } from './dice.ts';
import { FlameLayer, PaintedShadows } from './light.ts';
import { choseFull, rememberLight, startsLight } from './quality.ts';
import { boardTexture, cardBump, contactTexture, pipTexture, underTexture } from './textures.ts';

/** Where a pawn could go: every square it passes, ending where it lands. */
export interface Route { pawn: number; path: Spot[]; captures: boolean }
export interface Insets { top: number; right: number; bottom: number; left: number }
/** The menus look across the table. The match looks down on it, from your chair. */
export type View = 'menu' | 'match';
type Pawns = [number[], number[]];
type Move = Extract<GameEvent, { e: 'move' }>;
/** Everything that decides what the camera sees. */
interface Pose { look: Vector3; tilt: number; turn: number; distance: number; dx: number; dy: number; candle: Vector3; size: number }

const PAWN_COLOURS: Record<Seat, string> = { 0: '#b5171d', 1: '#f7c02a' };
const MARK = '#2b150b';
const TABLE_Y = -0.62;
/** Half the width of the board with its frame. */
const EDGE = 8.27;
const UP = new Vector3(0, 1, 0);
const WARM = new Color('#ffc692');
/** Corners of the framed board. */
const CORNERS = [-EDGE, EDGE].flatMap((x) => [-EDGE, EDGE].flatMap((z) => [0.3, -0.6].map((y) => new Vector3(x, y, z))));
/** How long a pawn takes over one square, and over the way out of the yard. */
const HOP_MS = 190;
const EXIT_MS = 430;
const PICK_UP_MS = 260;
/** A knocked pawn topples, rocks, lies there for a moment, and is put back in its yard. */
const FALL_MS = 260;
const ROCK_MS = 130;
const LIE_MS = 260;
/** A pawn that had come far rolls on for up to this long, and the blow itself is stretched by up to this much. */
const ROLL_MS = 420;
const SLOW_MS = 340;
/** The stretch of a capture that is slowed down. */
const BLOW_MS = 150;
/** How long the last scene runs before the result is shown, and when the candle flares or goes out. */
const FINALE_MS = 3000;
const VERDICT_MS = 500;
const RETURN_MS = 600;
/** A pawn's foot is wider than its head, so on its side it leans past flat. */
const FOOT = 0.385;
const FLAT = Math.PI / 2 + 0.14;
/** A resting table needs no more than this for a flickering flame. */
const IDLE_FRAME_MS = 1000 / 30;

const at = ([col, row]: Spot, y = 0) => new Vector3(col - 7, y, row - 7);
const ease = (t: number) => 1 - (1 - t) ** 3;
const glide = (t: number) => t * t * (3 - 2 * t);
/** How far through a stretch of time we are, from 0 to 1. */
const part = (ms: number, start: number, length: number) => Math.min(1, Math.max(0, (ms - start) / length));
/** Turned so that an upright piece leans this way. */
const leaning = (way: Vector3, angle: number) => new Quaternion().setFromAxisAngle(new Vector3().crossVectors(UP, way).normalize(), angle);

/** Half-size photographs are plenty for a small screen, and take a quarter of the memory. */
function shrink(image: HTMLImageElement): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  canvas.getContext('2d')!.drawImage(image, 0, 0, 512, 512);
  return canvas;
}

export class Table {
  onPawn: (pawn: number) => void = () => {};
  onDie: () => void = () => {};
  /** Called whenever something touches the board, and how hard (0 to 1), so sounds match what is on screen. */
  onBeat: (beat: 'tap' | 'fall' | 'capture' | 'home' | 'knock' | 'triumph' | 'out' | 'relit', force: number) => void = () => {};
  /** Called after the camera moves, so page elements can follow the pawns. */
  onView: () => void = () => {};
  /** Called when the table changes to light mode, by itself or not. */
  onLighten: () => void = () => {};

  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(30, 1, 1, 200);
  private readonly candle = new Candle();
  private readonly walls = new HemisphereLight('#ffc692', '#6a3c20', 0.42);
  /** The far end of the table is lost in the dark. */
  private readonly dark = new Fog('#0a0503');
  private readonly board = new Group();
  private readonly pawns: [Group[], Group[]] = [[], []];
  /** Soft shadows that stay on the board while their piece is in the air. */
  private readonly contacts: { piece: Group | Mesh; blot: Mesh<PlaneGeometry, MeshBasicMaterial>; shadow: Mesh; rest: number }[] = [];
  /** Light mode, for phones that can't keep up: see `lighten`. */
  light = startsLight();
  private readonly shadows = new PaintedShadows();
  private readonly plain = new Map<Material, MeshLambertMaterial | MeshPhongMaterial>();
  private readonly flame: FlameLayer;
  private reflections: WebGLRenderTarget | null = null;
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
  /** Leaning in towards a capture: k runs from 0 (not at all) to 1. */
  private closeUp = { spot: new Vector3(), k: 0 };
  private leaned = 0;
  /** The flame's place in board space. */
  private readonly lamp = new Vector3();
  /** Whose victory is being shown. */
  private winner: Seat | null = null;
  private won = false;
  private poseMove: { from: Pose; to: Pose; start: number; ms: number } | null = null;
  private state: Pawns = newGame(0).pawns;
  private seat: Seat = 0;
  private dieSeat: Seat = 0;
  private movable: number[] = [];
  private frame = 0;
  private drawn = 0;
  private stale = true;
  /** Whether the frame before this one was drawn in the same go, so the time between them means something. */
  private ran = false;
  private litAt = Infinity;
  private readonly timings: number[] = [];
  private spent = 0;
  private pacedBusy = false;
  private slow = 0;
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)');

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: !this.light, powerPreference: 'low-power' });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false; // only when a piece moves
    this.scene.background = new Color('#0a0503');
    this.scene.fog = this.dark;

    this.flame = new FlameLayer(canvas);
    this.scene.add(this.walls);
    if (!this.light) this.lightRoom();
    this.scene.add(this.board, this.candle);
    this.board.add(this.shadows);
    void this.layTable(canvas);

    const card = new Mesh(new PlaneGeometry(15, 15).rotateX(-Math.PI / 2), new MeshPhysicalMaterial({
      map: boardTexture(this.light ? 64 : Math.min(innerWidth, innerHeight) * devicePixelRatio > 900 ? 128 : 96),
      bumpMap: this.light ? null : cardBump(), bumpScale: 0.5, roughness: 0.6, clearcoat: 0.18, clearcoatRoughness: 0.45,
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
      this.contacts.push({ piece, blot: mark, shadow: this.shadows.addPiece(piece instanceof Group ? 'pawn' : 'die'), rest });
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
      new RoundedBoxGeometry(DIE, DIE, DIE, 5, ROUND),
      FACES.map((n) => new MeshPhysicalMaterial({ map: pipTexture(n, false), bumpMap: this.light ? null : pipTexture(n, true), bumpScale: 2, roughness: 0.32, clearcoat: 0.5, clearcoatRoughness: 0.2 })),
    );
    this.die.castShadow = this.die.receiveShadow = true;
    ground(this.die, 2.3, DIE / 2);
    this.dieRing = new Mesh(new RingGeometry(1.69, 1.81, 64).rotateX(-Math.PI / 2), new MeshBasicMaterial({ color: '#c4242a', transparent: true }));
    this.dieRing.visible = false;
    this.board.add(this.die, this.dieRing);
    this.die.position.copy(at(TRAY[0], DIE / 2));
    this.die.quaternion.setFromUnitVectors(NORMALS[FACES.indexOf(6)], UP);

    canvas.addEventListener('click', (ev) => {
      if (this.winner !== null) this.finishTweens(); // skip to the result
      else this.pick(ev.clientX, ev.clientY)?.();
    });
    canvas.addEventListener('pointermove', (ev) => { canvas.style.cursor = this.pick(ev.clientX, ev.clientY) ? 'pointer' : ''; });
    addEventListener('resize', () => this.resize());
    // Animation frames stop in a hidden tab. Finish at once so the match can't fall behind.
    document.addEventListener('visibilitychange', () => {
      this.ran = false;
      if (document.hidden) this.finishTweens();
      else this.wake();
    });
    // The graphics chip gave up while we were on screen. Come back in light mode, unless the player chose otherwise. The match is still there after a reload.
    canvas.addEventListener('webglcontextlost', () => {
      if (document.hidden || Date.now() - Number(sessionStorage.getItem('ludo-lost') ?? 0) < 60_000) return;
      sessionStorage.setItem('ludo-lost', String(Date.now()));
      rememberLight();
      location.reload();
    });
    this.shadows.visible = false;
    if (this.light) this.lighten();
    this.setSeat(0);
    this.snap(this.state, 0);
    this.resize();
  }

  /** The candle is the only lamp. What little else there is stands for its light coming back off the walls. */
  private lightRoom(): void {
    const room = new Scene();
    room.add(new Mesh(new SphereGeometry(40, 24, 16), new MeshBasicMaterial({ color: '#170a04', side: BackSide })));
    const flame = new Mesh(new SphereGeometry(1.6, 16, 12), new MeshBasicMaterial({ color: new Color(26, 17, 9) }));
    flame.position.set(-11, 8, -6);
    room.add(flame);
    const pmrem = new PMREMGenerator(this.renderer);
    this.reflections = pmrem.fromScene(room, 0.03);
    this.scene.environment = this.reflections.texture;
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
      const texture: Texture = await loader.loadAsync(url);
      if (this.light) texture.image = shrink(texture.image as HTMLImageElement);
      texture.wrapS = texture.wrapT = RepeatWrapping;
      texture.repeat.set(repeat, repeat);
      texture.anisotropy = this.light ? 2 : 8;
      if (turned) texture.rotation = Math.PI / 2;
      if (colour) texture.colorSpace = SRGBColorSpace;
      return texture;
    };
    try {
      const grain = !this.light;
      const [top, topGrain, rails, railGrain] = await Promise.all([
        photo(tableColour, 3.7, true), grain ? photo(tableNormal, 3.7, false) : null, photo(frameColour, 0.09, true, true), grain ? photo(frameNormal, 0.09, false, true) : null,
      ]);
      for (const [original, map, normalMap, colour] of [[table, top, topGrain, '#e6b58c'], [wood, rails, railGrain, '#d9a07c']] as const) {
        const material = this.plain.get(original) ?? original;
        material.map = map;
        if (!this.light) material.normalMap = normalMap;
        material.color.set(colour);
        material.needsUpdate = true;
      }
    } catch {
      // Plain wood colour is a fine fallback on a bad connection.
    }
    this.litAt = performance.now();
    prepareThrows();
    canvas.classList.add('lit');
    this.wake();
  }

  /**
   * The same table for a fraction of the work: simpler surfaces, painted shadows, fewer pixels, and a flame
   * that flickers on its own so that nothing is drawn while nothing moves.
   */
  lighten(): void {
    this.light = this.candle.flat = this.shadows.visible = this.renderer.localClippingEnabled = true;
    const { light } = this.candle;
    this.renderer.shadowMap.enabled = light.castShadow = false;
    light.shadow.map?.dispose();
    light.shadow.map = null;
    this.reflections?.dispose();
    this.scene.environment = null;
    const simple = (material: Material): Material => {
      if (!(material instanceof MeshStandardMaterial)) return material;
      let plain = this.plain.get(material);
      if (!plain) {
        const { map, color } = material;
        if (map) map.anisotropy = 2;
        // The pieces are small enough to keep their shine.
        const glossy = material instanceof MeshPhysicalMaterial && material.clearcoat >= 0.5;
        plain = glossy ? new MeshPhongMaterial({ map, color, specular: '#6b4a2c', shininess: 70 }) : new MeshLambertMaterial({ map, color });
        this.plain.set(material, plain);
        material.normalMap?.dispose();
        material.bumpMap?.dispose();
        material.dispose();
      }
      return plain;
    };
    this.scene.traverse((thing) => {
      if (!(thing instanceof Mesh)) return;
      thing.material = Array.isArray(thing.material) ? thing.material.map(simple) : simple(thing.material);
    });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    this.renderer.setSize(innerWidth, innerHeight, false);
    this.onLighten();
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
    // The die stays where it came to rest, unless it belongs in the other tray.
    if (turn !== this.dieSeat) this.die.position.copy(at(TRAY[turn], DIE / 2));
    this.dieSeat = turn;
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
    for (const ring of [...this.rings, this.dieRing]) (ring.material as MeshBasicMaterial).opacity = 1;
    this.dieRing.position.copy(at(TRAY[this.seat], 0.02));
    for (const pawn of this.pawns[this.seat]) pawn.position.y = 0;
    this.wake();
  }

  async passDie(seat: Seat): Promise<void> {
    if (seat === this.dieSeat) return;
    const from = this.die.position.clone();
    const to = at(TRAY[seat], DIE / 2);
    this.dieSeat = seat;
    await this.tween(440, (t) => {
      this.die.position.lerpVectors(from, to, glide(t));
      this.die.position.y += Math.sin(t * Math.PI) * 2.2;
    });
    this.onBeat('knock', 0.12);
  }

  /** The player picks the die up, brings it to the edge of the board and throws it into their tray. */
  async roll(seat: Seat, value: number): Promise<void> {
    await this.passDie(seat);
    const { ms: length, frames, knocks } = throwDie(value, seat === 1);
    prepareThrows();
    const tray = at(TRAY[seat]);
    const from = { at: this.die.position.clone().sub(tray), turn: this.die.quaternion.clone() };
    let knocked = 0;
    const total = PICK_UP_MS + length + 280;
    await this.tween(total, (t) => {
      const ms = t * total - PICK_UP_MS;
      const place = part(ms, 0, length) * (frames.length - 1);
      const i = Math.min(frames.length - 2, Math.floor(place));
      const [a, b, k] = ms < 0 ? [from, frames[0], glide(1 + ms / PICK_UP_MS)] : [frames[i], frames[i + 1], place - i];
      this.die.position.lerpVectors(a.at, b.at, k).add(tray);
      this.die.quaternion.slerpQuaternions(a.turn, b.turn, k);
      while (knocked < knocks.length && ms >= knocks[knocked].ms) this.onBeat('knock', knocks[knocked++].force);
    });
  }

  /** Walk a pawn along its squares, tapping each one, the way people count a move out. */
  async move(ev: Move): Promise<void> {
    const pawn = this.pawns[ev.seat][ev.pawn];
    const size = pawn.scale.x;
    const leaving = ev.from === YARD;
    const hop = leaving ? EXIT_MS : HOP_MS;
    const stops = [pawn.position.clone().setY(0), ...(leaving
      ? [at(spotOf(ev.seat, ev.pawn, 0))]
      : Array.from({ length: ev.to - ev.from }, (_, i) => at(spotOf(ev.seat, ev.pawn, ev.from + 1 + i))))];
    const hops = stops.length - 1;
    const walk = hops * hop;
    const ways = stops.slice(1).map((to, i) => to.clone().sub(stops[i]).normalize());

    this.state[ev.seat][ev.pawn] = ev.to;
    // The other pawn is struck just before this one lands on its square. The further it had come, the more is made of it.
    const struck = walk - hop * 0.5;
    const foe = other(ev.seat);
    const stake = ev.captured === null ? 0 : Math.max(0, this.state[foe][ev.captured]) / LAST_TRACK;
    const topple = ev.captured === null ? null : this.topple(foe, ev.captured, pawn, ways[hops - 1], stake);
    const drama = topple !== null && !this.calm.matches;
    const extra = drama ? SLOW_MS * stake : 0;
    const slowFrom = struck - 40;
    /** Time on the board, which runs slower around the blow. */
    const story = (ms: number) => (ms < slowFrom ? ms
      : ms < slowFrom + BLOW_MS + extra ? slowFrom + ((ms - slowFrom) * BLOW_MS) / (BLOW_MS + extra) : ms - extra);
    const total = Math.max(walk + 170, topple ? struck + topple.ms : 0) + extra;
    const leanFrom = Math.max(0, struck - hop * 2);
    const leanBack = total - RETURN_MS - 60;
    if (drama) this.closeUp.spot = this.board.localToWorld(stops[hops].clone());
    let tapped = 0;
    let hit = false;
    await this.tween(total, (t) => {
      const real = t * total;
      const ms = story(real);
      const i = Math.min(hops - 1, Math.floor(ms / hop));
      const k = part(ms, i * hop, hop);
      // Quick between the squares, slower over each one.
      pawn.position.lerpVectors(stops[i], stops[i + 1], (k + glide(k)) / 2);
      pawn.position.y = 4 * k * (1 - k) * (leaving ? 1.9 : 0.6);
      pawn.scale.setScalar(size + (1 - size) * part(ms, 0, hop));
      // The hand holds the head, so the foot trails. Once let go, the pawn rocks and stands still.
      const rock = part(ms, walk, 170);
      const lean = ms < walk ? Math.sin(k * Math.PI) * 0.26 : Math.sin(rock * Math.PI * 3) * 0.05 * (1 - rock) ** 2;
      pawn.quaternion.copy(leaning(ways[i], lean));
      topple?.step(ms - struck);
      if (drama) {
        const near = glide(part(real, leanFrom, Math.max(360, struck - leanFrom))) - glide(part(real, leanBack, RETURN_MS));
        if (!this.light) this.closeUp.k = near * (0.3 + 0.7 * stake);
        if (!hit && ms >= struck && t < 1) this.candle.gust(0.35 + 0.65 * stake);
        hit ||= ms >= struck;
      }
      while (tapped < hops && ms >= (tapped + 1) * hop) this.onBeat('tap', ++tapped === hops ? 0.9 : 0.5);
    });
    if (ev.to === HOME) {
      this.onBeat('home', 1);
      this.candle.rise();
    }
    await this.settle();
  }

  /** The last pawn is home. Go down beside the four of them, and let this player's candle flare up or go out. */
  async finale(winner: Seat, won: boolean): Promise<void> {
    if (this.winner !== null) return;
    this.winner = winner;
    this.won = won;
    this.aim(2100);
    let told = false;
    await this.tween(FINALE_MS, (t) => {
      if (told || t * FINALE_MS < VERDICT_MS) return;
      told = true;
      this.candle.set(won ? 'triumph' : 'out');
      this.onBeat(won ? 'triumph' : 'out', 1);
    });
  }

  /** Back to an ordinary evening, for the next match or the menu. */
  relight(): void {
    if (this.winner === null) return;
    this.finishTweens();
    this.winner = null;
    if (this.candle.strength < 0.5) this.onBeat('relit', 1);
    this.candle.set('burning');
    this.aim(1200);
  }

  /** Knock a pawn over in the direction it was hit, then put it back in its yard. */
  private topple(seat: Seat, index: number, striker: Group, push: Vector3, stake: number): { ms: number; step(ms: number): void } {
    const pawn = this.pawns[seat][index];
    const size = pawn.scale.x;
    const start = pawn.position.clone().setY(0);
    const yard = at(spotOf(seat, index, YARD));
    this.state[seat][index] = YARD;

    // It tips over the edge of its foot while being shoved along. A pawn is a cone, so on its side it rolls in a curve around its head.
    const down = FALL_MS + ROCK_MS;
    const rolling = ROLL_MS * stake;
    const pose = (ms: number, way: Vector3, roll: number) => {
      const t = part(ms, 0, FALL_MS);
      const angle = FLAT * (0.35 * t + 0.65 * t * t) - Math.sin(part(ms, FALL_MS, ROCK_MS) * Math.PI) * 0.13;
      const turn = leaning(way, angle);
      const edge = way.clone().multiplyScalar(FOOT * size);
      const spot = start.clone().addScaledVector(way, (0.5 + 0.4 * stake) * ease(part(ms, 0, 300 + 150 * stake))).add(edge);
      const pivot = spot.clone().addScaledVector(way, 2.4 * size);
      const swung = new Quaternion().setFromAxisAngle(UP, roll * stake * ease(part(ms, FALL_MS, ROCK_MS + rolling)));
      return {
        at: spot.sub(edge.applyQuaternion(turn)).sub(pivot).applyQuaternion(swung).add(pivot),
        turn: turn.premultiply(swung),
      };
    };
    // Fall where there is room: clear of the other pieces and inside the frame.
    const others = [...this.pawns[0], ...this.pawns[1]].filter((p) => p !== pawn && p !== striker);
    const room = ([way, roll]: [Vector3, number]) => Math.min(...[down - 60, down + rolling].flatMap((ms) => {
      const { at: foot, turn } = pose(ms, way, roll);
      return [0.1, 0.6, 1.2].map((h) => {
        const spot = new Vector3(0, h * size, 0).applyQuaternion(turn).add(foot);
        const gaps = others.map((p) => Math.hypot(p.position.x - spot.x, p.position.z - spot.z) - 0.7);
        const die = Math.hypot(this.die.position.x - spot.x, this.die.position.z - spot.z) - 1.1;
        return Math.min(...gaps, die, 7.2 - Math.max(Math.abs(spot.x), Math.abs(spot.z)));
      });
    }));
    const falls = [0, 0.5, -0.5, 1, -1, 1.5, -1.5].flatMap((a) => [0.5, -0.5].map((roll): [Vector3, number] => [push.clone().applyAxisAngle(UP, a), roll]));
    const [way, roll] = falls.find((f) => room(f) > 0) ?? falls.reduce((a, b) => (room(b) > room(a) ? b : a));

    const lying = down + rolling + LIE_MS;
    const fallen = pose(lying, way, roll);
    const beats = [
      { ms: 0, beat: 'capture', force: 0.3 + 0.7 * stake }, { ms: FALL_MS, beat: 'fall', force: 1 },
      { ms: down, beat: 'fall', force: 0.35 }, { ms: lying + RETURN_MS, beat: 'tap', force: 0.6 },
    ] as const;
    let played = 0;
    return {
      ms: lying + RETURN_MS + 60,
      step: (ms) => {
        if (ms < lying) {
          const { at: spot, turn } = pose(ms, way, roll);
          pawn.position.copy(spot);
          pawn.quaternion.copy(turn);
        } else {
          const t = part(ms, lying, RETURN_MS);
          pawn.position.lerpVectors(fallen.at, yard, glide(t));
          pawn.position.y += Math.sin(t * Math.PI) * 2.6;
          pawn.quaternion.slerpQuaternions(fallen.turn, new Quaternion(), glide(part(t, 0, 0.7)));
          pawn.scale.setScalar(size + (1 - size) * t);
        }
        while (played < beats.length && ms >= beats[played].ms) {
          this.onBeat(beats[played].beat, beats[played].force);
          played++;
        }
      },
    };
  }

  /** Where a pawn's head is on the page, in CSS pixels. */
  pawnOnScreen(pawn: number): { x: number; y: number } {
    const p = this.pawns[this.seat][pawn];
    return this.project(p.position.clone().setY(0.55 * p.scale.x));
  }

  /** The middle of our own die tray on the page. */
  trayOnScreen(): { x: number; y: number } {
    return this.project(at(TRAY[this.seat], 0.3));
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

  private project(point: Vector3): { x: number; y: number } {
    const v = this.board.localToWorld(point).project(this.camera);
    return { x: ((v.x + 1) / 2) * innerWidth, y: ((1 - v.y) / 2) * innerHeight };
  }

  /** What a tap here would do, if anything. */
  private pick(x: number, y: number): (() => void) | null {
    const gap = (p: { x: number; y: number }) => Math.hypot(p.x - x, p.y - y);
    if (this.dieRing.visible) {
      const centre = this.trayOnScreen();
      const edge = this.project(at(TRAY[this.seat], 0.3).add(new Vector3(0, 0, 2.2)));
      return gap(centre) <= Math.hypot(edge.x - centre.x, edge.y - centre.y) ? this.onDie : null;
    }
    const near = this.movable.map((i) => ({ i, d: gap(this.pawnOnScreen(i)) })).sort((a, b) => a.d - b.d)[0];
    return near && near.d < 44 ? () => this.onPawn(near.i) : null;
  }

  private resize(): void {
    this.renderer.setSize(innerWidth, innerHeight, false);
    this.aim(0);
  }

  /** Move the camera to where it should be for this view and the free part of the screen. */
  private aim(ms: number): void {
    const to = this.winner === null || this.calm.matches ? this.fitPose() : this.finalePose(this.winner);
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
    // On a small phone the menu card may cover the near side of the board, so that the board needn't shrink.
    if (menu && portrait) room.h = Math.max(room.h, room.w * 0.76);
    const candle = new Vector3();
    const size = 1;
    const turn = menu && !portrait ? -0.2 : 0;
    // Looking down more steeply makes the board taller on screen, so use the tilt that fills the space best.
    const tilts = menu ? [portrait ? 0.9 : 0.66] : [0.96, 1.02, 1.08, 1.14, 1.2, 1.26];
    let best: Pose | null = null;
    let area = 0;
    for (const tilt of tilts) {
      const at: Pose = { look: new Vector3(), tilt, turn, distance: 0, dx: 0, dy: 0, candle, size };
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
    this.standCandle(best!, menu, portrait);
    if (this.pose) this.apply(this.pose);
    return best!;
  }

  /** Low beside the winner's four pawns, looking past them at the candle, in the part of the screen the result leaves free. */
  private finalePose(winner: Seat): Pose {
    const pose = this.fitPose();
    const [w, h] = [innerWidth, innerHeight];
    const { insets } = this;
    const portrait = h > w;
    const chatting = portrait && insets.bottom > 250;
    const free = portrait
      ? { x0: 24, x1: w - 24, y0: chatting ? 190 : 64, y1: h - (chatting ? insets.bottom : 290) }
      : { x0: insets.left > 260 ? insets.left : 30, x1: w - (h <= 480 ? 320 : 420), y0: 20, y1: h - (h <= 480 ? 40 : 90) };

    const pawns = [0, 1, 2, 3].map((i) => this.board.localToWorld(at(spotOf(winner, i, HOME))));
    const look = pawns.reduce((a, b) => a.add(b), new Vector3()).divideScalar(4).setY(0.5);
    const turn = Math.atan2(look.x - pose.candle.x, look.z - pose.candle.z) * (portrait ? 0.93 : 0.8);
    // The smoke of a dead candle needs more room above it than a flame.
    const top = pose.candle.clone();
    top.y += CANDLE_TOP * pose.size + (this.won ? 0.6 : 2.4);
    const points = [top, ...pawns, ...pawns.map((p) => p.clone().setY(0.9))];
    const end: Pose = { ...pose, look, turn, tilt: 0.27, dx: 0, dy: 0 };
    let [near, far] = [8, 90];
    let box = this.outline(end, points);
    for (let i = 0; i < 18; i++) {
      end.distance = (near + far) / 2;
      box = this.outline(end, points);
      if (box.x1 - box.x0 > free.x1 - free.x0 || box.y1 - box.y0 > free.y1 - free.y0) near = end.distance;
      else far = end.distance;
    }
    end.dx = (free.x0 + free.x1 - box.x0 - box.x1) / 2;
    end.dy = (free.y0 + free.y1 - box.y0 - box.y1) / 2;
    if (this.pose) this.apply(this.pose);
    return end;
  }

  /** Behind the board, or beside it on a wide screen: the tallest candle whose flame is clear of the buttons and screen edges. */
  private standCandle(pose: Pose, menu: boolean, portrait: boolean): void {
    const beside = !menu && !portrait;
    const spots = beside ? [-0.6, 0.6, 1.8, 3, 4.2].map((z) => new Vector3(-10.9, TABLE_Y, z))
      : [new Vector3(menu ? (portrait ? -4.6 : -6.2) : -3.4, TABLE_Y, menu ? -10.4 : -10.2)];
    const ceiling = menu ? 12 : 58;
    const floor = innerHeight - (beside ? 80 : 0);
    this.place(pose);
    const seen = (x: number, y: number, z: number) => {
      const v = new Vector3(x, y, z).project(this.camera);
      return { x: ((v.x + 1) / 2) * innerWidth, y: ((1 - v.y) / 2) * innerHeight };
    };
    for (const size of [1, 0.9, 0.8, 0.7, 0.6, 0.5]) {
      for (const spot of spots) {
        pose.candle = spot;
        pose.size = size;
        const tip = seen(spot.x, spot.y + CANDLE_TOP * size, spot.z);
        const foot = seen(spot.x, spot.y, spot.z + 1.7 * size);
        if (tip.y >= ceiling && tip.x >= 34 && foot.y <= floor) return;
      }
    }
    if (menu || !portrait) return;
    // No room above the board, as when the chat is open. The candle still lights it, from just off the screen.
    pose.size = 1;
    let x = -11;
    while (x > -20 && seen(x + 1.9, TABLE_Y, -8.6).x > 0) x -= 0.5;
    pose.candle = new Vector3(x, TABLE_Y, -8.6);
  }

  /** Screen rectangle these points would fill from this pose. */
  private outline(pose: Pose, points = CORNERS): { x0: number; x1: number; y0: number; y1: number } {
    this.place({ ...pose, dx: 0, dy: 0 });
    const seen = points.map((p) => p.clone().project(this.camera));
    const xs = seen.map((v) => ((v.x + 1) / 2) * innerWidth);
    const ys = seen.map((v) => ((1 - v.y) / 2) * innerHeight);
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  }

  private place({ look, tilt, turn, distance, dx, dy }: Pose): void {
    const flat = Math.cos(tilt) * distance;
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.position.set(Math.sin(turn) * flat, Math.sin(tilt) * distance, Math.cos(turn) * flat).add(look);
    this.camera.lookAt(look);
    this.camera.setViewOffset(innerWidth, innerHeight, -dx, -dy, innerWidth, innerHeight);
    this.camera.updateMatrixWorld();
  }

  private apply(pose: Pose): void {
    this.pose = pose;
    const { spot, k } = this.closeUp;
    this.place(k ? { ...pose, look: pose.look.clone().lerp(spot, k * 0.6), distance: pose.distance * (1 - k * 0.32), tilt: pose.tilt - k * 0.12 } : pose);
    this.dark.near = pose.distance + 14;
    this.dark.far = pose.distance + 48;
    if (!this.candle.position.equals(pose.candle) || this.candle.scale.x !== pose.size) {
      this.candle.position.copy(pose.candle);
      this.candle.scale.setScalar(pose.size);
      this.stale = true;
    }
    this.onView();
  }

  private stepCamera(now: number): void {
    if (!this.poseMove) {
      if (this.pose && this.closeUp.k !== this.leaned) this.apply(this.pose);
      this.leaned = this.closeUp.k;
      return;
    }
    const { from, to, start, ms } = this.poseMove;
    const t = Math.min(1, Math.max(0, (now - start) / ms));
    const k = glide(t);
    const mix = (a: number, b: number) => a + (b - a) * k;
    if (t === 1) this.poseMove = null;
    this.apply(t === 1 ? to : {
      look: from.look.clone().lerp(to.look, k), tilt: mix(from.tilt, to.tilt), turn: mix(from.turn, to.turn), distance: mix(from.distance, to.distance),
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
    const beat = this.onBeat;
    this.onBeat = () => {}; // not every knock at once
    for (const t of this.tweens) { t.step(1); t.done(); }
    this.tweens.clear();
    this.onBeat = beat;
  }

  /** Ask for another frame. A still table only flickers, so it draws at a slower pace. */
  private wake(): void {
    this.stale = true;
    this.frame ||= requestAnimationFrame(this.draw);
  }

  private readonly draw = (now: number): void => {
    this.frame = 0;
    const still = this.light || this.calm.matches;
    const waiting = !still && (this.movable.length > 0 || this.dieRing.visible);
    const moving = this.tweens.size > 0 || this.poseMove !== null || this.candle.restless;
    const busy = moving || this.stale || waiting;
    // Steady is better than fast on a phone that can't do both.
    if ((busy && !this.light) || now - this.drawn >= IDLE_FRAME_MS - 4) {
      if (this.ran && now - this.litAt > 1000) this.pace(now - this.drawn, busy);
      this.ran = true;
      this.drawn = now;
      for (const t of this.tweens) {
        const k = Math.min(1, Math.max(0, (now - t.start) / t.ms));
        t.step(k);
        if (k === 1) { this.tweens.delete(t); t.done(); }
      }
      this.stepCamera(now);
      if (waiting) {
        const beat = (Math.sin(now / 190) + 1) / 2;
        for (const i of this.movable) this.pawns[this.seat][i].position.y = beat * 0.22;
        for (const ring of this.rings) (ring.material as MeshBasicMaterial).opacity = 0.5 + beat * 0.5;
        (this.dieRing.material as MeshBasicMaterial).opacity = 0.4 + beat * 0.6;
      }
      if (this.light) this.board.worldToLocal(this.candle.light.getWorldPosition(this.lamp));
      for (const { piece, blot, shadow, rest } of this.contacts) {
        // A pawn on its side touches the board along its body, not under its foot.
        const body = new Vector3(0, piece === this.die ? 0 : 0.5 * piece.scale.x, 0).applyQuaternion(piece.quaternion);
        const lying = piece === this.die ? 0 : Math.hypot(body.x, body.z) * 2 * FOOT;
        const lift = Math.max(0, piece.position.y - rest - lying);
        blot.position.set(piece.position.x + body.x, 0.012, piece.position.z + body.z);
        blot.scale.setScalar(piece.scale.x * (1 + lift * 0.35));
        blot.material.opacity = 0.62 / (1 + lift * 2.4);
        blot.visible = Math.max(Math.abs(blot.position.x), Math.abs(blot.position.z)) < 7.4;
        if (!this.light) continue;
        shadow.visible = this.candle.strength > 0.3;
        if (piece === this.die) this.shadows.cast(shadow, piece.position.clone().setY(Math.max(0, lift)), piece.position.clone().setY(lift + DIE), 0.62, this.lamp);
        else this.shadows.cast(shadow, piece.position, body.multiplyScalar(2).add(piece.position), FOOT * piece.scale.x, this.lamp);
      }
      if (busy && !this.light) this.renderer.shadowMap.needsUpdate = true;
      this.stale = false;
      this.candle.burn(now / 1000, this.camera, this.calm.matches);
      // With the candle out, only a little of the night is left to see by.
      const lit = Math.min(1, this.candle.strength);
      this.walls.color.set('#8d93a6').lerp(WARM, lit);
      this.walls.intensity = 0.68 - (this.light ? 0.1 : 0.26) * lit + Math.max(0, this.candle.strength - 1) * 1.4;
      this.scene.environmentIntensity = 0.12 + 0.88 * lit;
      this.renderer.render(this.scene, this.camera);
      if (this.light) this.placeFlame();
    }
    if (still && !this.tweens.size && !this.poseMove && !this.stale && !this.candle.restless) {
      this.ran = false;
      return;
    }
    this.frame ||= requestAnimationFrame(this.draw);
  };

  private placeFlame(): void {
    const wick = this.candle.wick;
    const depth = -wick.clone().applyMatrix4(this.camera.matrixWorldInverse).z;
    const unit = innerHeight / 2 / Math.tan((this.camera.fov * Math.PI) / 360) / depth;
    const { x, y } = wick.project(this.camera);
    this.flame.place(((x + 1) / 2) * innerWidth, ((1 - y) / 2) * innerHeight, unit, this.candle.shape, this.candle.strength < 0.1);
  }

  /** Slower phones get a softer picture, and the slowest get light mode, rather than a stuttering one. */
  private pace(ms: number, busy: boolean): void {
    if (busy !== this.pacedBusy) this.timings.length = this.spent = 0;
    this.pacedBusy = busy;
    this.timings.push(ms);
    this.spent += ms;
    // On a phone that is really struggling, forty frames would take far too long.
    if (this.timings.length < 40 && (this.spent < 1500 || this.timings.length < 5)) return;
    const typical = this.timings.sort((a, b) => a - b)[this.timings.length >> 1];
    this.timings.length = this.spent = 0;
    // An idle table is drawn at an easy pace anyway, so only a crawl means anything there.
    const slow = typical > (busy ? (this.light ? 45 : 38) : 55);
    // One slow spell can be anything. Two in a row is the phone.
    this.slow = slow ? this.slow + 1 : 0;
    if (this.slow < 2 && typical < 150) return;
    this.slow = 0;
    if (!this.light && !choseFull() && typical > 55) {
      rememberLight();
      this.lighten();
      return;
    }
    const ratio = this.renderer.getPixelRatio();
    const { shadow } = this.candle.light;
    if (ratio > 1.5) this.renderer.setPixelRatio(1.5);
    else if (!this.light && shadow.mapSize.x > 512) {
      shadow.mapSize.set(512, 512);
      shadow.map?.dispose();
      shadow.map = null;
    } else if (ratio > 1) this.renderer.setPixelRatio(ratio > 1.25 ? 1.25 : 1);
    else if (!this.light && !choseFull()) {
      rememberLight();
      this.lighten();
      return;
    } else if (ratio > 0.8) this.renderer.setPixelRatio(0.8);
    else return;
    this.renderer.setSize(innerWidth, innerHeight, false);
    this.stale = true;
  }
}
