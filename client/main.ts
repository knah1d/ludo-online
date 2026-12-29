import '@fontsource/tiro-bangla/latin-400.css';
import '@fontsource/hind-siliguri/latin-400.css';
import '@fontsource/hind-siliguri/latin-500.css';
import '@fontsource/hind-siliguri/latin-600.css';
// Fetched by the browser only when Bangla text is on the page.
import '@fontsource/tiro-bangla/bengali-400.css';
import '@fontsource/hind-siliguri/bengali-400.css';
import '@fontsource/hind-siliguri/bengali-600.css';
import './style.css';
import { spotOf } from './board.ts';
import { Chat } from './chat.ts';
import { PIPS } from './textures.ts';
import { CODE_ALPHABET, CODE_LENGTH, TURN_MS, type ErrorCode, type ServerMessage } from '../shared/protocol.ts';
import { capturedAt, destination, HOME, legalMoves, newGame, other, YARD, type Game, type GameEvent, type Seat } from '../shared/rules.ts';
import { Net, session } from './net.ts';
import { chooseGraphics } from './quality.ts';
import { Table, type Route } from './scene.ts';
import { isMuted, play, toggleMute } from './sound.ts';

type Update = Extract<ServerMessage, { t: 'update' }>;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const nameInput = $<HTMLInputElement>('name');
const codeInput = $<HTMLInputElement>('code');
const rollButton = $<HTMLButtonElement>('roll');
const againButton = $<HTMLButtonElement>('again');
const result = $<HTMLDialogElement>('result');
const confirmBox = $<HTMLDialogElement>('confirm');

const ERRORS: Record<ErrorCode, string> = {
  name: 'Enter a nickname first.',
  'not-found': 'No room has that code. Check it with your friend.',
  full: 'That room already has a match going. Ask your friend for a new code.',
  gone: 'That room has closed.',
  busy: 'The server is full right now. Try again in a few minutes.',
  slow: 'Too many messages. Wait a few seconds.',
};

let table: Table;
try {
  table = new Table($<HTMLCanvasElement>('table'));
} catch (err) {
  document.body.innerHTML = '<div class="unsupported"><h2>This browser can’t draw the board</h2><p>Turn on WebGL or hardware acceleration, or try another browser.</p></div>';
  throw err;
}
const net = new Net();
const chat = new Chat({
  send: (text) => net.send({ t: 'chat', text }),
  resized: () => fit(),
});

let mySeat: Seat = 0;
let roomCode = '';
/** We created this room, so we may choose our own rolls. */
let isHost = false;
/** Room code from an invite link, until it is used or turned down. */
let invite: string | null = null;
let online = false;
let latest: Update | null = null;
/** Messages are played one at a time, so animations never overlap. */
const queue: Update[] = [];
let playing = false;
/** Bumped when we leave a room, to drop anything still animating. */
let visit = 0;

// ---------- Screens ----------

type Screen = 'home' | 'waiting' | 'game';

function show(screen: Screen): void {
  document.body.dataset.screen = screen;
  if (screen !== 'game') {
    chat.close();
    result.close();
    confirmBox.close();
    table.highlight([], false);
    table.relight();
    table.setSeat(0);
    table.snap(newGame(0).pawns, 0);
    stopCountdown();
    document.title = TITLE;
  }
  if (screen === 'home') drawHome();
  void stayAwake();
  fit();
}

/** Tell the 3D view which parts of the screen the page is covering. */
function fit(): void {
  const screen = document.body.dataset.screen as Screen;
  const portrait = innerHeight > innerWidth;
  if (screen === 'game') {
    if (chat.typing) return; // the board stays put until the keyboard is gone
    const box = chat.box();
    const side = innerHeight <= 480 ? 184 : 252;
    // In a nearly square window the board is bigger between the controls than beside them.
    if (portrait || (!box && Math.min(innerWidth, innerHeight - 160) > Math.min(innerWidth - side * 2, innerHeight))) {
      const bottom = box ? innerHeight - box.top + 8 : controlOn() ? (portrait ? 146 : 206) : 88;
      return table.setInsets({ top: 72, bottom, left: 3, right: 3 }, 'match');
    }
    const left = box && box.left < innerWidth / 2 ? box.right + 10 : side;
    return table.setInsets({ top: 8, bottom: 8, left, right: side }, 'match');
  }
  const panel = $(screen).getBoundingClientRect();
  if (portrait) {
    // The top of the panel is only a fade, so the board may reach into it.
    return table.setInsets({ top: 84, bottom: Math.min(innerHeight - 220, innerHeight - panel.top - 30), left: 6, right: 6 }, 'menu');
  }
  table.setInsets({ top: Math.min(170, innerHeight * 0.24), bottom: 30, left: panel.right + 24, right: 24 }, 'menu');
}

