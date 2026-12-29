/** Weak phones get light mode: the same table, drawn far more cheaply. Each device decides for itself. */
const LIGHT = 'ludo-light';
const DRAWING = 'ludo-drawing';
const CHOICE = 'ludo-graphics';
/** After this long, a device that once struggled gets another chance at the full picture. */
const MEMORY_MS = 30 * 24 * 3600_000;

export function rememberLight(): void {
  localStorage.setItem(LIGHT, String(Date.now()));
}

/** What the player picked on the home screen. It beats anything the device is judged to need. */
export function chooseGraphics(light: boolean): void {
  localStorage.setItem(CHOICE, light ? 'light' : 'full');
}
export const choseFull = () => localStorage.getItem(CHOICE) === 'full';

export function startsLight(): boolean {
  // If the phone killed this page while it was on screen, it never got to clear the mark.
  if (sessionStorage.getItem(DRAWING) && matchMedia('(pointer: coarse)').matches) rememberLight();
  const mark = () => (document.hidden ? sessionStorage.removeItem(DRAWING) : sessionStorage.setItem(DRAWING, '1'));
  mark();
  document.addEventListener('visibilitychange', mark);
  addEventListener('pageshow', mark);
  addEventListener('pagehide', () => sessionStorage.removeItem(DRAWING));

  if (localStorage.getItem(CHOICE)) return !choseFull();
  // In GB, rounded. Only some browsers tell.
  const memory = (navigator as { deviceMemory?: number }).deviceMemory;
  return (memory !== undefined && memory <= 2) || Date.now() - Number(localStorage.getItem(LIGHT) ?? 0) < MEMORY_MS;
}
