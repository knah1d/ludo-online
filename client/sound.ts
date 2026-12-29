import flameUrl from './assets/flame.wav';
import woodUrl from './assets/wood.wav';

/** Recorded wooden knocks for the pieces, and chimes generated in the browser. */
export type Sound = 'tap' | 'knock' | 'fall' | 'capture' | 'blow' | 'match' | 'home' | 'turn' | 'tick' | 'message' | 'win' | 'lose';

const KEY = 'ludo-muted';
let muted = localStorage.getItem(KEY) === '1';
let ctx: AudioContext | null = null;
/** Seven recordings by Kenney (kenney.nl, CC0), one after another: three of a die, three of a pawn, one of a falling pawn. */
let wood: AudioBuffer | null = null;
const TAKE = 0.16;
/** A candle blown out (JacobEmanuelMadrid), then a match being lit (squareal). Both from freesound.org, CC0. */
let flame: AudioBuffer | null = null;
const BLOW = 0.55;

// Browsers only allow sound after the first tap or key press.
for (const type of ['pointerdown', 'keydown']) {
  addEventListener(type, () => {
    if (!ctx) {
      ctx = new AudioContext();
      void loadRecordings(ctx);
    }
    void ctx.resume();
  });
}

export const isMuted = () => muted;
export function toggleMute(): void {
  muted = !muted;
  localStorage.setItem(KEY, muted ? '1' : '0');
}

async function loadRecordings(ctx: AudioContext): Promise<void> {
  const load = async (url: string) => ctx.decodeAudioData(await (await fetch(url)).arrayBuffer());
  try {
    [wood, flame] = await Promise.all([load(woodUrl), load(flameUrl)]);
  } catch {
    // The match is fine without them.
  }
}

function playPart(recording: AudioBuffer | null, start: number, length: number, volume: number, rate = 1) {
  if (!recording) return;
  const source = ctx!.createBufferSource();
  const gain = ctx!.createGain();
  source.buffer = recording;
  source.playbackRate.value = rate;
  gain.gain.value = volume;
  source.connect(gain).connect(ctx!.destination);
  source.start(0, start, length);
}

/** Play one of the wooden recordings, a little higher or lower each time so that no two sound the same. */
function knock(first: number, takes: number, volume: number, rate = 1) {
  playPart(wood, (first + Math.floor(Math.random() * takes)) * TAKE, TAKE, volume, rate * (0.93 + Math.random() * 0.14));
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
    case 'capture': knock(6, 1, 0.95, 0.62); return tone(110, 0, 0.18, 0.4 * force, 'sine', 48);
    case 'blow': return playPart(flame, 0, BLOW, 0.7);
    case 'match': return playPart(flame, BLOW, 1.2, 0.5);
    case 'home': return [660, 880, 1320].forEach((f, i) => tone(f, i * 0.09, 0.35, 0.16));
    case 'turn': return tone(740, 0, 0.16, 0.1);
    case 'message': tone(880, 0, 0.1, 0.09); return tone(1175, 0.08, 0.14, 0.09);
    case 'tick': return tone(980, 0, 0.05, 0.08, 'square');
    case 'win': return [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, i * 0.12, 0.5, 0.18));
    case 'lose': return [440, 370, 294].forEach((f, i) => tone(f, i * 0.18, 0.5, 0.14));
  }
}
