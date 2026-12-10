// Two sessions playing whole games over a simulated relay that drops, repeats and reorders
// messages. Both sides must end with the same moves and the same result.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  answerDraw,
  askRematch,
  askUndo,
  info,
  newGame,
  offerDraw,
  playMove,
  position,
  resign,
} from '../js/match.js';
import { Session } from '../js/session.js';

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function world(seed, opts) {
  const o = Object.assign({ drop: 0.25, dup: 0.2, delay: 400, host: 'w' }, opts);
  const rand = rng(seed);
  let now = 0;
  const queue = [];
  const players = {};
  const clock = () => now;
  const sendFrom = (from) => (msg) => {
    const to = from === 'h' ? 'g' : 'h';
    const copies = rand() < o.dup ? 2 : 1;
    for (let k = 0; k < copies; k++) {
      if (rand() < o.drop) continue;
      queue.push({ at: now + Math.floor(rand() * o.delay), to, msg: JSON.parse(JSON.stringify(msg)) });
    }
  };
  players.h = new Session({ role: 'h', game: newGame(1, o.host), send: sendFrom('h'), now: clock });
  players.g = new Session({ role: 'g', game: newGame(0, 'w'), send: sendFrom('g'), now: clock });
  // What the app does when a relay connects.
  players.h.push();
  players.g.tick();

  function step(ms) {
    now += ms;
    queue.sort((a, b) => a.at - b.at);
    while (queue.length && queue[0].at <= now) {
      const m = queue.shift();
      if (players[m.to]) players[m.to].handle(m.msg);
    }
    if (now % 3000 < ms) {
      players.h.tick();
      players.g.tick();
    }
  }
  const settle = (ms) => {
    for (let t = 0; t < (ms || 20000); t += 50) step(50);
  };
  return { players, step, settle, rand, sendFrom, clock, set: (role, s) => (players[role] = s) };
}

const d = (w, role) => info(w.players[role].game, role);

// On your turn, play a random legal move. Games longer than `maxPly` end in a resignation.
function act(w, role, maxPly) {
  const s = w.players[role];
  const g = s.game;
  const di = info(g, role);
  if (!di.myTurn) return;
  if (di.n >= (maxPly || 160)) {
    s.update((gg) => (resign(gg, role) ? undefined : false));
    return;
  }
  const list = position(g.moves).moves();
  const mv = list[Math.floor(w.rand() * list.length)];
  s.update((gg) => (playMove(gg, role, mv.uci) ? undefined : false));
}

const same = (w) => {
  const h = w.players.h.game;
  const g = w.players.g.game;
  return h.gid === g.gid && h.moves.join() === g.moves.join() && JSON.stringify(d(w, 'h').result) === JSON.stringify(d(w, 'g').result);
};

function runGame(w, maxMs, maxPly) {
  for (let t = 0; t < maxMs; t += 50) {
    w.step(50);
    act(w, 'h', maxPly);
    act(w, 'g', maxPly);
    if (d(w, 'h').result && d(w, 'g').result && same(w)) return true;
  }
  return false;
}

test('full games converge over a lossy relay', () => {
  for (let seed = 1; seed <= 8; seed++) {
    const w = world(seed, { host: seed % 2 ? 'w' : 'b' });
    assert.ok(runGame(w, 60 * 60 * 1000), 'game finished, seed ' + seed);
    w.settle();
    assert.ok(same(w), 'same moves and result, seed ' + seed);
    // Each colour moved only on its own turns, and the host's colour reached the guest.
    assert.equal(d(w, 'g').me, seed % 2 ? 'b' : 'w');
    assert.equal(position(w.players.g.game.moves).history().length, w.players.g.game.moves.length);
  }
});

test('the guest plays the colour the host leaves, and White moves first', () => {
  const w = world(3, { host: 'b', drop: 0, dup: 0 });
  w.settle(1000);
  assert.equal(d(w, 'g').me, 'w');
  assert.ok(d(w, 'g').myTurn);
  assert.equal(d(w, 'h').myTurn, false);
  assert.equal(playMove(w.players.h.game, 'h', 'e7e5'), false, 'the host cannot move for White');
  w.players.g.update((g) => (playMove(g, 'g', 'e2e4') ? undefined : false));
  w.settle(1000);
  assert.deepEqual(w.players.h.game.moves, ['e2e4']);
});

