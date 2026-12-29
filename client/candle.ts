import {
  AdditiveBlending, CanvasTexture, CapsuleGeometry, CatmullRomCurve3, Color, Group, LatheGeometry, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, PlaneGeometry, PointLight, ShaderMaterial, SRGBColorSpace, TubeGeometry, Vector2, Vector3,
  type Camera, type Texture,
} from 'three';

const HEIGHT = 6.4;
const RADIUS = 0.72;
/** Tip of the flame above the table. */
export const CANDLE_TOP = HEIGHT + 2.3;
const LIGHT = 47;
/** Strength of a flame that has just won, against 1 for an ordinary evening. */
const TRIUMPH = 1.35;

/** Slow drift plus quick shiver, between about -1 and 1. */
const waver = (t: number) => Math.sin(t * 1.7) * 0.45 + Math.sin(t * 4.3 + 1.3) * 0.3 + Math.sin(t * 11.1 + 0.4) * 0.17 + Math.sin(t * 23.7) * 0.08;

function gradient(paint: (g: CanvasRenderingContext2D) => void, w: number, h: number): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  paint(canvas.getContext('2d')!);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

/** A half-burnt household candle standing in its own wax. It is the only light on the table. */
export class Candle extends Group {
  readonly light = new PointLight('#ffcf9c', LIGHT, 0, 0.9);
  private readonly flame: Mesh<PlaneGeometry, ShaderMaterial>;
  private readonly glow: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly wax: ShaderMaterial;
  private readonly ember: MeshStandardMaterial;
  private readonly smoke: Mesh<PlaneGeometry, ShaderMaterial>;
  /** How strongly it should burn, and how strongly it does right now. */
  private goal = 1;
  strength = 1;
  /** A brief rise on top of that. */
  private surge = 0;
  /** How far a gust has pushed the flame over, and how fast it is swinging. */
  private lean = 0;
  private swing = 0;
  /** How low the gust has pressed it. */
  private duck = 0;
  private last = 0;
  private lit = 1;
  private outSince = 0;
  /** In light mode the flame and smoke are drawn by the page instead. */
  flat = false;

