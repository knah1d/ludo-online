import { CanvasTexture, SRGBColorSpace, type Texture } from 'three';
import { SAFE_CELLS } from '../shared/rules.ts';
import { TRACK, type Spot } from './board.ts';

export const COLOURS = { red: '#c9252f', yellow: '#f2b530', green: '#1f8a55', blue: '#2a62b8', ivory: '#fbf0d9', ink: '#1d2048' };

function draw(size: number, paint: (g: CanvasRenderingContext2D) => void): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  paint(canvas.getContext('2d')!);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

function star(g: CanvasRenderingContext2D, x: number, y: number, r: number) {
  g.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const d = i % 2 ? r * 0.45 : r;
    g.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
  }
  g.closePath();
}

export function boardTexture(): Texture {
  const u = 100;
  const { red, yellow, green, blue, ivory, ink } = COLOURS;
  return draw(15 * u, (g) => {
    g.fillStyle = ivory;
    g.fillRect(0, 0, 15 * u, 15 * u);

    const cell = ([c, r]: Spot, fill: string) => {
      g.fillStyle = fill;
      g.fillRect(c * u, r * u, u, u);
      g.strokeStyle = '#5d5470';
      g.lineWidth = 3;
      g.strokeRect(c * u, r * u, u, u);
    };
    for (const spot of TRACK) cell(spot, ivory);
    const routes: [string, number, (k: number) => Spot][] = [
      [red, 0, (k) => [k, 7]], [green, 13, (k) => [7, k]],
      [yellow, 26, (k) => [14 - k, 7]], [blue, 39, (k) => [7, 14 - k]],
    ];
    for (const [colour, start, column] of routes) {
      cell(TRACK[start], colour);
      for (let k = 1; k <= 5; k++) cell(column(k), colour);
    }
    for (const n of SAFE_CELLS) {
      const [c, r] = TRACK[n];
      star(g, (c + 0.5) * u, (r + 0.53) * u, u * 0.33);
      if (n % 13 === 0) { g.fillStyle = ivory; g.fill(); }
      else { g.strokeStyle = ink; g.lineWidth = 6; g.lineJoin = 'round'; g.stroke(); }
    }

    const wedges: [string, number, number, number, number][] = [
      [red, 6, 9, 6, 6], [green, 6, 6, 9, 6], [yellow, 9, 6, 9, 9], [blue, 9, 9, 6, 9],
    ];
    for (const [colour, x1, y1, x2, y2] of wedges) {
      g.beginPath();
      g.moveTo(7.5 * u, 7.5 * u);
      g.lineTo(x1 * u, y1 * u);
      g.lineTo(x2 * u, y2 * u);
      g.closePath();
      g.fillStyle = colour;
      g.fill();
      g.strokeStyle = ivory;
      g.lineWidth = 5;
      g.stroke();
    }

    const yard = (c: number, r: number, colour: string, tray: boolean) => {
      g.fillStyle = colour;
      g.fillRect(c * u, r * u, 6 * u, 6 * u);
      g.fillStyle = ivory;
      g.beginPath();
      g.roundRect((c + 0.85) * u, (r + 0.85) * u, 4.3 * u, 4.3 * u, 0.5 * u);
      g.fill();
      if (tray) {
        g.strokeStyle = colour;
        g.lineWidth = 9;
        g.lineCap = 'round';
        g.setLineDash([26, 24]);
        g.beginPath();
        g.arc((c + 3) * u, (r + 3) * u, 1.62 * u, 0, Math.PI * 2);
        g.stroke();
        g.setLineDash([]);
      } else {
        for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
          g.beginPath();
          g.arc((c + 3 + dx * 0.95) * u, (r + 3 + dy * 0.95) * u, 0.56 * u, 0, Math.PI * 2);
          g.fillStyle = colour;
          g.fill();
        }
      }
    };
    yard(0, 0, red, false);
    yard(9, 9, yellow, false);
    yard(9, 0, green, true);
    yard(0, 9, blue, true);
  });
}