function drawHome(): void {
  $('lead').textContent = invite
    ? `Your friend is waiting in room ${invite}.`
    : 'Ludo for two friends, each on their own phone.';
  $('create').textContent = invite ? `Join room ${invite}` : 'Create room';
  $('join-form').hidden = invite !== null;
  $('own-room').hidden = invite === null;
  const last = session.tab() ? null : session.lastUsed();
  $('resume').hidden = !last;
  $('resume-code').textContent = last?.code ?? '';
}

function fail(text: string): void {
  $('home-error').textContent = text;
  if (document.body.dataset.screen === 'home') fit();
}

function toHome(message = ''): void {
  visit++;
  queue.length = 0;
  latest = null;
  session.clear();
  isHost = false;
  chat.reset();
  mountControl();
  setControl(false);
  if (!invite) history.replaceState(null, '', '/');
  show('home');
  fail(message);
}

// ---------- Match ----------

function say(text: string): void {
  $('say').textContent = text;
}

const nameOf = (seat: Seat) => latest?.players[seat]?.name ?? 'Your friend';

function describe(ev: GameEvent): string {
  const mine = ev.seat === mySeat;
  const who = mine ? 'You' : nameOf(ev.seat);
  switch (ev.e) {
    case 'start': return mine ? 'You go first' : `${who} goes first`;
    case 'roll': return `${who} rolled ${ev.die}`;
    case 'void': return `Third six in a row. ${mine ? 'Your' : `${who}’s`} turn is over`;
    case 'stuck': return `${who} can’t move`;
    case 'move':
      if (ev.captured !== null) return mine ? `You captured ${nameOf(other(mySeat))}’s pawn` : `${who} captured your pawn`;
      return ev.to === HOME ? `${who} brought a pawn home` : '';
    case 'win': return '';
  }
}

async function perform(ev: GameEvent): Promise<void> {
  if (ev.e === 'start') {
    table.relight();
    table.snap(newGame(0).pawns, ev.seat);
    play('home');
    say(describe(ev));
    wasMyTurn = ev.seat === mySeat;
    if (wasMyTurn) buzz(80);
  }
  if (ev.e === 'roll') {
    say('');
    await table.roll(ev.seat, ev.die);
  }
  const text = describe(ev);
  if (ev.e === 'move') {
    // Not a word before it happens on the board.
    struck = () => {
      say(text);
      buzz(ev.seat === mySeat ? 40 : [80, 50, 200]);
    };
    await table.move(ev);
  }
  if (text) say(text);
  if (ev.e === 'void' || ev.e === 'stuck') await new Promise((r) => setTimeout(r, document.hidden ? 0 : 800));
  if (ev.e === 'win' && playedOut(latest!.game!)) {
    say('');
    drawPlates(latest!);
    await table.finale(ev.seat, ev.seat === mySeat);
  }
}

/** Called when a pawn is knocked over. */
let struck = () => {};
/** Won on the board, and not because the other player left. */
const playedOut = (game: Game) => game.winner !== null && game.pawns[game.winner].every((p) => p === HOME);

/** Sounds and vibrations for what is happening on the table. */
function beat(kind: Parameters<Table['onBeat']>[0], force: number): void {
  switch (kind) {
    case 'capture':
      struck();
      return play('capture', force);
    case 'triumph':
      buzz([60, 60, 60, 60, 220]);
      return play('win');
    case 'out':
      buzz(120);
      play('blow');
      return void setTimeout(play, 900, 'lose');
    case 'relit': return play('match');
    default: return play(kind, force);
  }
}

async function drain(): Promise<void> {
  if (playing) return;
  playing = true;
  while (queue.length) {
    const update = queue.shift()!;
    const here = visit;
    latest = update;
    if (update.events.length) {
      lock();
      result.close();
      for (const ev of update.events) {
        await perform(ev);
        if (here !== visit) break;
      }
    }
    if (here === visit) await settle(update);
  }
  playing = false;
}

