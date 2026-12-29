import '@fontsource/baloo-da-2/latin-600.css';
import '@fontsource/baloo-da-2/latin-700.css';
import '@fontsource/hind-siliguri/latin-400.css';
import '@fontsource/hind-siliguri/latin-500.css';
import '@fontsource/hind-siliguri/latin-600.css';
import './style.css';
import { CODE_ALPHABET, CODE_LENGTH, TURN_MS, type ErrorCode, type ServerMessage } from '../shared/protocol.ts';
import { HOME, legalMoves, newGame, other, type GameEvent, type Seat } from '../shared/rules.ts';
import { Net, session } from './net.ts';
import { Table } from './scene.ts';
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
};

let table: Table;
try {
  table = new Table($<HTMLCanvasElement>('table'));
} catch (err) {
  document.body.innerHTML = '<div class="unsupported"><h2>This browser can’t draw the board</h2><p>Turn on WebGL or hardware acceleration, or try another browser.</p></div>';
  throw err;
}
const net = new Net();

let mySeat: Seat = 0;
let roomCode = '';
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
    result.close();
    confirmBox.close();
    table.highlight([], false);
    table.setSeat(0);
    table.snap(newGame(0).pawns, 0);
  }
  if (screen === 'home') showResume();
  fit();
}

/** Tell the 3D view which parts of the screen the page is covering. */
function fit(): void {
  const screen = document.body.dataset.screen as Screen;
  const portrait = innerHeight > innerWidth;
  if (screen === 'game') {
    if (portrait) return table.setInsets({ top: 92, bottom: 132, left: 6, right: 6 });
    const side = innerHeight <= 480 ? 190 : 270;
    return table.setInsets({ top: 14, bottom: 14, left: side, right: side });
  }
  const panel = $(screen).getBoundingClientRect();
  if (innerWidth <= 860 || portrait) {
    return table.setInsets({ top: 16, bottom: Math.min(innerHeight - 150, innerHeight - panel.top + 12), left: 16, right: 16 });
  }
  table.setInsets({ top: 40, bottom: 40, left: panel.right + 30, right: 40 });
}

function showResume(): void {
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
  history.replaceState(null, '', '/');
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
      if (ev.captured !== null) return `${who} captured a pawn`;
      return ev.to === HOME ? `${who} brought a pawn home` : '';
    case 'win': return '';
  }
}

async function perform(ev: GameEvent): Promise<void> {
  if (ev.e === 'start') table.snap(newGame(0).pawns, ev.seat);
  if (ev.e === 'roll') {
    say('');
    await table.roll(ev.seat, ev.die);
  }
  const text = describe(ev);
  if (text) say(text);
  if (ev.e === 'move') await table.move(ev);
  if (ev.e === 'void' || ev.e === 'stuck') await new Promise((r) => setTimeout(r, document.hidden ? 0 : 800));
  if (ev.e === 'win') play(ev.seat === mySeat ? 'win' : 'lose');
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
  if (canRoll && rollButton.disabled) play('turn');
  rollButton.disabled = !canRoll;
  table.highlight(moves, canRoll);
  drawPawnKeys(moves);
  if (moves.length) say(`You rolled ${game.die}. Pick a pawn`);
  if (game.phase === 'over') showResult(update);
}

/** No input while pieces are moving. */
function lock(): void {
  rollButton.disabled = true;
  table.highlight([], false);
  drawPawnKeys([]);
}

