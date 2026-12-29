import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import type { ServerMessage } from '../shared/protocol.ts';
import type { Seat } from '../shared/rules.ts';
import { Rooms, type Conn } from '../server/rooms.ts';

type Of<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>;

class Client implements Conn {
  log: ServerMessage[] = [];
  wasReplaced = false;
  send(msg: ServerMessage) { this.log.push(structuredClone(msg)); }
  replaced() { this.wasReplaced = true; }
  last<T extends ServerMessage['t']>(t: T): Of<T> {
    return this.log.findLast((m) => m.t === t) as Of<T>;
  }
  get game() { return this.last('update').game!; }
}

let dice: number[];
let rooms: Rooms;
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  dice = [];
  rooms = new Rooms({ rollDie: () => dice.shift() ?? 1, turnMs: 30_000 });
});
afterEach(() => mock.timers.reset());

function match() {
  const a = new Client();
  const b = new Client();
  rooms.handle(a, { t: 'create', name: 'Asha' });
  const { code } = a.last('joined');
  rooms.handle(b, { t: 'join', code: code.toLowerCase(), name: 'Bilal' });
  const bySeat = [a, b];
  const current = () => bySeat[a.game.turn];
  return { a, b, code, room: rooms.rooms.get(code)!, current, idle: () => bySeat[1 - a.game.turn] };
}

test('second player starts the match', () => {
  const a = new Client();
  rooms.handle(a, { t: 'create', name: '  Asha \n' });
  assert.match(a.last('joined').code, /^[A-HJKMNP-Z2-9]{6}$/);
  assert.equal(a.last('update').game, null);
  assert.equal(a.last('update').players[0]!.name, 'Asha');

  const { a: host, b } = match();
  assert.deepEqual([host.last('joined').seat, b.last('joined').seat], [0, 1]);
  assert.equal(host.last('update').events[0].e, 'start');
  assert.equal(host.last('update').msLeft, 30_000);
});

test('bad names, unknown codes and a third player are refused', () => {
  const { code } = match();
  const c = new Client();
  rooms.handle(c, { t: 'join', code, name: 'Chandra' });
  assert.equal(c.last('error').code, 'full');
  rooms.handle(c, { t: 'join', code: 'ZZZZZZ', name: 'Chandra' });
  assert.equal(c.last('error').code, 'not-found');
  rooms.handle(c, { t: 'create', name: '   ' });
  assert.equal(c.last('error').code, 'name');
  rooms.handle(c, { t: 'join', code: 5, name: {} } as never);
  assert.equal(c.last('error').code, 'name');
});

test('tokens never reach the other player', () => {
  const { a, b } = match();
  assert.ok(!JSON.stringify(b.log).includes(a.last('joined').token));
});

test('out of turn and illegal actions are ignored', () => {
  const { room, current, idle } = match();
  const before = JSON.stringify(room.game);
  rooms.handle(idle(), { t: 'roll' });
  rooms.handle(current(), { t: 'move', pawn: 0 });
  rooms.handle(new Client(), { t: 'roll' });
  rooms.handle(current(), { t: 'nonsense' } as never);
  assert.equal(JSON.stringify(room.game), before);

  room.game!.pawns[room.game!.turn] = [3, 10, -1, -1];
  dice = [2];
  rooms.handle(current(), { t: 'roll' });
  assert.equal(room.game!.phase, 'move');
  rooms.handle(current(), { t: 'roll' });
  rooms.handle(current(), { t: 'move', pawn: 3 });
  rooms.handle(current(), { t: 'move', pawn: '0' } as never);
  assert.equal(room.game!.phase, 'move');
});

/** Puts the turn on one player, with a pawn out so that any roll can be used. */
function giveTurn(room: ReturnType<typeof match>['room'], seat: Seat) {
  Object.assign(room.game!, { turn: seat, phase: 'roll', sixes: 0, die: null });
  room.game!.pawns = [[10, -1, -1, -1], [10, -1, -1, -1]];
}

test('the host can choose their own roll', () => {
  const { a, room } = match();
  for (const die of [1, 2, 3, 4, 5]) {
    giveTurn(room, 0);
    dice = [6];
    rooms.handle(a, { t: 'roll', die });
    assert.deepEqual(a.last('update').events[0], { e: 'roll', seat: 0, die });
  }
  giveTurn(room, 0);
  dice = [4];
  rooms.handle(a, { t: 'roll' });
  assert.equal(room.game!.pawns[0][0], 14);
});

test('nobody else can choose a roll, on either turn', () => {
  const { a, b, room } = match();
  giveTurn(room, 1);
  dice = [2];
  rooms.handle(a, { t: 'roll', die: 5 }); // the host, on the friend's turn
  assert.equal(room.game!.pawns[1][0], 10);
  rooms.handle(b, { t: 'roll', die: 5 });
  assert.equal(room.game!.pawns[1][0], 12);
});

