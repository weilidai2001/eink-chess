// One online game between host ('h') and guest ('g'), as plain data that can be saved and sent.
//
// The moves list is shared, but each player only ever adds moves for their own colour and checks
// the other player's moves against the rules before taking them. Everything else a player says
// (resigning, offering or answering a draw, asking to undo, asking for a rematch) is a field that
// only that player writes. Both sides send their whole public state and merge what they receive,
// so a lost or repeated message never breaks the game.
//
// The host decides the game number and the colours. An undo or a rematch is a new game number
// carrying the moves to keep, which the guest follows; that keeps the two devices from ever
// disagreeing about which moves were taken back.
//
// Undo is only for the player who just moved, and only until the other player replies: on two
// devices nobody can take back the opponent's move for them.

import { Chess } from './engine.js';

export const other = (c) => (c === 'w' ? 'b' : 'w');
export const turnAt = (n) => (n % 2 === 0 ? 'w' : 'b');

export function colorOf(g, role) {
  return role === 'h' ? g.host : other(g.host);
}

function blank() {
  return { resign: false, draw: null, reply: null, undo: null, again: false };
}

// gid 0 is the guest's placeholder until the host's game arrives.
export function newGame(gid, host, moves) {
  return Object.assign({ gid, host, moves: moves ? moves.slice() : [] }, blank(), { peer: blank() });
}

// ---- positions -----------------------------------------------------------------------
// Replaying moves is the slow part on an e-ink tablet, so one board follows the moves list:
// it takes back moves to the part the lists share, then plays only what is new.

const board = new Chess();
const played = [];

// The position after `moves`. The board is shared: read it before the next call.
export function position(moves) {
  let common = 0;
  const max = Math.min(played.length, moves.length);
  while (common < max && played[common] === moves[common]) common++;
  while (played.length > common) {
    board.undo();
    played.pop();
  }
  for (let i = common; i < moves.length; i++) {
    if (!board.move(moves[i])) break;
    played.push(moves[i]);
  }
  return board;
}

// Is `uci` a legal next move after `moves`? Leaves the board on the new position when it is.
function legalNext(moves, uci) {
  if (typeof uci !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) return false;
  const chess = position(moves);
  if (played.length !== moves.length || chess.outcome()) return false;
  const mv = chess.move(uci);
  if (!mv) return false;
  if (mv.uci !== uci) {
    chess.undo();
    return false;
  }
  played.push(uci);
  return true;
}

function cleanMoves(list) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (const uci of list) {
    if (!legalNext(out, uci)) break;
    out.push(uci);
  }
  return out;
}

// ---- reading a game -------------------------------------------------------------------

// A draw offer only counts from the player who just moved, at the position it was made in.
function drawValid(at, by, n) {
  return at === n && n > 0 && turnAt(n) !== by;
}

function drawAgreed(at, reply, by, n) {
  return drawValid(at, by, n) && Boolean(reply) && reply.at === at && reply.yes;
}

export function undoValid(at, by, n) {
  return at === n && n > 0 && turnAt(n) !== by;
}

// Everything the interface needs to know about a game, from one player's side.
export function info(g, role) {
  const chess = position(g.moves);
  const n = g.moves.length;
  const me = colorOf(g, role);
  const them = other(me);
  let result = g.gid ? chess.outcome() : null;
  if (g.gid && !result) {
    if (g.resign || g.peer.resign) {
      // Both resigned at once: settle it the same way on both devices.
      const loser = (g.resign && me === 'w') || (g.peer.resign && them === 'w') ? 'w' : 'b';
      result = { winner: other(loser), reason: 'resign', loser };
    } else if (drawAgreed(g.draw, g.peer.reply, me, n) || drawAgreed(g.peer.draw, g.reply, them, n)) {
      result = { winner: null, reason: 'agreement' };
    }
  }
  const live = g.gid > 0 && !result;
  return {
    me,
    them,
    n,
    turn: turnAt(n),
    result,
    live,
    myTurn: live && turnAt(n) === me,
    // a draw offer from the other player waiting for my answer
    offered: live && drawValid(g.peer.draw, them, n) && !(g.reply && g.reply.at === g.peer.draw),
    // my own draw offer: null, 'wait' or 'no'
    myOffer: !live || !drawValid(g.draw, me, n) ? null : g.peer.reply && g.peer.reply.at === g.draw ? 'no' : 'wait',
    canUndo: live && undoValid(n, me, n),
    // I asked to undo, but the other player moved first
    undoLate: g.undo !== null && g.undo < n,
  };
}

