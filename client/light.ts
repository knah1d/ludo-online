import { CanvasTexture, Group, Mesh, MeshBasicMaterial, Plane, PlaneGeometry, Vector3 } from 'three';

/** The card inside the frame reaches this far from the middle. */
const CARD = 7.5;

/** A soft dark shape, with the foot at the bottom of the picture. */
function shape(paint: (g: CanvasRenderingContext2D, y: number) => void): CanvasTexture {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [64, 160];
  const g = canvas.getContext('2d')!;
  // Only the blurred shadow of the shape lands on the canvas. The shape itself is drawn above it.
  g.shadowColor = '#000';
  g.shadowBlur = 7;
  g.shadowOffsetY = 400;
  paint(g, -400);
  // Fainter and softer away from the foot.
  g.globalCompositeOperation = 'destination-in';
  g.shadowColor = 'transparent';
  const fade = g.createLinearGradient(0, 160, 0, 0);
  fade.addColorStop(0, 'rgb(0 0 0 / .72)');
  fade.addColorStop(1, 'rgb(0 0 0 / .42)');
  g.fillStyle = fade;
  g.fillRect(0, 0, 64, 160);
  return new CanvasTexture(canvas);
}

/** Shadows cast by the candle, drawn as flat shapes instead of being worked out by the graphics chip. */
export class PaintedShadows extends Group {
  private readonly form = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(0, 0, -0.5);
  private readonly paints: Record<'pawn' | 'die', MeshBasicMaterial>;

  constructor() {
    super();
    // Nothing falls beyond the card, where the frame would hide it.
    const edges = [new Vector3(1, 0, 0), new Vector3(-1, 0, 0), new Vector3(0, 0, 1), new Vector3(0, 0, -1)].map((n) => new Plane(n, CARD));
    const paint = (map: CanvasTexture) => new MeshBasicMaterial({ map, color: '#1c0d05', transparent: true, depthWrite: false, clippingPlanes: edges });
    this.paints = {
      pawn: paint(shape((g, y) => {
        g.beginPath();
        g.ellipse(32, y + 134, 22, 16, 0, 0, Math.PI * 2);
        g.ellipse(32, y + 26, 13, 17, 0, 0, Math.PI * 2);
        g.fill();
        g.beginPath();
        g.moveTo(14, y + 128);
        g.quadraticCurveTo(25, y + 96, 25, y + 40);
        g.lineTo(39, y + 40);
        g.quadraticCurveTo(39, y + 96, 50, y + 128);
        g.fill();
      })),
      die: paint(shape((g, y) => g.fillRect(9, y + 10, 46, 140))),
    };
  }

  addPiece(kind: 'pawn' | 'die'): Mesh {
    const mark = new Mesh(this.form, this.paints[kind]);
    mark.position.y = 0.009 + this.children.length * 0.0002;
    this.add(mark);
    return mark;
  }

  /** Stretch a shadow from where the light puts the piece's foot to where it puts its head. All in board space. */
  cast(mark: Mesh, foot: Vector3, head: Vector3, radius: number, light: Vector3): void {
    const spread = (p: Vector3) => light.y / Math.max(1.5, light.y - p.y);
    const [near, far] = [spread(foot), spread(head)];
    const [x0, z0] = [light.x + (foot.x - light.x) * near, light.z + (foot.z - light.z) * near];
    const [x1, z1] = [light.x + (head.x - light.x) * far, light.z + (head.z - light.z) * far];
    let [dx, dz] = [x1 - x0, z1 - z0];
    let length = Math.hypot(dx, dz);
    if (length < 0.05) [dx, dz, length] = [x0 - light.x, z0 - light.z, Math.hypot(x0 - light.x, z0 - light.z) || 1];
    [dx, dz] = [dx / length, dz / length];
    const back = radius * near;
    mark.position.x = x0 - dx * back;
    mark.position.z = z0 - dz * back;
    mark.rotation.y = Math.atan2(-dx, -dz);
    mark.scale.set(radius * 2.9 * ((near + far) / 2), 1, Math.hypot(x1 - x0, z1 - z0) + back + radius * far * 0.8);
  }
}

/** The flame as a small picture over the canvas, so that it can flicker without the table being drawn again. */
export class FlameLayer {
  private readonly root = document.createElement('div');
  private readonly flame = document.createElement('i');
  private readonly smoke = document.createElement('i');

  constructor(canvas: HTMLCanvasElement) {
    this.root.className = 'candle-top';
    this.root.setAttribute('aria-hidden', 'true');
    this.flame.className = 'flame';
    this.smoke.className = 'smoke';
    this.root.append(this.flame, this.smoke);
    canvas.after(this.root);
  }

  /** `x` and `y` are the wick on the page, `unit` is one board square in pixels. */
  place(x: number, y: number, unit: number, flame: { width: number; height: number; lean: number }, out: boolean): void {
    this.root.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    this.flame.style.width = `${(flame.width * unit).toFixed(1)}px`;
    this.flame.style.height = `${(flame.height * unit).toFixed(1)}px`;
    this.flame.style.rotate = `${flame.lean.toFixed(3)}rad`;
    this.flame.hidden = flame.height < 0.1;
    this.smoke.style.width = `${(4.4 * unit).toFixed(1)}px`;
    this.smoke.style.height = `${(9 * unit).toFixed(1)}px`;
    this.smoke.hidden = !out;
  }
}