function drawPlates(update: Update): void {
  const game = update.game!;
  for (const [id, seat] of [['me', mySeat], ['foe', other(mySeat)]] as const) {
    const plate = $(id);
    const player = update.players[seat];
    const turn = game.phase !== 'over' && game.turn === seat;
    plate.dataset.seat = String(seat);
    plate.classList.toggle('turn', turn);
    plate.querySelector('.who')!.textContent = player?.name ?? 'Left';
    const home = game.pawns[seat].filter((p) => p === HOME).length;
    plate.querySelector('.sub')!.textContent = player && !player.online ? 'Reconnecting' : `${home} of 4 home`;
    const clock = plate.querySelector<HTMLElement>('.clock')!;
    for (const a of clock.getAnimations()) a.cancel();
    if (turn && update.msLeft !== null) {
      const left = update.msLeft - (performance.now() - arrived.get(update)!);
      clock.animate(
        [{ transform: `scaleX(${Math.max(0, left / TURN_MS)})` }, { transform: 'scaleX(0)' }],
        { duration: Math.max(1, left) },
      );
    }
  }
  rollButton.dataset.seat = String(mySeat);
}
const arrived = new WeakMap<Update, number>();

/** Invisible buttons over the movable pawns, for keyboards and screen readers. */
function drawPawnKeys(moves: number[]): void {
  $('pawn-keys').replaceChildren(...moves.map((pawn) => {
    const button = document.createElement('button');
    const steps = latest!.game!.pawns[mySeat][pawn];
    button.dataset.pawn = String(pawn);
    button.setAttribute('aria-label', steps < 0 ? `Bring out pawn ${pawn + 1}` : `Move pawn ${pawn + 1}, ${steps} squares along`);
    button.onclick = () => choose(pawn);
    return button;
  }));
  placePawnKeys();
}

function placePawnKeys(): void {
  for (const button of $('pawn-keys').children as Iterable<HTMLElement>) {
    const { x, y } = table.pawnOnScreen(Number(button.dataset.pawn));
    button.style.left = `${x}px`;
    button.style.top = `${y}px`;
  }
}

function showResult({ game, players }: Update): void {
  const won = game!.winner === mySeat;
  const foe = players[other(mySeat)];
  const me = players[mySeat]!;
  $('result-title').textContent = won ? 'You win!' : `${foe?.name ?? 'Your friend'} wins`;
  $('result-note').textContent = !foe
    ? 'Your friend left the room.'
    : me.ready ? `Waiting for ${foe.name} to play again.`
    : foe.ready ? `${foe.name} wants to play again.`
    : won ? 'All four pawns are home.' : 'Better luck with the next one.';
  againButton.disabled = me.ready;
  againButton.textContent = foe ? 'Play again' : 'Wait for a friend';
  confirmBox.close();
  if (!result.open) result.showModal();
}

function roll(): void {
  if (rollButton.disabled) return;
  lock();
  net.send({ t: 'roll' });
}

function choose(pawn: number): void {
  lock();
  net.send({ t: 'move', pawn });
}

function leave(): void {
  net.send({ t: 'leave' });
  toHome();
}

// ---------- Network ----------

net.onStatus = (on) => {
  online = on;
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
      toHome(ERRORS.gone);
    } else fail(ERRORS[msg.code]);
    return;
  }
  if (msg.t === 'joined') {
    mySeat = msg.seat;
    roomCode = msg.code;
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
codeInput.value = (new URLSearchParams(location.search).get('room') ?? '').toUpperCase().slice(0, CODE_LENGTH);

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
  if (name) net.send({ t: 'create', name });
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

rollButton.onclick = roll;
table.onDie = roll;
table.onPawn = choose;
table.onBeat = play;
table.onView = placePawnKeys;

const drawMute = () => { $('mute').textContent = isMuted() ? 'Sound off' : 'Sound on'; };
$('mute').onclick = () => { toggleMute(); drawMute(); };
drawMute();
$('quit').onclick = () => confirmBox.showModal();
$('stay').onclick = () => confirmBox.close();
$('leave').onclick = leave;
$('go-home').onclick = leave;
againButton.onclick = () => net.send({ t: 'again' });
result.oncancel = (ev) => ev.preventDefault();

addEventListener('resize', fit);
document.addEventListener('visibilitychange', () => { if (!document.hidden) net.connect(); });
void document.fonts.ready.then(fit);

net.onStatus(false);
show('home');
net.connect();