// Has anything happened that would be lost by starting over?
export function inProgress(g) {
  return g.gid > 0 && g.moves.length > 0 && !info(g, 'h').result;
}

// ---- local actions: each changes only this player's fields and returns false if nothing changed

export function playMove(g, role, uci) {
  const d = info(g, role);
  if (!d.myTurn || !legalNext(g.moves, uci)) return false;
  g.moves.push(uci);
  g.undo = null;
  return true;
}

export function offerDraw(g, role) {
  const d = info(g, role);
  if (!d.live || !drawValid(d.n, d.me, d.n) || g.draw === d.n) return false;
  g.draw = d.n;
  return true;
}

export function answerDraw(g, role, yes) {
  if (!info(g, role).offered) return false;
  g.reply = { at: g.peer.draw, yes: Boolean(yes) };
  return true;
}

export function askUndo(g, role) {
  const d = info(g, role);
  if (!d.canUndo || g.undo === d.n) return false;
  g.undo = d.n;
  return true;
}

export function resign(g, role) {
  if (!info(g, role).live || g.resign) return false;
  g.resign = true;
  return true;
}

export function askRematch(g, role) {
  if (!info(g, role).result || g.again) return false;
  g.again = true;
  return true;
}

// ---- sending and merging ----------------------------------------------------------------

// What this player tells the other.
export function publicState(g, role) {
  const out = { gid: g.gid, moves: g.moves, resign: g.resign, draw: g.draw, reply: g.reply, undo: g.undo, again: g.again };
  if (role === 'h') out.host = g.host;
  return out;
}

const ply = (x) => (Number.isInteger(x) && x >= 0 ? x : null);

// Merge the other player's state into ours. Returns { game, changed, reset }.
export function applyPeer(game, role, msg) {
  let g = game;
  let changed = false;
  let reset = false;

  if (role === 'g') {
    if (!Number.isInteger(msg.gid) || msg.gid < 1 || (msg.host !== 'w' && msg.host !== 'b')) return { game: g, changed, reset };
    if (msg.gid !== g.gid || msg.host !== g.host) {
      g = newGame(msg.gid, msg.host, cleanMoves(msg.moves));
      changed = true;
      reset = true;
    }
  }
  if (msg.gid !== g.gid) return { game: g, changed, reset };

  const peer = g.peer;
  const set = (key, value) => {
    if (JSON.stringify(peer[key]) !== JSON.stringify(value)) {
      peer[key] = value;
      changed = true;
    }
  };
  set('resign', msg.resign === true);
  set('draw', ply(msg.draw));
  set('reply', msg.reply && ply(msg.reply.at) !== null ? { at: msg.reply.at, yes: msg.reply.yes === true } : null);
  set('undo', ply(msg.undo));
  set('again', msg.again === true);

  // Moves: take the other player's new moves, but never one for our colour and never an illegal
  // one. A move that arrives after a resignation or agreed draw still goes in the list, so both
  // devices keep the same list; the result does not change.
  const me = colorOf(g, role);
  const theirs = Array.isArray(msg.moves) ? msg.moves : [];
  for (let i = 0; i < theirs.length; i++) {
    if (i < g.moves.length) {
      if (g.moves[i] !== theirs[i]) break;
      continue;
    }
    if (turnAt(i) === me || !legalNext(g.moves, theirs[i])) break;
    g.moves.push(theirs[i]);
    changed = true;
  }
  return { game: g, changed, reset };
}

// Host only, after every change: carry out an undo, or start the rematch both players asked for.
export function hostAdvance(g) {
  if (!g.gid) return g;
  const d = info(g, 'h');
  if (d.result) return g.again && g.peer.again ? newGame(g.gid + 1, other(g.host)) : g;
  if ((g.undo === d.n && undoValid(g.undo, d.me, d.n)) || (g.peer.undo === d.n && undoValid(g.peer.undo, d.them, d.n))) {
    return newGame(g.gid + 1, g.host, g.moves.slice(0, d.n - 1));
  }
  return g;
}