test('a player cannot move for the other side, out of turn, or illegally', () => {
  const w = world(5, { drop: 0, dup: 0 });
  w.settle(1000);
  const h = w.players.h.game;
  assert.equal(playMove(h, 'h', 'e7e5'), false, 'black piece');
  assert.equal(playMove(h, 'h', 'e2e5'), false, 'illegal');
  assert.equal(playMove(h, 'h', 'e2e4q'), false, 'junk promotion');
  assert.ok(playMove(h, 'h', 'e2e4'));
  assert.equal(playMove(h, 'h', 'd2d4'), false, 'twice in a row');
});

test('forged moves from the other device are ignored', () => {
  const w = world(13, { drop: 0, dup: 0 });
  w.settle(1000);
  const victim = w.players.h;
  const g = victim.game;
  // The guest (Black) tries to slip in a White move, then an illegal Black move.
  victim.handle({ t: 'st', inst: 'evil', rev: 999, seen: 0, gid: g.gid, moves: ['e2e4'] });
  assert.deepEqual(victim.game.moves, []);
  victim.update((gg) => (playMove(gg, 'h', 'e2e4') ? undefined : false));
  victim.handle({ t: 'st', inst: 'evil', rev: 1000, seen: 0, gid: g.gid, moves: ['e2e4', 'e7e3'] });
  assert.deepEqual(victim.game.moves, ['e2e4']);
  victim.handle({ t: 'st', inst: 'evil', rev: 1001, seen: 0, gid: g.gid, moves: ['d2d4', 'e7e5'] });
  assert.deepEqual(victim.game.moves, ['e2e4'], 'a different history is not merged');
});

function playLine(w, line) {
  for (const uci of line) {
    const role = d(w, 'h').turn === d(w, 'h').me ? 'h' : 'g';
    assert.ok(w.players[role].update((g) => (playMove(g, role, uci) ? undefined : false)), uci);
    for (let t = 0; t < 60000 && !same(w); t += 50) w.step(50);
    assert.ok(same(w), 'synced after ' + uci);
  }
}

test('undo: only the player who just moved, and only before the reply', () => {
  const w = world(21);
  w.settle(1000);
  playLine(w, ['e2e4', 'e7e5', 'g1f3']);
  // White (host) just moved: White may undo, Black may not.
  assert.ok(d(w, 'h').canUndo);
  assert.equal(d(w, 'g').canUndo, false);
  assert.equal(askUndo(w.players.g.game, 'g'), false);
  w.players.h.update((g) => (askUndo(g, 'h') ? undefined : false));
  w.settle(5000);
  assert.ok(same(w));
  assert.deepEqual(w.players.g.game.moves, ['e2e4', 'e7e5']);
  assert.equal(w.players.g.game.gid, 2);
  assert.ok(d(w, 'h').myTurn, 'White to move again');

  // Now the guest moves and takes it back.
  playLine(w, ['g1f3', 'b8c6']);
  assert.ok(d(w, 'g').canUndo);
  assert.equal(d(w, 'h').canUndo, false);
  w.players.g.update((g) => (askUndo(g, 'g') ? undefined : false));
  w.settle(5000);
  assert.ok(same(w));
  assert.deepEqual(w.players.h.game.moves, ['e2e4', 'e7e5', 'g1f3']);
  assert.equal(d(w, 'g').myTurn, true);
});

test('undo is too late once the other player has moved', () => {
  const w = world(23, { drop: 0, dup: 0, delay: 1 });
  w.settle(1000);
  playLine(w, ['d2d4', 'd7d5']);
  // The guest asks to undo d5 while the host's reply is already on its way.
  w.players.h.update((g) => (playMove(g, 'h', 'c2c4') ? undefined : false));
  w.players.g.update((g) => (askUndo(g, 'g') ? undefined : false));
  w.settle(5000);
  assert.ok(same(w));
  assert.deepEqual(w.players.g.game.moves, ['d2d4', 'd7d5', 'c2c4']);
  assert.ok(d(w, 'g').undoLate);
  assert.equal(w.players.g.game.gid, 1);
});