/** Bring the page in line with the server once the animation is done. */
async function settle(update: Update): Promise<void> {
  const { game } = update;
  if (!game) return;
  const here = visit;
  if (update.events.length && game.phase !== 'over') await table.passDie(game.turn);
  if (here !== visit) return;
  if (!queue.length) table.snap(game.pawns, game.turn);
  drawPlates(update);
  if (queue.length) return;

  const myTurn = game.turn === mySeat && game.phase !== 'over' && online;
  const moves = myTurn ? legalMoves(game) : [];
  const canRoll = myTurn && game.phase === 'roll';
  if (canRoll && rollButton.disabled) {
    play('turn');
    if (!wasMyTurn) buzz(80);
    const last = wasMyTurn ? update.events.at(-1) : undefined;
    if (!last) say('Your turn. Tap the die');
    else if (last.e === 'start') say(`${describe(last)}. Tap the die`);
    else say([describe(last), 'Roll again'].filter(Boolean).join('. '));
  }
  if (online) wasMyTurn = myTurn;
  document.title = myTurn ? `Your turn. ${TITLE}` : TITLE;
  rollButton.disabled = !canRoll;
  drawPicker(canRoll, canRoll && game.sixes === 2);
  const routes = moves.map((pawn) => routeOf(game, pawn));
  table.highlight(routes, canRoll);
  drawPawnKeys(routes);
  if (moves.length) say(`You rolled ${game.die}. ${routes.some((r) => r.captures) ? 'You can capture' : 'Pick a pawn'}`);
  if (game.phase === 'over') {
    if (playedOut(game)) void table.finale(game.winner!, game.winner === mySeat); // after a refresh
    showResult(update);
  }
}

/** No input while pieces are moving. */
function lock(): void {
  rollButton.disabled = true;
  drawPicker(false, false);
  stopCountdown();
  table.highlight([], false);
  drawPawnKeys([]);
}

function drawPlates(update: Update): void {
  const game = update.game!;
  stopCountdown();
  for (const [id, seat] of [['me', mySeat], ['foe', other(mySeat)]] as const) {
    const plate = $(id);
    const player = update.players[seat];
    const turn = game.phase !== 'over' && game.turn === seat;
    plate.dataset.seat = String(seat);
    plate.classList.toggle('turn', turn);
    plate.querySelector('.who')!.textContent = player?.name ?? 'Left';
    const home = game.pawns[seat].filter((p) => p === HOME).length;
    const sub = plate.querySelector('.sub')!;
    if (player && !player.online) sub.textContent = 'Reconnecting';
    else sub.innerHTML = `<span role="img" aria-label="${home} of 4 home">${[0, 1, 2, 3].map((i) => pawnIcon(i < home)).join('')}</span>`;
    const clock = plate.querySelector<HTMLElement>('.clock')!;
    for (const a of clock.getAnimations()) a.cancel();
    if (turn && update.msLeft !== null) {
      const left = update.msLeft - (performance.now() - arrived.get(update)!);
      clock.animate(
        [{ transform: `scaleX(${Math.max(0, left / TURN_MS)})` }, { transform: 'scaleX(0)' }],
        { duration: Math.max(1, left) },
      );
      startCountdown(plate, performance.now() + left);
    }
  }
  rollButton.dataset.seat = String(mySeat);
  chat.setFriend(update.players[other(mySeat)]?.name ?? null);
}
const pawnIcon = (home: boolean) =>
  `<svg viewBox="0 0 12 16"${home ? ' class="in"' : ''}><path d="M6 1.2a2.6 2.6 0 0 1 1.5 4.7c.2 3 1.1 4.6 2.9 6.6v2.2H1.6v-2.2c1.8-2 2.7-3.6 2.9-6.6A2.6 2.6 0 0 1 6 1.2z"/></svg>`;
const arrived = new WeakMap<Update, number>();