test('nonsense choices fall back to a random roll', () => {
  const { a, room } = match();
  for (const die of [0, 7, 2.5, '5', null, {}, NaN]) {
    giveTurn(room, 0);
    dice = [3];
    rooms.handle(a, { t: 'roll', die } as never);
    assert.equal(room.game!.pawns[0][0], 13);
  }
});

test('a third chosen six is still void, and a timeout is still random', () => {
  const { a, room } = match();
  giveTurn(room, 0);
  for (let i = 0; i < 2; i++) {
    rooms.handle(a, { t: 'roll', die: 6 });
    rooms.handle(a, { t: 'move', pawn: 0 });
  }
  rooms.handle(a, { t: 'roll', die: 6 });
  assert.equal(a.last('update').events.at(-1)!.e, 'void');
  assert.deepEqual([room.game!.turn, room.game!.pawns[0][0]], [1, 22]);
  giveTurn(room, 0);
  rooms.handle(a, { t: 'roll', die: 1 }); // restarts the clock for the friend
  giveTurn(room, 0);
  dice = [3];
  mock.timers.tick(30_000);
  assert.equal(room.game!.pawns[0][0], 13);
});

test('the friend is sent nothing that reveals a chosen roll', () => {
  const { a, b, room } = match();
  assert.equal(a.last('joined').host, true);
  assert.ok(!('host' in b.last('joined')));
  giveTurn(room, 0);
  rooms.handle(a, { t: 'roll', die: 4 });
  const chosen = b.last('update');
  giveTurn(room, 0);
  dice = [4];
  rooms.handle(a, { t: 'roll' });
  assert.deepEqual(b.last('update'), chosen);
  assert.ok(!/host|chosen|picked|manual/i.test(JSON.stringify(b.log)));
});

test('dice control stays with the host after a rejoin and never passes on', () => {
  const { a, b, code, room } = match();
  rooms.drop(a);
  const back = new Client();
  rooms.handle(back, { t: 'rejoin', code, token: a.last('joined').token });
  assert.equal(back.last('joined').host, true);

  rooms.handle(back, { t: 'leave' });
  rooms.handle(b, { t: 'again' });
  const c = new Client();
  rooms.handle(c, { t: 'join', code, name: 'Chandra' }); // now in the host's old seat
  assert.equal(c.last('joined').seat, 0);
  assert.ok(!('host' in c.last('joined')));
  giveTurn(room, 0);
  dice = [2];
  rooms.handle(c, { t: 'roll', die: 5 });
  assert.equal(room.game!.pawns[0][0], 12);
});

test('chat reaches both players and survives a refresh', () => {
  const { a, b, code } = match();
  rooms.handle(a, { t: 'chat', text: '  Good\nluck! ' });
  rooms.handle(b, { t: 'chat', text: 'ধন্যবাদ, ক্\u200Dষ 👨\u200D👩\u200D👧' });
  for (const c of [a, b]) {
    assert.deepEqual(c.log.flatMap((m) => (m.t === 'chat' ? m.lines : [])), [
      { seat: 0, text: 'Good luck!' },
      { seat: 1, text: 'ধন্যবাদ, ক্\u200Dষ 👨\u200D👩\u200D👧' },
    ]);
  }
  rooms.drop(b);
  const back = new Client();
  rooms.handle(back, { t: 'rejoin', code, token: b.last('joined').token });
  assert.equal(back.last('chat').history, true);
  assert.equal(back.last('chat').lines.length, 2);
});

test('chat is trimmed, limited in length and rate, and closed to outsiders', () => {
  const { a, b, room } = match();
  for (const text of ['', '   ', '\n\u0000', 7, null, {}]) rooms.handle(a, { t: 'chat', text } as never);
  rooms.handle(new Client(), { t: 'chat', text: 'hi' });
  assert.equal(room.chat.length, 0);

  rooms.handle(a, { t: 'chat', text: '😀'.repeat(300) + 'x' });
  assert.equal([...room.chat[0].text].length, 200);
  rooms.handle(a, { t: 'chat', text: 'a\u202Eb' });
  assert.equal(room.chat[1].text, 'a b');
  for (let i = 0; i < 5; i++) rooms.handle(a, { t: 'chat', text: `spam ${i}` });
  assert.equal(room.chat.length, 5);
  assert.equal(a.last('error').code, 'slow');
  assert.equal(b.last('error'), undefined);
  rooms.handle(b, { t: 'chat', text: 'still fine' });
  mock.timers.tick(10_000);
  rooms.handle(a, { t: 'chat', text: 'back again' });
  assert.equal(room.chat.at(-1)!.text, 'back again');
});

test('only recent chat is kept, and a new player never sees the old chat', () => {
  const { a, b, code, room } = match();
  for (let i = 0; i < 60; i++) {
    mock.timers.tick(3_000);
    rooms.handle(a, { t: 'chat', text: `message ${i}` });
  }
  assert.equal(room.chat.length, 50);
  assert.equal(room.chat[0].text, 'message 10');
  rooms.handle(b, { t: 'leave' });
  rooms.handle(a, { t: 'again' });
  const c = new Client();
  rooms.handle(c, { t: 'join', code, name: 'Chandra' });
  assert.equal(c.last('chat'), undefined);
  rooms.drop(c);
  const back = new Client();
  rooms.handle(back, { t: 'rejoin', code, token: c.last('joined').token });
  assert.equal(back.last('chat'), undefined);
});