  constructor() {
    super();
    // Wax this close to the flame would only burn out to white under the real light, and most of what
    // you see is light coming through it anyway. So it has its own shading, brightest near the top.
    const wax = new ShaderMaterial({
      vertexShader: `
        varying vec3 at; varying vec3 facing; varying vec3 toEye;
        uniform vec3 origin; uniform float size;
        void main() {
          vec4 world = modelMatrix * vec4(position, 1.0);
          at = (world.xyz - origin) / size;
          facing = normalize(mat3(modelMatrix) * normal);
          toEye = cameraPosition - world.xyz;
          gl_Position = projectionMatrix * viewMatrix * world;
        }`,
      fragmentShader: `
        varying vec3 at; varying vec3 facing; varying vec3 toEye;
        uniform float power;
        void main() {
          vec3 n = normalize(facing);
          vec3 eye = normalize(toEye);
          float h = at.y / ${HEIGHT.toFixed(1)};
          float r = length(at.xz);
          vec3 through = mix(vec3(0.17, 0.085, 0.04), vec3(0.50, 0.24, 0.09), smoothstep(0.05, 0.62, h));
          through = mix(through, vec3(1.0, 0.62, 0.28), smoothstep(0.60, 1.0, h));
          float round = clamp(dot(n, eye), 0.0, 1.0);
          vec3 colour = through * (0.42 + 0.58 * round);
          // Room light on the side nearest the board, then a waxy sheen.
          colour += vec3(0.11, 0.065, 0.035) * clamp(dot(n, normalize(vec3(0.8, 0.45, 0.6))), 0.0, 1.0);
          colour += vec3(0.5, 0.33, 0.18) * pow(clamp(dot(n, normalize(eye + vec3(0.0, 1.0, 0.0))), 0.0, 1.0), 42.0) * (0.12 + 0.5 * h);
          // Molten wax around the wick.
          float molten = smoothstep(0.93, 0.97, h) * smoothstep(0.35, 0.8, n.y);
          colour = mix(colour, mix(vec3(1.0, 0.86, 0.56), vec3(0.98, 0.60, 0.27), smoothstep(0.05, 0.72, r)), molten);
          // The puddle at the foot is lit from above, outside the candle's own shadow.
          float puddle = 1.0 - smoothstep(0.035, 0.07, h);
          colour = mix(colour, vec3(0.66, 0.40, 0.20) * (0.25 + 0.75 * clamp(n.y, 0.0, 1.0)) * mix(0.35, 0.8, smoothstep(0.75, 1.5, r)), puddle);
          gl_FragColor = vec4(colour * power, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      uniforms: { origin: { value: this.position }, size: { value: 1 }, power: { value: 1 } },
    });
    this.wax = wax;

    const side: [number, number][] = [[RADIUS * 1.12, 0], [RADIUS * 1.03, 0.25], [RADIUS, 0.8], [RADIUS * 0.99, 3], [RADIUS * 0.985, HEIGHT - 0.5],
      [RADIUS * 1.02, HEIGHT - 0.16], [RADIUS * 0.97, HEIGHT - 0.02], [RADIUS * 0.86, HEIGHT], [RADIUS * 0.72, HEIGHT - 0.1], [RADIUS * 0.4, HEIGHT - 0.2], [0, HEIGHT - 0.22]];
    const body = new LatheGeometry(side.map(([x, y]) => new Vector2(x, y)), 40);
    const p = body.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
      const around = Math.atan2(z, x);
      // One side of the rim has melted lower, and the sides are never perfectly round.
      const melt = y > HEIGHT - 0.6 ? Math.sin(around + 0.8) * 0.12 + Math.sin(around * 3) * 0.035 : 0;
      const bulge = 1 + Math.sin(around * 2 + y * 0.7) * 0.014 + Math.sin(around * 5 + y * 2.1) * 0.008;
      p.setXYZ(i, x * bulge, y + melt, z * bulge);
    }
    body.computeVertexNormals();
    this.add(new Mesh(body, wax));

    // Runs of wax down the side, ending in a bead.
    const drips: [angle: number, length: number, width: number][] = [[0.4, 2.7, 0.12], [1.35, 1.2, 0.09], [1.75, 3.6, 0.13], [2.9, 1.7, 0.1], [4.1, 2.3, 0.11], [5.3, 0.9, 0.09]];
    for (const [angle, length, width] of drips) {
      const top = HEIGHT - 0.12 + Math.sin(angle + 0.8) * 0.12;
      const run = new CapsuleGeometry(width, length, 5, 10);
      const bead = new CapsuleGeometry(width * 1.35, width * 1.2, 5, 10);
      for (const [geo, y] of [[run, top - length / 2], [bead, top - length]] as const) {
        const drip = new Mesh(geo, wax);
        drip.position.set(Math.cos(angle) * RADIUS * 0.97, y, Math.sin(angle) * RADIUS * 0.97);
        this.add(drip);
      }
    }

    const pool = new LatheGeometry([[1.5, 0], [1.46, 0.07], [1.25, 0.13], [0.9, 0.2], [0.7, 0.34]].map(([x, y]) => new Vector2(x, y)), 48);
    const s = pool.attributes.position;
    for (let i = 0; i < s.count; i++) {
      const around = Math.atan2(s.getZ(i), s.getX(i));
      const spread = 1 + Math.sin(around * 3 + 1) * 0.1 + Math.sin(around * 5) * 0.06 + Math.sin(around + 2) * 0.1;
      s.setXYZ(i, s.getX(i) * spread, s.getY(i), s.getZ(i) * spread);
    }
    pool.computeVertexNormals();
    this.add(new Mesh(pool, wax));

    const wick = new TubeGeometry(new CatmullRomCurve3([[0, HEIGHT - 0.25, 0], [0.01, HEIGHT + 0.08, 0.01], [0.06, HEIGHT + 0.28, 0.02]].map((v) => new Vector3(...v))), 10, 0.035, 6);
    this.ember = new MeshStandardMaterial({ color: '#1a100a', roughness: 1, emissive: '#ff5a14', emissiveIntensity: 0.35 });
    this.add(new Mesh(wick, this.ember));

    this.flame = new Mesh(new PlaneGeometry(1, 1).translate(0, 0.5, 0), new ShaderMaterial({
      uniforms: { time: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      vertexShader: 'varying vec2 at; void main() { at = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `
        varying vec2 at;
        uniform float time;
        void main() {
          float y = at.y;
          float sway = (sin(time * 1.7) * 0.10 + sin(time * 4.3 + 1.3) * 0.06 + sin(time * 9.0 - y * 5.0) * 0.035) * y * y;
          float x = (at.x - 0.5) * 2.0 - sway;
          float tall = 0.93 + 0.05 * sin(time * 3.1) + 0.02 * sin(time * 13.0);
          float h = clamp(y / tall, 0.0, 1.0);
          float width = 1.62 * pow(h + 0.02, 0.55) * pow(1.0 - h, 1.05);
          float d = abs(x) / max(width, 0.001);
          float body = smoothstep(1.0, 0.45, d) * step(y, tall);
          vec3 core = mix(vec3(1.0, 0.80, 0.42), vec3(1.0, 0.95, 0.78), smoothstep(0.75, 0.15, d));
          vec3 edge = vec3(1.0, 0.45, 0.10);
          vec3 colour = mix(edge, core, smoothstep(1.0, 0.5, d)) * mix(1.0, 0.82, smoothstep(0.6, 1.0, h));
          // Blue where the gas meets the air, and dimmer around the wick.
          colour = mix(vec3(0.10, 0.22, 0.75) * 0.7, colour, smoothstep(0.02, 0.24, h));
          colour *= 1.0 - 0.45 * smoothstep(0.32, 0.05, length(vec2(x * 1.6, (h - 0.17) * 2.4)));
          gl_FragColor = vec4(colour * body * 1.15, body);
          #include <colorspace_fragment>
        }`,
    }));
    this.flame.position.y = HEIGHT + 0.02;

    const halo = gradient((g) => {
      const r = g.createRadialGradient(128, 128, 0, 128, 128, 128);
      r.addColorStop(0, 'rgb(255 190 110 / .55)');
      r.addColorStop(0.12, 'rgb(255 150 70 / .28)');
      r.addColorStop(0.4, 'rgb(255 110 40 / .08)');
      r.addColorStop(1, 'rgb(255 90 20 / 0)');
      g.fillStyle = r;
      g.fillRect(0, 0, 256, 256);
    }, 256, 256);
    this.glow = new Mesh(new PlaneGeometry(11, 11), new MeshBasicMaterial({ map: halo, transparent: true, depthWrite: false, depthTest: false, blending: AdditiveBlending, color: new Color('#ffffff') }));
    this.glow.position.y = HEIGHT + 0.8;

    this.light.position.y = HEIGHT + 1.35;
    this.light.castShadow = true;
    this.light.shadow.mapSize.set(1024, 1024);
    this.light.shadow.camera.near = 1.5;
    this.light.shadow.camera.far = 46;
    this.light.shadow.bias = -0.0004;
    this.light.shadow.normalBias = 0.012;
    this.light.shadow.radius = 4;

    // A thread of smoke that climbs from the wick, then curls and spreads.
    this.smoke = new Mesh(new PlaneGeometry(4.4, 9).translate(0, 4.5, 0), new ShaderMaterial({
      uniforms: { age: { value: 0 } },
      transparent: true,
      depthWrite: false,
      vertexShader: 'varying vec2 at; void main() { at = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `
        varying vec2 at;
        uniform float age;
        void main() {
          float y = at.y;
          float x = (at.x - 0.5) * 4.4;
          float curl = smoothstep(0.12, 0.9, y);
          float path = (sin(y * 9.0 - age * 2.1) * 0.34 + sin(y * 17.0 - age * 3.3 + 1.0) * 0.13) * curl;
          float twist = path + sin(y * 12.0 - age * 2.6 + 2.0) * 0.3 * curl;
          float width = mix(0.045, 0.34, curl);
          float strand = exp(-pow((x - path) / width, 2.0)) + 0.6 * exp(-pow((x - twist) / (width * 0.6), 2.0));
          // It rises from the wick, thins out with height, and dies down over some seconds.
          float reach = smoothstep(age * 0.42, age * 0.42 - 0.18, y);
          float fade = reach * smoothstep(0.0, 0.03, y) * pow(1.0 - y, 1.3) * exp(-max(age - 2.5, 0.0) * 0.28);
          gl_FragColor = vec4(vec3(0.62, 0.58, 0.55), clamp(strand * fade * 0.5, 0.0, 0.6));
          #include <colorspace_fragment>
        }`,
    }));
    this.smoke.position.set(0.06, HEIGHT + 0.25, 0.02);
    this.smoke.visible = false;
    this.add(this.flame, this.glow, this.light, this.smoke);
  }

  /** Burn as usual, burn tall for the winner, or go out. */
  set(state: 'burning' | 'triumph' | 'out'): void {
    this.goal = state === 'out' ? 0 : state === 'triumph' ? TRIUMPH : 1;
    if (state === 'triumph') this.surge = 0.5;
  }

  /** The flame rises for a moment. */
  rise(): void {
    this.surge = 0.55;
  }

  /** Something fell nearby. The flame ducks, swings and steadies itself. */
  gust(force: number): void {
    this.swing += force * 9;
    this.duck = Math.max(this.duck, force);
  }

  /** Still settling, so its shadows need redrawing. */
  get restless(): boolean {
    return Math.abs(this.strength - this.goal) > 0.01 || this.surge > 0.02 || this.duck > 0.02 || Math.abs(this.lean) + Math.abs(this.swing) * 0.1 > 0.01;
  }

  /** Size of the flame in board squares, and how far it leans. */
  get shape(): { width: number; height: number; lean: number } {
    return { width: this.flame.scale.x * this.scale.x, height: this.lit > 0.04 ? this.flame.scale.y * this.scale.x : 0, lean: this.lean };
  }

  /** Where the flame meets the wick, in the room. */
  get wick(): Vector3 {
    return this.flame.getWorldPosition(new Vector3());
  }

  /** Flicker, and turn the flat flame towards the viewer. `calm` keeps it still for people who prefer less motion. */
  burn(seconds: number, camera: Camera, calm: boolean): void {
    const step = Math.min(0.05, Math.max(0, seconds - this.last));
    this.last = seconds;
    if (calm) {
      this.strength = this.goal;
      this.surge = this.lean = this.swing = this.duck = 0;
      seconds = 0;
    } else {
      // A flame dies faster than it grows.
      const want = this.goal + this.surge;
      this.strength += (want - this.strength) * (1 - Math.exp(-step / (want < this.strength ? 0.07 : 0.16)));
      this.surge *= Math.exp(-step * 2.6);
      this.duck *= Math.exp(-step * 3.4);
      this.swing += (-this.lean * 260 - this.swing * 5) * step;
      this.lean += this.swing * step;
    }
    // A table that is drawn only now and then must be equally bright each time.
    const w = this.flat ? 0 : waver(seconds);
    const lit = this.lit = Math.max(0, this.strength) * (1 - this.duck * 0.55);
    this.light.intensity = LIGHT * (1 + w * 0.055) * lit;
    this.light.position.x = (this.flat ? 0 : Math.sin(seconds * 1.7) * 0.05) + this.lean * 1.3;
    this.light.position.y = HEIGHT + 1.35 * Math.min(1.5, 0.35 + lit * 0.65);
    this.glow.material.opacity = (0.9 + w * 0.1) * Math.min(1.3, lit);
    this.glow.scale.setScalar(0.7 + 0.3 * lit);
    this.flame.material.uniforms.time.value = seconds;
    this.flame.quaternion.copy(camera.quaternion);
    this.flame.rotateZ(-this.lean);
    this.glow.quaternion.copy(camera.quaternion);
    // Seen from above a flame looks shorter, but never flat.
    const level = Math.sqrt(Math.max(0, 1 - camera.getWorldDirection(new Vector3()).y ** 2));
    this.flame.scale.set(0.8 * Math.min(1.1, lit ** 0.35), 2.15 * (0.6 + 0.4 * level) * lit, 1);
    this.flame.visible = lit > 0.04 && !this.flat;
    this.wax.uniforms.power.value = 0.1 + (0.9 + w * 0.05) * Math.min(1.15, lit);
    this.wax.uniforms.size.value = this.scale.x;

    const out = this.goal === 0 && lit < 0.1;
    this.outSince = out ? this.outSince || this.last : 0;
    const age = this.last - this.outSince;
    this.ember.emissiveIntensity = out ? (this.flat ? 0.9 : 2.6 * Math.exp(-age * 0.5)) : 0.35;
    this.smoke.visible = out && !calm && !this.flat && age < 14;
    this.smoke.material.uniforms.age.value = age;
    this.smoke.quaternion.copy(camera.quaternion);
  }
}