/** Invisible buttons over the movable pawns and the die, for keyboards and screen readers. */
function drawPawnKeys(routes: Route[]): void {
  $('pawn-keys').replaceChildren(...routes.map(({ pawn, captures }) => {
    const button = document.createElement('button');
    const steps = latest!.game!.pawns[mySeat][pawn];
    button.dataset.pawn = String(pawn);
    button.setAttribute('aria-label', steps < 0 ? `Bring out pawn ${pawn + 1}` : `Move pawn ${pawn + 1}, ${steps} squares along${captures ? ', captures' : ''}`);
    button.onclick = () => choose(pawn);
    return button;
  }));
  placePawnKeys();
}

function placePawnKeys(): void {
  const put = (button: HTMLElement, { x, y }: { x: number; y: number }) => {
    button.style.left = `${x}px`;
    button.style.top = `${y}px`;
  };
  for (const button of $('pawn-keys').children as Iterable<HTMLElement>) put(button, table.pawnOnScreen(Number(button.dataset.pawn)));
  put(rollButton, table.trayOnScreen());
}

function showResult({ game, players }: Update): void {
  const won = game!.winner === mySeat;
  const foe = players[other(mySeat)];
  const me = players[mySeat]!;
  const score = playedOut(game!) ? `, 4 – ${game!.pawns[other(game!.winner!)].filter((p) => p === HOME).length}` : '';
  $('result-title').textContent = `${won ? 'You win' : `${foe?.name ?? 'Your friend'} wins`}${score}`;
  $('result-note').textContent = !foe
    ? 'Your friend left the room.'
    : me.ready ? `Waiting for ${foe.name} to play again.`
    : foe.ready ? `${foe.name} wants to play again.`
    : won ? 'All four pawns are home.' : 'Better luck with the next one.';
  againButton.disabled = me.ready;
  againButton.textContent = foe ? 'Play again' : 'Wait here';
  confirmBox.close();
  // Not modal, so the players can still chat.
  if (!result.open) result.show();
}

function routeOf(game: Game, pawn: number): Route {
  const from = game.pawns[mySeat][pawn];
  const to = destination(game, mySeat, pawn, game.die!)!;
  const steps = from === YARD ? [to] : Array.from({ length: to - from }, (_, i) => from + 1 + i);
  return { pawn, path: steps.map((p) => spotOf(mySeat, pawn, p)), captures: capturedAt(game, mySeat, to) !== null };
}

/** Rolls the die. Only the host's picker passes a number. */
function roll(die?: number): void {
  if (rollButton.disabled) return;
  lock();
  net.send(die ? { t: 'roll', die } : { t: 'roll' });
}

// ---------- Turn cues ----------

const TITLE = document.title;
let wasMyTurn = false;

const buzz = (pattern: number | number[]) => { if (!isMuted()) navigator.vibrate?.(pattern); };

let countdown = 0;
/** Counts down the last five seconds on the player's own plate. */
function startCountdown(plate: HTMLElement, end: number): void {
  const chip = plate.querySelector('.chip')!;
  const tick = () => {
    const left = Math.ceil((end - performance.now()) / 1000);
    if (left > 5) {
      countdown = window.setTimeout(tick, end - performance.now() - 5000);
      return;
    }
    if (left <= 0) return;
    plate.classList.add('late');
    chip.textContent = String(left);
    if (plate.id === 'me') {
      play('tick');
      if (left === 5) buzz([60, 60, 60]);
    }
    countdown = window.setTimeout(tick, Math.max(50, end - performance.now() - (left - 1) * 1000));
  };
  tick();
}

function stopCountdown(): void {
  clearTimeout(countdown);
  for (const id of ['me', 'foe']) {
    $(id).classList.remove('late');
    $(id).querySelector('.chip')!.textContent = '';
  }
}

/** Keep a phone from dimming in the middle of a match. Needs HTTPS, and is optional everywhere. */
let wakeLock: WakeLockSentinel | null = null;
async function stayAwake(): Promise<void> {
  const wanted = document.body.dataset.screen !== 'home' && !document.hidden;
  if (!wanted) {
    void wakeLock?.release();
    wakeLock = null;
  } else if (!wakeLock || wakeLock.released) {
    wakeLock = (await navigator.wakeLock?.request('screen').catch(() => null)) ?? null;
  }
}

// ---------- Dice control (room creator only) ----------

const CONTROL_KEY = 'ludo-dice-control';
const controlOn = () => isHost && sessionStorage.getItem(CONTROL_KEY) === '1';

