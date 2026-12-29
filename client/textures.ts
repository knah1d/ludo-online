import { CanvasTexture, SRGBColorSpace, type Texture } from 'three';
import { SAFE_CELLS } from '../shared/rules.ts';
import { TRACK, type Spot } from './board.ts';

/** Printing inks on cream card. */
const INK = { red: '#b3262a', yellow: '#efbd35', green: '#25804f', blue: '#2f68b8', card: '#f3e8d0', line: '#3a2c25' };

type Pen = CanvasRenderingContext2D;

function draw(size: number, colour: boolean, paint: (g: Pen) => void): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  paint(canvas.getContext('2d')!);
  const texture = new CanvasTexture(canvas);
  if (colour) texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** Repeatable, so both players see the same scuffs. */
function dice(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

function print(g: Pen, u: number): void {
  const { red, yellow, green, blue, card, line } = INK;
  const size = 15 * u;
  const thin = u * 0.02;
  const outline = (width = thin) => { g.strokeStyle = line; g.lineWidth = width; g.stroke(); };
  g.fillStyle = card;
  g.fillRect(0, 0, size, size);

  const cell = ([c, r]: Spot, fill: string) => {
    g.fillStyle = fill;
    g.fillRect(c * u, r * u, u, u);
    g.strokeStyle = line;
    g.lineWidth = thin;
    g.strokeRect(c * u, r * u, u, u);
  };
  for (const spot of TRACK) cell(spot, card);
  const routes: [string, number, (k: number) => Spot][] = [
    [red, 0, (k) => [k, 7]], [green, 13, (k) => [7, k]], [yellow, 26, (k) => [14 - k, 7]], [blue, 39, (k) => [7, 14 - k]],
  ];
  for (const [colour, start, column] of routes) {
    cell(TRACK[start], colour);
    for (let k = 1; k <= 5; k++) cell(column(k), colour);
  }
  for (const n of SAFE_CELLS) {
    const [c, r] = TRACK[n];
    g.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const d = u * (i % 2 ? 0.15 : 0.34);
      g.lineTo((c + 0.5) * u + Math.cos(a) * d, (r + 0.53) * u + Math.sin(a) * d);
    }
    g.closePath();
    g.fillStyle = n % 13 === 0 ? card : '#6d5a4c';
    g.fill();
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
    outline();
  }

  const yard = (c: number, r: number, colour: string, tray: boolean) => {
    g.beginPath();
    g.rect(c * u, r * u, 6 * u, 6 * u);
    g.fillStyle = colour;
    g.fill();
    outline();
    g.strokeStyle = card;
    g.lineWidth = u * 0.025;
    g.strokeRect((c + 0.42) * u, (r + 0.42) * u, 5.16 * u, 5.16 * u);
    g.beginPath();
    g.roundRect((c + 0.85) * u, (r + 0.85) * u, 4.3 * u, 4.3 * u, 0.35 * u);
    g.fillStyle = card;
    g.fill();
    outline();
    const x = (c + 3) * u;
    const y = (r + 3) * u;
    if (tray) {
      for (const [radius, width] of [[1.75, 0.045], [1.6, 0.018]]) {
        g.beginPath();
        g.arc(x, y, radius * u, 0, Math.PI * 2);
        g.strokeStyle = colour;
        g.lineWidth = width * u;
        g.stroke();
      }
      for (let i = 0; i < 16; i++) {
        g.save();
        g.translate(x, y);
        g.rotate((i / 16) * Math.PI * 2);
        g.beginPath();
        g.ellipse(0, -1.38 * u, 0.07 * u, 0.15 * u, 0, 0, Math.PI * 2);
        g.fillStyle = colour;
        g.fill();
        g.restore();
      }
      return;
    }
    for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      g.beginPath();
      g.arc(x + dx * 0.95 * u, y + dy * 0.95 * u, 0.56 * u, 0, Math.PI * 2);
      g.fillStyle = colour;
      g.fill();
      outline();
    }
  };
  yard(0, 0, red, false);
  yard(9, 9, yellow, false);
  yard(9, 0, green, true);
  yard(0, 9, blue, true);
}