/** Kantha quilt: rows of running stitch echoing outwards from the board. */
export function clothTexture(units: number): Texture {
  const size = 2048;
  const s = size / units;
  return draw(size, (g) => {
    g.fillStyle = '#262b66';
    g.fillRect(0, 0, size, size);
    g.translate(size / 2, size / 2);
    g.lineCap = 'round';
    const threads = ['#e9ddc4', '#e9ddc4', '#d9545a', '#e9ddc4', '#e9ddc4', '#eab54a'];
    g.lineWidth = 0.085 * s;
    let n = 0;
    for (let half = 8.7; half < units * 0.7; half += 0.62, n++) {
      g.strokeStyle = threads[n % threads.length];
      g.globalAlpha = 0.62;
      g.setLineDash([0.34 * s, 0.3 * s]);
      g.lineDashOffset = (n % 2) * 0.32 * s;
      g.beginPath();
      g.roundRect(-half * s, -half * s, half * 2 * s, half * 2 * s, (half - 7.6) * s);
      g.stroke();
    }
    // Lotus patches in the four corners and along each side.
    const lotus = (x: number, y: number, r: number) => {
      g.save();
      g.translate(x * s, y * s);
      g.globalAlpha = 1;
      g.setLineDash([]);
      g.fillStyle = '#262b66';
      g.beginPath();
      g.arc(0, 0, r * 1.16 * s, 0, Math.PI * 2);
      g.fill();
      for (const [count, len, colour] of [[12, 1, '#d9545a'], [8, 0.66, '#eab54a']] as const) {
        for (let i = 0; i < count; i++) {
          g.save();
          g.rotate((i / count) * Math.PI * 2);
          g.beginPath();
          g.moveTo(0, 0);
          g.quadraticCurveTo(r * 0.3 * s, -r * len * 0.6 * s, 0, -r * len * s);
          g.quadraticCurveTo(-r * 0.3 * s, -r * len * 0.6 * s, 0, 0);
          g.fillStyle = colour;
          g.fill();
          g.strokeStyle = '#262b66';
          g.lineWidth = 0.07 * s;
          g.stroke();
          g.restore();
        }
      }
      g.beginPath();
      g.arc(0, 0, r * 0.17 * s, 0, Math.PI * 2);
      g.fillStyle = '#e9ddc4';
      g.fill();
      g.restore();
    };
    for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) lotus(x * 11.4, y * 11.4, 2);
    for (const [x, y] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) lotus(x * 12.2, y * 12.2, 1.5);
    g.globalAlpha = 1;
    // Fade to transparent, so the cloth has no visible edge.
    const fade = g.createRadialGradient(0, 0, 12 * s, 0, 0, units * 0.5 * s);
    fade.addColorStop(0, 'rgb(0 0 0 / 0)');
    fade.addColorStop(1, 'rgb(0 0 0 / 1)');
    g.globalCompositeOperation = 'destination-out';
    g.fillStyle = fade;
    g.fillRect(-size / 2, -size / 2, size, size);
  });
}

export function woodTexture(): Texture {
  return draw(512, (g) => {
    g.fillStyle = '#6e3a1e';
    g.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 170; i++) {
      const y = Math.random() * 512;
      g.strokeStyle = Math.random() < 0.5 ? 'rgb(48 20 8 / .28)' : 'rgb(168 98 54 / .22)';
      g.lineWidth = 1 + Math.random() * 3;
      g.beginPath();
      g.moveTo(0, y);
      g.bezierCurveTo(170, y + Math.random() * 14 - 7, 340, y + Math.random() * 14 - 7, 512, y);
      g.stroke();
    }
  });
}

export const PIPS: Record<number, [number, number][]> = {
  1: [[0, 0]],
  2: [[-1, -1], [1, 1]],
  3: [[-1, -1], [0, 0], [1, 1]],
  4: [[-1, -1], [1, -1], [-1, 1], [1, 1]],
  5: [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]],
  6: [[-1, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [1, 1]],
};

export function pipTexture(value: number): Texture {
  return draw(256, (g) => {
    g.fillStyle = '#fffaf0';
    g.fillRect(0, 0, 256, 256);
    g.fillStyle = value === 1 || value === 6 ? COLOURS.red : COLOURS.ink;
    for (const [x, y] of PIPS[value]) {
      g.beginPath();
      g.arc(128 + x * 58, 128 + y * 58, value === 1 ? 38 : 25, 0, Math.PI * 2);
      g.fill();
    }
  });
}
