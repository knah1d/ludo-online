import woodUrl from './assets/wood.wav';

/** Recorded wooden knocks for the pieces, and chimes generated in the browser. */
export type Sound = 'tap' | 'knock' | 'fall' | 'home' | 'turn' | 'tick' | 'message' | 'win' | 'lose';

const KEY = 'ludo-muted';
let muted = localStorage.getItem(KEY) === '1';
let ctx: AudioContext | null = null;
/** Seven recordings by Kenney (kenney.nl, CC0), one after another: three of a die, three of a pawn, one of a falling pawn. */
let wood: AudioBuffer | null = null;
const TAKE = 0.16;

// Browsers only allow sound after the first tap or key press.
for (const type of ['pointerdown', 'keydown']) {
  addEventListener(type, () => {
    if (!ctx) {
      ctx = new AudioContext();
      void loadWood(ctx);
    }
    void ctx.resume();
  });
}

export const isMuted = () => muted;
export function toggleMute(): void {
  muted = !muted;
  localStorage.setItem(KEY, muted ? '1' : '0');
}

async function loadWood(ctx: AudioContext): Promise<void> {
  try {
    wood = await ctx.decodeAudioData(await (await fetch(woodUrl)).arrayBuffer());
  } catch {
    // The match is fine without it.
  }
}

/** Play one of the recordings, a little higher or lower each time so that no two sound the same. */
function knock(first: number, takes: number, volume: number) {
  if (!wood) return;
  const source = ctx!.createBufferSource();
  const gain = ctx!.createGain();
  source.buffer = wood;
  source.playbackRate.value = 0.93 + Math.random() * 0.14;
  gain.gain.value = volume;
  source.connect(gain).connect(ctx!.destination);
  source.start(0, (first + Math.floor(Math.random() * takes)) * TAKE, TAKE);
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

/** Force, from 0 to 1, is how hard a piece hits the board. */
export function play(sound: Sound, force = 1): void {
  if (muted || document.hidden || ctx?.state !== 'running') return;
  switch (sound) {
    case 'knock': return knock(0, 3, 0.1 + 0.75 * force);
    case 'tap': return knock(3, 3, 0.5 * force);
    case 'fall': return knock(6, 1, 0.75 * force);
    case 'home': return [660, 880, 1320].forEach((f, i) => tone(f, i * 0.09, 0.35, 0.16));
    case 'turn': return tone(740, 0, 0.16, 0.1);
    case 'message': tone(880, 0, 0.1, 0.09); return tone(1175, 0.08, 0.14, 0.09);
    case 'tick': return tone(980, 0, 0.05, 0.08, 'square');
    case 'win': return [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, i * 0.12, 0.5, 0.18));
    case 'lose': return [440, 370, 294].forEach((f, i) => tone(f, i * 0.18, 0.5, 0.14));
  }
}
