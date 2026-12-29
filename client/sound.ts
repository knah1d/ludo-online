/** Short wooden knocks and chimes, generated in the browser. */
export type Sound = 'hop' | 'knock' | 'capture' | 'home' | 'turn' | 'tick' | 'message' | 'win' | 'lose';

const KEY = 'ludo-muted';
let muted = localStorage.getItem(KEY) === '1';
let ctx: AudioContext | null = null;

// Browsers only allow sound after the first tap or key press.
for (const type of ['pointerdown', 'keydown']) {
  addEventListener(type, () => {
    ctx ??= new AudioContext();
    void ctx.resume();
  });
}

export const isMuted = () => muted;
export function toggleMute(): void {
  muted = !muted;
  localStorage.setItem(KEY, muted ? '1' : '0');
}

function tone(freq: number, delay: number, length: number, volume: number, type: OscillatorType = 'sine', slideTo = freq) {
  const t = ctx!.currentTime + delay;
  const osc = ctx!.createOscillator();
  const gain = ctx!.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  osc.frequency.exponentialRampToValueAtTime(slideTo, t + length);
  gain.gain.setValueAtTime(volume, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + length);
  osc.connect(gain).connect(ctx!.destination);
  osc.start(t);
  osc.stop(t + length);
}

export function play(sound: Sound): void {
  if (muted || document.hidden || ctx?.state !== 'running') return;
  switch (sound) {
    case 'hop': return tone(520, 0, 0.07, 0.16, 'triangle', 300);
    case 'knock': return tone(210 + Math.random() * 60, 0, 0.09, 0.3, 'triangle', 90);
    case 'capture': tone(420, 0, 0.35, 0.25, 'sawtooth', 70); return tone(120, 0.02, 0.2, 0.35, 'triangle', 50);
    case 'home': return [660, 880, 1320].forEach((f, i) => tone(f, i * 0.09, 0.35, 0.16));
    case 'turn': return tone(740, 0, 0.16, 0.1);
    case 'message': tone(880, 0, 0.1, 0.09); return tone(1175, 0.08, 0.14, 0.09);
    case 'tick': return tone(980, 0, 0.05, 0.08, 'square');
    case 'win': return [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, i * 0.12, 0.5, 0.18));
    case 'lose': return [440, 370, 294].forEach((f, i) => tone(f, i * 0.18, 0.5, 0.14));
  }
}