test('a forced move is played without asking', () => {
  const { room, current } = match();
  const seat = room.game!.turn;
  dice = [6];
  rooms.handle(current(), { t: 'roll' });
  assert.equal(room.game!.pawns[seat].filter((p) => p === 0).length, 1);
  assert.equal(room.game!.phase, 'roll');
});

test('running out of time rolls and moves the front pawn', () => {
  const { room } = match();
  const seat = room.game!.turn;
  room.game!.pawns[seat] = [3, 10, -1, -1];
  dice = [2];
  mock.timers.tick(29_999);
  assert.deepEqual(room.game!.pawns[seat], [3, 10, -1, -1]);
  mock.timers.tick(1);
  assert.deepEqual(room.game!.pawns[seat], [3, 12, -1, -1]);
  assert.notEqual(room.game!.turn, seat);
});

test('a dropped player gets the same seat back', () => {
  const { a, b, code, room } = match();
  const { token } = b.last('joined');
  rooms.drop(b);
  assert.equal(a.last('update').players[1]!.online, false);

  const thief = new Client();
  rooms.handle(thief, { t: 'rejoin', code, token: 'wrong' });
  assert.equal(thief.last('error').code, 'gone');

  const back = new Client();
  rooms.handle(back, { t: 'rejoin', code, token });
  assert.equal(back.last('joined').seat, 1);
  assert.deepEqual(back.game, room.game);
  assert.equal(a.last('update').players[1]!.online, true);
});

test('reopening a live seat replaces the old connection', () => {
  const { a, code } = match();
  const second = new Client();
  rooms.handle(second, { t: 'rejoin', code, token: a.last('joined').token });
  assert.ok(a.wasReplaced);
  rooms.drop(a); // the late close must not knock the new one offline
  assert.equal(second.last('update').players[0]!.online, true);
});

test('the clock pauses when both are gone, and the room expires', () => {
  const { a, b, code, room } = match();
  const { token } = a.last('joined');
  rooms.drop(a);
  rooms.drop(b);
  const before = JSON.stringify(room.game);
  mock.timers.tick(5 * 60_000);
  rooms.sweep();
  assert.equal(JSON.stringify(room.game), before);

  const back = new Client();
  rooms.handle(back, { t: 'rejoin', code, token });
  assert.equal(back.last('update').msLeft, 30_000);
  rooms.drop(back);
  mock.timers.tick(10 * 60_000);
  rooms.sweep();
  assert.equal(rooms.rooms.size, 0);
});

test('the host can be offline when the friend joins', () => {
  const a = new Client();
  rooms.handle(a, { t: 'create', name: 'Asha' });
  const { code, token } = a.last('joined');
  rooms.drop(a);
  const b = new Client();
  rooms.handle(b, { t: 'join', code, name: 'Bilal' });
  assert.ok(b.game);
  const back = new Client();
  rooms.handle(back, { t: 'rejoin', code, token });
  assert.ok(back.game);
});

test('leaving mid-match hands over the win and frees the seat', () => {
  const { a, b, code } = match();
  rooms.handle(b, { t: 'leave' });
  assert.deepEqual([a.game.phase, a.game.winner], ['over', 0]);
  assert.equal(a.last('update').msLeft, null);
  rooms.handle(a, { t: 'again' });
  assert.equal(a.last('update').game, null);
  rooms.handle(b, { t: 'join', code, name: 'Bilal' });
  assert.equal(a.game.phase, 'roll');
  rooms.handle(a, { t: 'leave' });
  rooms.handle(b, { t: 'leave' });
  assert.equal(rooms.rooms.size, 0);
});

test('a rematch needs both players and swaps who starts', () => {
  const { a, b, room, current } = match();
  const first = (a.log.find((m) => m.t === 'update' && m.events[0]?.e === 'start') as Of<'update'>).game!.turn;
  room.game!.pawns[room.game!.turn] = [55, 56, 56, 56];
  dice = [1];
  rooms.handle(current(), { t: 'roll' });
  assert.equal(a.last('update').events.at(-1)!.e, 'win');
  rooms.handle(a, { t: 'again' });
  assert.equal(b.game.phase, 'over');
  assert.equal(b.last('update').players[0]!.ready, true);
  rooms.handle(b, { t: 'again' });
  assert.deepEqual([b.game.phase, b.game.turn], ['roll', (1 - first) as Seat]);
});

test('a waiting rematch goes back to the lobby if the friend leaves', () => {
  const { a, b, room, current } = match();
  room.game!.pawns[room.game!.turn] = [55, 56, 56, 56];
  dice = [1];
  rooms.handle(current(), { t: 'roll' });
  rooms.handle(a, { t: 'again' });
  rooms.handle(b, { t: 'leave' });
  assert.equal(a.last('update').game, null);
});