test('draw offers: only after your move, answered by the other player', () => {
  const w = world(31);
  w.settle(1000);
  playLine(w, ['e2e4']);
  assert.equal(offerDraw(w.players.g.game, 'g'), false, 'not on your own turn');
  w.players.h.update((g) => (offerDraw(g, 'h') ? undefined : false));
  w.settle(3000);
  assert.ok(d(w, 'g').offered);
  assert.equal(d(w, 'h').myOffer, 'wait');
  // Declined: the game goes on.
  w.players.g.update((g) => (answerDraw(g, 'g', false) ? undefined : false));
  w.settle(3000);
  assert.equal(d(w, 'h').myOffer, 'no');
  assert.equal(d(w, 'g').offered, false);
  assert.equal(d(w, 'h').result, null);
  // The guest moves, which makes the old offer stale, then offers one of its own.
  playLine(w, ['e7e5']);
  assert.equal(d(w, 'h').myOffer, null);
  w.players.g.update((g) => (offerDraw(g, 'g') ? undefined : false));
  w.settle(3000);
  assert.ok(d(w, 'h').offered);
  w.players.h.update((g) => (answerDraw(g, 'h', true) ? undefined : false));
  w.settle(3000);
  assert.deepEqual(d(w, 'h').result, { winner: null, reason: 'agreement' });
  assert.deepEqual(d(w, 'g').result, { winner: null, reason: 'agreement' });
  assert.equal(playMove(w.players.h.game, 'h', 'g1f3'), false, 'no moves after the game ends');
});

test('an offer the other player moved past cannot be accepted', () => {
  const w = world(33, { drop: 0, dup: 0 });
  w.settle(1000);
  playLine(w, ['e2e4']);
  w.players.h.update((g) => (offerDraw(g, 'h') ? undefined : false));
  w.settle(1000);
  playLine(w, ['c7c5']);
  assert.equal(d(w, 'g').offered, false);
  assert.equal(answerDraw(w.players.g.game, 'g', true), false);
});

test('rematch: both ask, the host starts game 2 with colours swapped', () => {
  const w = world(42);
  assert.ok(runGame(w, 60 * 60 * 1000, 40));
  const hostColor = d(w, 'h').me;
  w.players.h.update((g) => (askRematch(g, 'h') ? undefined : false));
  w.settle(3000);
  assert.equal(w.players.g.game.gid, 1, 'one vote is not enough');
  w.players.g.update((g) => (askRematch(g, 'g') ? undefined : false));
  for (let k = 0; k < 400 && w.players.g.game.gid !== 2; k++) w.step(50);
  assert.equal(w.players.h.game.gid, 2);
  assert.equal(w.players.g.game.gid, 2);
  assert.notEqual(d(w, 'h').me, hostColor);
  assert.notEqual(d(w, 'g').me, d(w, 'h').me);
  assert.deepEqual(w.players.g.game.moves, []);
  assert.ok(runGame(w, 60 * 60 * 1000, 40));
});

test('resigning ends the game for both, even with a move in flight', () => {
  const w = world(9, { drop: 0, dup: 0, delay: 1 });
  w.settle(1000);
  playLine(w, ['e2e4', 'e7e5']);
  // White moves while Black resigns: both devices still agree.
  w.players.h.update((g) => (playMove(g, 'h', 'd1h5') ? undefined : false));
  w.players.g.update((g) => (resign(g, 'g') ? undefined : false));
  w.settle(5000);
  assert.ok(same(w));
  assert.deepEqual(d(w, 'h').result, { winner: 'w', reason: 'resign', loser: 'b' });
});

test('a page reload mid-game resumes from saved state', () => {
  const w = world(7);
  for (let t = 0; t < 10 * 60 * 1000 && w.players.h.game.moves.length < 12; t += 50) {
    w.step(50);
    act(w, 'h');
    act(w, 'g');
  }
  assert.ok(w.players.h.game.moves.length >= 12);
  const saved = JSON.parse(JSON.stringify({ game: w.players.g.game, rev: w.players.g.rev }));
  w.set('g', new Session({ role: 'g', game: saved.game, rev: saved.rev, send: w.sendFrom('g'), now: w.clock }));
  assert.ok(runGame(w, 60 * 60 * 1000));
  w.settle();
  assert.ok(same(w));
});

test('checkmate is seen on both devices', () => {
  const w = world(11, { drop: 0.3 });
  w.settle(1000);
  playLine(w, ['f2f3', 'e7e5', 'g2g4', 'd8h4']);
  assert.deepEqual(d(w, 'h').result, { winner: 'b', reason: 'checkmate' });
  assert.deepEqual(d(w, 'g').result, { winner: 'b', reason: 'checkmate' });
});