function setControl(on: boolean): void {
  if (on) sessionStorage.setItem(CONTROL_KEY, '1');
  else sessionStorage.removeItem(CONTROL_KEY);
  drawControl();
}

function drawControl(): void {
  const on = controlOn();
  toggle.setAttribute('aria-pressed', String(on));
  picker.hidden = !on;
  $('game').classList.toggle('picking', on);
}

function drawPicker(enabled: boolean, thirdSix: boolean): void {
  for (const face of picker.children as Iterable<HTMLButtonElement>) {
    const ends = thirdSix && face.dataset.die === '6';
    face.disabled = !enabled;
    face.classList.toggle('ends', ends);
    face.setAttribute('aria-label', `Roll ${face.dataset.die}${ends ? ', ends your turn' : ''}`);
  }
}

/** Added to the page only for the host, so the other player's page never contains it. */
const toggle = document.createElement('button');
const picker = document.createElement('div');
function mountControl(): void {
  if (!isHost) {
    toggle.remove();
    picker.remove();
    return;
  }
  $('quit').after(toggle);
  $('roll').before(picker);
  if (picker.childElementCount) return;
  toggle.type = 'button';
  toggle.id = 'dice-control';
  toggle.className = 'tool';
  toggle.title = 'Dice control';
  toggle.setAttribute('aria-label', 'Dice control');
  toggle.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h14v14H5z"/><path class="dots" d="M9 9h.01M12 12h.01M15 15h.01"/></svg>';
  toggle.onclick = () => {
    setControl(!controlOn());
    fit();
  };
  picker.id = 'picker';
  picker.setAttribute('role', 'group');
  picker.setAttribute('aria-label', 'Choose your roll');
  for (const [die, pips] of Object.entries(PIPS)) {
    const face = document.createElement('button');
    face.type = 'button';
    face.dataset.die = die;
    const dots = pips.map(([x, y]) => `<circle cx="${20 + x * 9}" cy="${20 + y * 9}" r="3.8"/>`).join('');
    face.innerHTML = `<svg viewBox="0 0 40 40" aria-hidden="true">${dots}</svg>`;
    face.onclick = () => roll(Number(die));
    picker.append(face);
  }
  drawPicker(false, false);
}

function choose(pawn: number): void {
  lock();
  say('');
  net.send({ t: 'move', pawn });
}

function leave(): void {
  net.send({ t: 'leave' });
  toHome();
}

// ---------- Network ----------

net.onStatus = (on) => {
  online = on;
  chat.setOnline(on);
  $('link').textContent = on ? 'Online' : 'Connecting';
  $('link').classList.toggle('on', on);
  for (const id of ['create', 'join', 'resume-go']) $<HTMLButtonElement>(id).disabled = !on;
  if (document.body.dataset.screen === 'game' && !on) {
    lock();
    say('Connection lost. Reconnecting');
  }
  if (document.body.dataset.screen === 'waiting') $('waiting-note').textContent = on ? '' : 'Connection lost. Reconnecting';
};

net.onReplaced = () => {
  sessionStorage.clear();
  visit++;
  queue.length = 0;
  show('home');
  fail('This match is open in another tab. Reload to come back here.');
  $('resume').hidden = true;
};

net.onMessage = (msg) => {
  if (msg.t === 'error') {
    if (msg.code === 'gone') {
      localStorage.removeItem('ludo-session');
      toHome(invite ? '' : ERRORS.gone);
    } else if (msg.code === 'slow') chat.refused(ERRORS.slow);
    else fail(ERRORS[msg.code]);
    return;
  }
  if (msg.t === 'chat') {
    chat.receive(msg.lines, mySeat, msg.history);
    return;
  }
  if (msg.t === 'joined') {
    mySeat = msg.seat;
    roomCode = msg.code;
    isHost = msg.host === true;
    invite = null;
    mountControl();
    drawControl();
    session.save({ code: msg.code, token: msg.token });
    fail('');
    return;
  }
  arrived.set(msg, performance.now());
  if (!msg.game) {
    visit++;
    queue.length = 0;
    latest = msg;
    $('room-code').textContent = roomCode;
    $('waiting-note').textContent = '';
    show('waiting');
    return;
  }
  if (document.body.dataset.screen !== 'game') {
    show('game');
    say('');
    table.setSeat(mySeat);
    latest = msg;
    lock();
    drawPlates(msg);
  }
  queue.push(msg);
  void drain();
};