/** Years of handling: uneven ink, grubby patches, scratches, and colour rubbed off along the fold. */
function age(g: Pen, u: number): void {
  const size = 15 * u;
  const rnd = dice(7);
  const pixels = g.getImageData(0, 0, size, size);
  const d = pixels.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (rnd() - 0.5) * 15;
    d[i] += n;
    d[i + 1] += n;
    d[i + 2] += n;
  }
  g.putImageData(pixels, 0, 0);
  for (let i = 0; i < 90; i++) {
    const [x, y, r] = [rnd() * size, rnd() * size, (0.4 + rnd() * 2.2) * u];
    const tone = rnd() < 0.6 ? '88 58 28' : '255 244 220';
    const patch = g.createRadialGradient(x, y, 0, x, y, r);
    patch.addColorStop(0, `rgb(${tone} / ${0.03 + rnd() * 0.05})`);
    patch.addColorStop(1, `rgb(${tone} / 0)`);
    g.fillStyle = patch;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  g.lineCap = 'round';
  for (let i = 0; i < 70; i++) {
    const [x, y, a, l] = [rnd() * size, rnd() * size, rnd() * 7, (0.2 + rnd() * 1.1) * u];
    g.strokeStyle = `rgb(255 246 226 / ${0.1 + rnd() * 0.22})`;
    g.lineWidth = (0.005 + rnd() * 0.01) * u;
    g.beginPath();
    g.moveTo(x, y);
    g.quadraticCurveTo(x + Math.cos(a) * l * 0.5 + rnd() * 0.07 * u, y + Math.sin(a) * l * 0.5, x + Math.cos(a) * l, y + Math.sin(a) * l);
    g.stroke();
  }
  const fold = size / 2;
  for (let y = 0; y < size; y += 3) {
    g.fillStyle = `rgb(240 228 202 / ${0.25 + rnd() * 0.5})`;
    g.fillRect(fold - (0.012 + rnd() * 0.02) * u, y, (0.016 + rnd() * 0.03) * u, 3);
  }
  g.fillStyle = 'rgb(45 28 16 / .55)';
  g.fillRect(fold - 0.006 * u, 0, 0.012 * u, size);
}

/** `u` is the number of pixels per square. */
export const boardTexture = (u: number): Texture => draw(15 * u, true, (g) => {
  print(g, u);
  age(g, u);
});

/** Card grain, with a groove where the board folds. */
export const cardBump = (): Texture => draw(512, false, (g) => {
  const rnd = dice(11);
  const pixels = g.createImageData(512, 512);
  for (let i = 0; i < pixels.data.length; i += 4) {
    pixels.data.fill(128 + (rnd() - 0.5) * 26, i, i + 3);
    pixels.data[i + 3] = 255;
  }
  g.putImageData(pixels, 0, 0);
  const groove = g.createLinearGradient(253, 0, 259, 0);
  groove.addColorStop(0, 'rgb(0 0 0 / 0)');
  groove.addColorStop(0.5, 'rgb(0 0 0 / 1)');
  groove.addColorStop(1, 'rgb(0 0 0 / 0)');
  g.fillStyle = groove;
  g.fillRect(253, 0, 6, 512);
});

/** Round soft shadow where a piece touches the board. */
export const contactTexture = (): Texture => draw(128, false, (g) => {
  const r = g.createRadialGradient(64, 64, 10, 64, 64, 64);
  r.addColorStop(0, 'rgb(0 0 0 / .8)');
  r.addColorStop(0.55, 'rgb(0 0 0 / .32)');
  r.addColorStop(1, 'rgb(0 0 0 / 0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
});

/** Soft square shadow for the gap under the frame. */
export const underTexture = (): Texture => draw(256, false, (g) => {
  // Drawn far off to the side, so only the blurred shadow lands on the canvas.
  g.shadowColor = '#000';
  g.shadowBlur = 34;
  g.shadowOffsetX = 1000;
  g.fillRect(34 - 1000, 34, 188, 188);
});

export const PIPS: Record<number, [number, number][]> = {
  1: [[0, 0]],
  2: [[-1, -1], [1, 1]],
  3: [[-1, -1], [0, 0], [1, 1]],
  4: [[-1, -1], [1, -1], [-1, 1], [1, 1]],
  5: [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]],
  6: [[-1, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [1, 1]],
};

/** A die face, either its colour or the depth of the drilled pips. */
export const pipTexture = (value: number, depth: boolean): Texture => draw(256, !depth, (g) => {
  g.fillStyle = depth ? '#fff' : '#f3ead6';
  g.fillRect(0, 0, 256, 256);
  const paint = value === 1 ? '#9c171c' : '#17120f';
  const radius = value === 1 ? 36 : 25;
  for (const [x, y] of PIPS[value]) {
    const [cx, cy] = [128 + x * 56, 128 + y * 56];
    const hole = g.createRadialGradient(cx, cy, radius * 0.5, cx, cy, radius);
    hole.addColorStop(0, depth ? '#000' : paint);
    hole.addColorStop(0.85, depth ? '#444' : paint);
    hole.addColorStop(1, depth ? '#fff' : '#6b5b4a');
    g.fillStyle = hole;
    g.beginPath();
    g.arc(cx, cy, radius, 0, Math.PI * 2);
    g.fill();
  }
});