// ---------- Controls ----------

nameInput.value = localStorage.getItem('ludo-name') ?? '';
const linked = (new URLSearchParams(location.search).get('room') ?? '').toUpperCase();
if (linked.length === CODE_LENGTH && [...linked].every((c) => CODE_ALPHABET.includes(c))) invite = linked;

function myName(): string | null {
  const name = nameInput.value.trim();
  if (!name) {
    fail(ERRORS.name);
    nameInput.focus();
    return null;
  }
  localStorage.setItem('ludo-name', name);
  return name;
}

$('create-form').onsubmit = (ev) => {
  ev.preventDefault();
  const name = myName();
  if (name) net.send(invite ? { t: 'join', code: invite, name } : { t: 'create', name });
};
$('own-room').onclick = () => {
  invite = null;
  history.replaceState(null, '', '/');
  fail('');
  drawHome();
  fit();
  nameInput.focus();
};
$('join-form').onsubmit = (ev) => {
  ev.preventDefault();
  const name = myName();
  if (!name) return;
  const code = codeInput.value;
  if (code.length !== CODE_LENGTH) {
    fail(`Enter the ${CODE_LENGTH}-character code your friend sent.`);
    codeInput.focus();
    return;
  }
  net.send({ t: 'join', code, name });
};
codeInput.oninput = () => {
  codeInput.value = [...codeInput.value.toUpperCase()].filter((c) => CODE_ALPHABET.includes(c)).join('');
};
$('resume-go').onclick = () => {
  const last = session.lastUsed();
  if (last) net.send({ t: 'rejoin', ...last });
};

async function copy(text: string, done: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // The clipboard API needs HTTPS, which a phone on the home Wi-Fi won't have.
    const box = document.createElement('textarea');
    box.value = text;
    document.body.append(box);
    box.select();
    const ok = document.execCommand('copy');
    box.remove();
    if (!ok) done = 'Copying is blocked here. Read the code out instead.';
  }
  $('waiting-note').textContent = done;
}
$('copy').onclick = () => copy(roomCode, 'Code copied.');
$('share').onclick = async () => {
  const url = `${location.origin}/?room=${roomCode}`;
  if (!navigator.share) return copy(url, 'Link copied. Paste it to your friend.');
  try {
    await navigator.share({ title: 'Ludo', text: `Play ludo with me. Room ${roomCode}`, url });
  } catch (err) {
    if ((err as Error).name !== 'AbortError') await copy(url, 'Link copied. Paste it to your friend.');
  }
};
$('cancel').onclick = leave;

rollButton.onclick = () => roll();
table.onDie = () => roll();
addEventListener('keydown', (ev) => {
  const typing = ev.target instanceof HTMLInputElement || ev.ctrlKey || ev.metaKey || ev.altKey;
  if (controlOn() && !typing && !confirmBox.open && /^[1-6]$/.test(ev.key)) roll(Number(ev.key));
});
table.onPawn = choose;
table.onBeat = beat;
table.onView = placePawnKeys;

const drawMute = () => {
  $('mute').classList.toggle('off', isMuted());
  $('mute').title = isMuted() ? 'Turn sound on' : 'Turn sound off';
  $('mute').setAttribute('aria-label', $('mute').title);
};
$('mute').onclick = () => { toggleMute(); drawMute(); };
drawMute();

const drawGraphics = () => {
  $('graphics').setAttribute('aria-checked', String(table.light));
  $('graphics').querySelector('b')!.textContent = table.light ? 'On' : 'Off';
};
$('graphics').onclick = () => {
  chooseGraphics(!table.light);
  if (!table.light) return table.lighten();
  // The full picture needs a fresh start. Keep what has been typed.
  localStorage.setItem('ludo-name', nameInput.value.trim());
  location.reload();
};
table.onLighten = drawGraphics;
drawGraphics();

$('quit').onclick = () => confirmBox.showModal();
$('stay').onclick = () => confirmBox.close();
$('leave').onclick = leave;
$('go-home').onclick = leave;
againButton.onclick = () => net.send({ t: 'again' });

addEventListener('resize', fit);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) net.connect();
  void stayAwake();
});
void document.fonts.ready.then(fit);

net.onStatus(false);
show('home');
net.connect();
