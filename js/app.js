import { Chess, FLAG } from './engine.js';
import { pieceLabel, pieceSprite, pieceSVG } from './pieces.js';
import * as match from './match.js';
import { Session } from './session.js';
import { Relay } from './net.js';

const params = new URLSearchParams(location.search);
// ?seat=b keeps a second copy of everything apart, so two tabs on one computer can play each other.
const SEAT = (params.get('seat') || '').replace(/\W/g, '');
const STORAGE_KEY = 'eink-chess:v1' + (SEAT ? ':' + SEAT : '');
const ONLINE_KEY = 'eink-chess:online:v1' + (SEAT ? ':' + SEAT : '');
const NAME = { w: 'White', b: 'Black' };
const TYPE = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const CLOCKS = { off: null, '3+2': [3, 2], '5+0': [5, 0], '10+0': [10, 0], '15+10': [15, 10], '30+0': [30, 0] };
// A laptop gets a smooth slide; a touch screen (likely the e-ink tablet) a few still frames.
const FINE_POINTER = Boolean(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches);
const DEFAULTS = { view: 'fixed', squares: 'hatch', hints: true, coords: true, clock: 'off', anim: FINE_POINTER ? 'smooth' : 'steps' };

const $ = (sel, root = document) => root.querySelector(sel);
const colorOf = (p) => (p === p.toUpperCase() ? 'w' : 'b');
const other = (c) => (c === 'w' ? 'b' : 'w');
const now = () => performance.now();

const game = new Chess();
let settings = { ...DEFAULTS };
let flipped = false;
let selected = null;
let targets = [];
let result = null; // { winner: 'w' | 'b' | null, reason, loser? }
let clock = null; // { base, inc, w, b, started, running, last }
let squares = {};
let squareSig = {};
let boardBottom = null;
let wakeLock = null;

// Online play. `net` is what is saved: { room, game, rev, flipped, pick }.
let net = loadOnline();
let session = null;
let relay = null;
let beat = null;
let screen = null; // 'join' while the keypad is open
let joinCode = '';
let notice = '';
let openedAt = 0;
let seen = null; // the online game as last shown: { gid, host, moves }
let shownEnd = '';

// Move animation: squares shown as they were before the move, and the pieces sliding over them.
let override = {};
let anim = null;

// ---- small DOM helpers: only touch the DOM when something changed, so the
// e-ink panel repaints as little as possible.

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function setHTML(el, html) {
  if (el.dataset.html !== html) {
    el.innerHTML = html;
    el.dataset.html = html;
  }
}

function toggle(el, cls, on) {
  if (el.classList.contains(cls) !== on) el.classList.toggle(cls, on);
}

function show(el, on) {
  if (el.hidden === on) el.hidden = !on;
}

// ---- layout ---------------------------------------------------------------

function layout() {
  const app = $('#app');
  const W = window.innerWidth;
  const H = window.innerHeight;
  document.documentElement.style.setProperty('--app-h', `${H}px`);
  const landscape = W > H * 1.15;
  toggle(app, 'landscape', landscape);
  toggle(app, 'portrait', !landscape);
  toggle(app, 'narrow', !landscape && W < 560);

  const pad = 8;
  const gap = 6;
  const frame = 6;
  let size;
  if (landscape) {
    size = Math.min(H - 2 * pad, W - 2 * pad - gap - 300) - frame;
  } else {
    const h = (sel) => $(sel).getBoundingClientRect().height;
    const reserved = h('#player-top') + h('#player-bottom') + h('#info') + h('#controls') + 4 * gap + 2 * pad;
    size = Math.min(W - 2 * pad, H - reserved) - frame;
  }
  app.style.setProperty('--sq', `${Math.max(28, Math.floor(size / 8))}px`);
}

// ---- board ----------------------------------------------------------------

function role() {
  return net.room ? net.room.role : 'h';
}

// The online game from this player's side, or null when playing on one device.
function online() {
  return session ? match.info(session.game, role()) : null;
}

function tableView() {
  return !session && settings.view === 'table';
}

function bottomColor() {
  if (session) {
    const me = match.colorOf(session.game, role());
    return flipped ? other(me) : me;
  }
  const base = settings.view === 'auto' ? game.turn : 'w';
  return flipped ? other(base) : base;
}

function buildBoard(bottom) {
  const board = $('#board');
  board.textContent = '';
  squares = {};
  squareSig = {};
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const file = bottom === 'w' ? col : 7 - col;
      const rank = bottom === 'w' ? 7 - row : row;
      const name = 'abcdefgh'[file] + (rank + 1);
      const el = document.createElement('div');
      el.dataset.square = name;
      el.dataset.shade = (file + rank) % 2 === 0 ? 'dark' : 'light';
      el.dataset.coords =
        (col === 0 ? `<span class="coord rank">${rank + 1}</span>` : '') +
        (row === 7 ? `<span class="coord file">${'abcdefgh'[file]}</span>` : '');
      el.setAttribute('role', 'gridcell');
      squares[name] = el;
      board.appendChild(el);
    }
  }
  boardBottom = bottom;
}

function kingSquare(color) {
  const king = color === 'w' ? 'K' : 'k';
  return Object.keys(squares).find((name) => game.get(name) === king);
}

function pieceAt(name) {
  return name in override ? override[name] : game.get(name);
}

function renderBoard() {
  const bottom = bottomColor();
  if (bottom !== boardBottom) {
    stopAnim(true);
    buildBoard(bottom);
  }
  const board = $('#board');
  toggle(board, 'hatch', settings.squares === 'hatch');
  toggle(board, 'grey', settings.squares === 'grey');
  toggle(board, 'no-coords', !settings.coords);

  const history = game.history();
  const last = history[history.length - 1];
  const check = game.inCheck() && !anim ? kingSquare(game.turn) : null;
  const hint = new Map(settings.hints ? targets.map((m) => [m.to, m]) : []);

  for (const [name, el] of Object.entries(squares)) {
    const piece = pieceAt(name);
    const marks = [];
    if (name === selected) marks.push('sel');
    if (last && (name === last.from || name === last.to)) marks.push('last');
    if (hint.has(name)) marks.push(hint.get(name).captured ? 'capture' : 'target');
    if (name === check) marks.push('check');
    const rotate = Boolean(piece) && tableView() && colorOf(piece) !== bottom;
    const sig = `${piece || '-'}${rotate ? '^' : ''} ${marks.join(' ')}`;
    if (squareSig[name] === sig) continue;
    squareSig[name] = sig;
    el.className = `sq ${el.dataset.shade} ${marks.join(' ')}`;
    el.setAttribute('aria-label', piece ? `${name} ${pieceLabel(piece)}` : name);
    el.innerHTML = el.dataset.coords + (piece ? pieceSVG(piece, rotate ? 'piece rot' : 'piece') : '');
  }
}

// ---- move animation and replay ---------------------------------------------------
// E-ink ghosts on every repaint, so "steps" moves the piece in three still frames instead of a
// smooth slide; "smooth" is for laptop screens. Replay works even with animation off: it shows
// the position before the move for a moment, then the move.

function cellOf(name) {
  const file = name.charCodeAt(0) - 97;
  const rank = name.charCodeAt(1) - 49;
  return boardBottom === 'w' ? { x: file, y: 7 - rank } : { x: 7 - file, y: rank };
}

function animateMove(m, replay) {
  stopAnim(true);
  const mode = settings.anim;
  if (!m || (mode === 'off' && !replay)) return;
  const paths = [{ piece: m.piece, from: m.from, to: m.to }];
  const before = {};
  before[m.from] = '';
  before[m.to] = m.captured && !(m.flags & FLAG.EN_PASSANT) ? m.captured : '';
  if (m.flags & FLAG.EN_PASSANT) before[m.to[0] + m.from[1]] = m.captured;
  if (m.flags & (FLAG.KINGSIDE | FLAG.QUEENSIDE)) {
    const rank = m.from[1];
    const files = m.flags & FLAG.KINGSIDE ? ['h', 'f'] : ['a', 'd'];
    before[files[0] + rank] = '';
    before[files[1] + rank] = '';
    paths.push({ piece: colorOf(m.piece) === 'w' ? 'R' : 'r', from: files[0] + rank, to: files[1] + rank });
  }
  renderBoard(); // make sure the board faces the right way before measuring
  override = before;
  const board = $('#board');
  const size = parseFloat($('#app').style.getPropertyValue('--sq')) || 64;
  const floats = paths.map((p) => {
    const el = document.createElement('div');
    el.className = 'float';
    const rotate = tableView() && colorOf(p.piece) !== boardBottom;
    el.innerHTML = pieceSVG(p.piece, rotate ? 'piece rot' : 'piece');
    board.appendChild(el);
    return { el, a: cellOf(p.from), b: cellOf(p.to) };
  });
  const place = (t) => {
    for (const f of floats) {
      f.el.style.left = `${Math.round((f.a.x + (f.b.x - f.a.x) * t) * size)}px`;
      f.el.style.top = `${Math.round((f.a.y + (f.b.y - f.a.y) * t) * size)}px`;
    }
  };
  place(0);
  anim = { floats, timers: [], raf: 0 };
  render();

  const hold = replay ? 700 : 0;
  const later = (fn, ms) => anim.timers.push(setTimeout(fn, ms));
  if (mode === 'off') {
    later(() => stopAnim(), 900);
  } else if (mode === 'steps') {
    // Two in-between frames, then the final position: three repaints in all.
    later(() => place(1 / 3), hold + 150);
    later(() => place(2 / 3), hold + 300);
    later(() => stopAnim(), hold + 450);
  } else {
    const duration = replay ? 600 : 280;
    later(() => {
      const start = now();
      const frame = () => {
        if (!anim) return;
        const t = Math.min(1, (now() - start) / duration);
        place(t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t));
        if (t < 1) anim.raf = requestAnimationFrame(frame);
        else stopAnim();
      };
      anim.raf = requestAnimationFrame(frame);
    }, hold);
  }
}

function stopAnim(quiet) {
  if (!anim) return;
  anim.timers.forEach(clearTimeout);
  cancelAnimationFrame(anim.raf);
  anim.floats.forEach((f) => f.el.remove());
  anim = null;
  override = {};
  if (!quiet) render();
}

function replayLast() {
  const history = game.history();
  if (!history.length || isModalOpen()) return;
  clearSelection();
  animateMove(history[history.length - 1], true);
}

// "Black knight g8 → f6, takes pawn" — words a child can follow.
function describeMove(m) {
  const who = NAME[colorOf(m.piece)];
  let text;
  if (m.flags & FLAG.KINGSIDE) text = `${who} castled on the king’s side`;
  else if (m.flags & FLAG.QUEENSIDE) text = `${who} castled on the queen’s side`;
  else {
    text = `${who} ${TYPE[m.piece.toLowerCase()]} ${m.from} → ${m.to}`;
    if (m.captured) text += `, takes ${TYPE[m.captured.toLowerCase()]}`;
    if (m.promotion) text += `, becomes a ${TYPE[m.promotion]}`;
  }
  if (m.san.endsWith('#')) text += ': checkmate';
  else if (m.san.endsWith('+')) text += ': check';
  return text;
}

// ---- players --------------------------------------------------------------

function material() {
  const taken = { w: [], b: [] };
  for (const m of game.history()) if (m.captured) taken[colorOf(m.piece)].push(m.captured);
  let balance = 0;
  for (const name of Object.keys(squares)) {
    const p = game.get(name);
    if (p) balance += (colorOf(p) === 'w' ? 1 : -1) * VALUE[p.toLowerCase()];
  }
  return { taken, balance };
}

function capturesHTML(list, lead) {
  const order = 'pnbrq';
  const sorted = [...list].sort((a, b) => order.indexOf(a.toLowerCase()) - order.indexOf(b.toLowerCase()));
  let html = '';
  sorted.forEach((p, i) => {
    if (i > 0 && p.toLowerCase() !== sorted[i - 1].toLowerCase()) html += '<span class="cap-gap"></span>';
    html += pieceSVG(p, 'cap');
  });
  if (lead > 0) html += `<span class="material">+${lead}</span>`;
  return html;
}

function formatClock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const DRAWN = {
  stalemate: 'stalemate',
  agreement: 'draw agreed',
  threefold: 'draw: repetition',
  fifty: 'draw: 50 moves',
  insufficient: 'draw: no mate left',
};

function playerStatus(color, d) {
  if (result) {
    if (result.winner === color) return 'wins';
    if (result.winner === null) return DRAWN[result.reason] || 'draw';
    return { checkmate: 'checkmated', resign: 'resigned', time: 'out of time' }[result.reason] || 'lost';
  }
  if (d && color === d.them && !session.peerOnline()) return net.room.peerId ? 'away' : 'not here yet';
  if (game.turn !== color) return '';
  if (game.inCheck()) return 'CHECK';
  if (d) return color === d.me ? 'your move' : 'to move';
  return clock && clock.started && !clock.running ? 'paused: tap clock' : 'to move';
}

function renderPlayer(el, color, rotated, mat, d) {
  toggle(el, 'rot', rotated);
  toggle(el, 'active', !result && game.turn === color);
  setText($('.player-name', el), NAME[color] + (d && color === d.me ? ' (you)' : ''));
  setText($('.player-status', el), playerStatus(color, d));
  const lead = color === 'w' ? mat.balance : -mat.balance;
  setHTML($('.player-captures', el), capturesHTML(mat.taken[color], lead));
  const btn = $('.clock', el);
  btn.dataset.color = color;
  btn.hidden = !clock;
  if (clock) {
    setText(btn, formatClock(clock[color]));
    toggle(btn, 'paused', !clock.running && !result);
    toggle(btn, 'low', clock[color] < 20000);
    btn.setAttribute('aria-label', `${NAME[color]} clock ${formatClock(clock[color])}${clock.running ? '' : ', paused'}`);
  }
}

function renderPlayers(d) {
  const mat = material();
  renderPlayer($('#player-top'), other(boardBottom), tableView(), mat, d);
  renderPlayer($('#player-bottom'), boardBottom, false, mat, d);
}

function renderClocks() {
  if (!clock) return;
  for (const btn of document.querySelectorAll('.clock')) {
    const color = btn.dataset.color;
    setText(btn, formatClock(clock[color]));
    toggle(btn, 'low', clock[color] < 20000);
  }
}

// ---- results, moves list and controls --------------------------------------------

function resultScore() {
  if (!result) return '*';
  return result.winner === 'w' ? '1-0' : result.winner === 'b' ? '0-1' : '1/2-1/2';
}

function resultText() {
  const r = result;
  const d = online();
  let win = r.winner ? `${NAME[r.winner]} wins` : 'Draw';
  if (d && r.winner) win = r.winner === d.me ? `You win! Well played, ${NAME[r.winner]}.` : `${NAME[r.winner]} wins. Good game!`;
  switch (r.reason) {
    case 'checkmate':
      return { title: 'Checkmate', line: win };
    case 'stalemate':
      return { title: 'Stalemate', line: 'Draw: the player to move has no legal move but is not in check' };
    case 'insufficient':
      return { title: 'Draw', line: 'Not enough pieces left to checkmate' };
    case 'fifty':
      return { title: 'Draw', line: 'Fifty moves without a capture or pawn move' };
    case 'threefold':
      return { title: 'Draw', line: 'Same position three times' };
    case 'resign':
      return { title: `${NAME[r.loser]} resigns`, line: win };
    case 'agreement':
      return { title: 'Draw agreed', line: 'Draw' };
    case 'time':
      return { title: `${NAME[r.loser]} is out of time`, line: r.winner ? win : `Draw: ${NAME[other(r.loser)]} cannot checkmate` };
    default:
      return { title: 'Game over', line: win };
  }
}

function movesHTML() {
  const history = game.history();
  let html = '';
  history.forEach((m, i) => {
    if (i % 2 === 0) html += `<span class="n">${i / 2 + 1}.</span>`;
    html += `<span class="m${i === history.length - 1 ? ' cur' : ''}">${m.san}</span> `;
  });
  if (!history.length) html = '<span class="empty">No moves yet.</span>';
  if (result) {
    const { title, line } = resultText();
    html += `<span class="result">${resultScore().replace('1/2-1/2', '½–½')} · ${title}${line && line !== title && line !== 'Draw' ? ` — ${line}` : ''}</span>`;
  }
  return html;
}

// What the strip under the board says when it is not showing the last move: something to
// answer or something that just happened in an online game.
function infoView(d) {
  if (!d) return null;
  const g = session.game;
  if (d.offered) {
    return { text: `${NAME[d.them]} offers a draw`, alert: true, buttons: [['draw-yes', 'Accept', true], ['draw-no', 'No']] };
  }
  if (d.result) {
    if (g.peer.again && !g.again) return { text: `${NAME[d.them]} wants a rematch`, alert: true, buttons: [['again', 'Play again', true]] };
    if (g.again && !g.peer.again) return { text: `Waiting for ${NAME[d.them]} to play again`, buttons: [['replay', 'Replay']] };
    return null;
  }
  if (!relay || relay.up() === 0) return { text: 'Connecting to the other device…', buttons: [] };
  if (d.myOffer === 'wait') return { text: `Draw offered: waiting for ${NAME[d.them]}`, buttons: [] };
  if (d.myOffer === 'no') return { text: `${NAME[d.them]} wants to keep playing`, buttons: [] };
  if (d.undoLate) return { text: `Too late to undo: ${NAME[d.them]} already moved`, buttons: [] };
  if (g.undo !== null && g.undo === d.n) return { text: 'Taking your move back…', buttons: [] };
  if (notice) return { text: notice, buttons: [] };
  return null;
}

function firstHint(d) {
  if (!d) return 'White moves first: tap a piece, then where it goes';
  return d.me === 'w' ? 'You are White: you move first' : 'You are Black: White moves first';
}

function renderInfo(d) {
  const view = infoView(d);
  const replay = $('#replay');
  const text = $('#info-text');
  show(replay, !view);
  show(text, Boolean(view));
  toggle($('#info'), 'alert', Boolean(view && view.alert));
  if (view) {
    setText(text, view.text);
    setHTML(
      $('#info-buttons'),
      view.buttons.map((b) => `<button type="button" data-info="${b[0]}"${b[2] ? ' class="primary"' : ''}>${b[1]}</button>`).join(''),
    );
    return;
  }
  setHTML($('#info-buttons'), '');
  const history = game.history();
  const last = history[history.length - 1];
  setText($('#last-move'), last ? describeMove(last) : firstHint(d));
  if (replay.disabled !== !last) replay.disabled = !last;
}

function renderControls(d) {
  const set = (action, disabled) => {
    const btn = $(`#controls [data-action="${action}"]`);
    if (btn.disabled !== disabled) btn.disabled = disabled;
  };
  if (d) {
    // On two devices only the player who just moved may undo or offer a draw.
    const g = session.game;
    set('undo', !d.canUndo || g.undo === d.n);
    set('draw', !d.live || d.myTurn || d.n === 0 || g.draw === d.n);
    set('resign', !d.live);
    return;
  }
  const played = game.history().length > 0;
  set('undo', !played && !result);
  set('draw', Boolean(result) || !played);
  set('resign', Boolean(result) || !played);
}

function render() {
  const d = online();
  toggle($('#app'), 'online', Boolean(d));
  renderBoard();
  renderPlayers(d);
  renderInfo(d);
  renderControls(d);
  renderScreens();
  // A dot in the tab title when it is your move, for a laptop player in another tab.
  document.title = (d && d.myTurn && !screenName() ? '● ' : '') + 'E-ink Chess';
}

// ---- playing ----------------------------------------------------------------

function clearSelection() {
  selected = null;
  targets = [];
}

async function tapSquare(name) {
  if (result || isModalOpen()) return;
  const d = online();
  if (d && !d.myTurn) {
    if (selected) {
      clearSelection();
      render();
    }
    return;
  }
  if (anim) stopAnim(true);
  const options = selected ? targets.filter((m) => m.to === name) : [];
  if (options.length) {
    const from = selected;
    if (options.length > 1) {
      const promotion = await choosePromotion(game.turn);
      if (!promotion) return;
      play({ from, to: name, promotion });
    } else {
      play(options[0]);
    }
    return;
  }
  const piece = game.get(name);
  if (piece && colorOf(piece) === game.turn && name !== selected) {
    selected = name;
    targets = game.moves({ square: name });
  } else {
    clearSelection();
  }
  render();
}

function play({ from, to, promotion }) {
  if (session) {
    const uci = from + to + (promotion || '');
    clearSelection();
    notice = '';
    if (!session.update((g) => (match.playMove(g, role(), uci) ? undefined : false))) render();
    return;
  }
  const mover = game.turn;
  tickClock();
  if (result) return; // flagged before the move landed
  const move = game.move({ from, to, promotion });
  clearSelection();
  if (move) {
    if (clock) {
      clock[mover] += clock.inc;
      clock.started = true;
      startClock();
    }
    const outcome = game.outcome();
    if (outcome) finish(outcome);
  }
  save();
  if (move) animateMove(move);
  render();
  if (result) showResult();
}

function finish(outcome) {
  result = outcome;
  stopClock();
  clearSelection();
}

function showResult() {
  const { title, line } = resultText();
  const buttons = session
    ? [
        { label: 'Play again', value: 'again', primary: true },
        { label: 'View board', value: null },
      ]
    : [
        { label: 'New game', value: 'new', primary: true },
        { label: 'View board', value: null },
      ];
  openModal({ title, body: `<p>${line}</p>`, buttons }).then((value) => {
    if (value === 'new') newGame();
    if (value === 'again') rematch();
  });
}

function newGame() {
  stopAnim(true);
  game.reset();
  result = null;
  clearSelection();
  stopClock();
  clock = makeClock();
  save();
  render();
}

function undo() {
  stopAnim(true);
  if (result && (result.reason === 'resign' || result.reason === 'agreement')) {
    result = null;
  } else if (game.history().length) {
    tickClock();
    game.undo();
    result = null;
  } else {
    return;
  }
  stopClock();
  clearSelection();
  save();
  render();
}

// ---- clock (games on one device) --------------------------------------------------

function makeClock() {
  const spec = CLOCKS[settings.clock];
  if (!spec) return null;
  const base = spec[0] * 60000;
  return { base, inc: spec[1] * 1000, w: base, b: base, started: false, running: false, last: 0 };
}

function tickClock() {
  if (!clock || !clock.running || result) return;
  const t = now();
  const side = game.turn;
  clock[side] -= t - clock.last;
  clock.last = t;
  if (clock[side] <= 0) {
    clock[side] = 0;
    const winner = other(side);
    finish({ winner: game.canStillMate(winner) ? winner : null, reason: 'time', loser: side });
    save();
    render();
    showResult();
  }
}

function startClock() {
  if (!clock || result) return;
  clock.running = true;
  clock.last = now();
  requestWakeLock();
}

function stopClock() {
  if (clock && clock.running) {
    tickClock();
    clock.running = false;
  }
  if (!session) releaseWakeLock();
}

function toggleClock() {
  if (!clock || result) return;
  if (clock.running) stopClock();
  else {
    clock.started = true;
    startClock();
  }
  save();
  render();
}

// Keep the screen awake while a clock runs or an online game is open.
async function requestWakeLock() {
  if (wakeLock || !('wakeLock' in navigator) || document.hidden) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
    });
  } catch {
    wakeLock = null;
  }
}

function releaseWakeLock() {
  if (wakeLock) wakeLock.release().catch(() => {});
  wakeLock = null;
}

// ---- persistence ------------------------------------------------------------------

function save() {
  if (session) {
    // The game on this device waits, untouched, until the room is left.
    saveOnline();
    saveSettings();
    return;
  }
  try {
    const data = {
      moves: game.history().map((m) => m.uci),
      result,
      settings,
      flipped,
      clock: clock && { base: clock.base, inc: clock.inc, w: clock.w, b: clock.b, started: clock.started },
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Private mode or storage full: the game still works, it just is not kept.
  }
}

function saveSettings() {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
    data.settings = settings;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // as above
  }
}

function restore() {
  let data;
  try {
    data = JSON.parse(localStorage.getItem(STORAGE_KEY));
  } catch {
    data = null;
  }
  if (!data) return;
  settings = { ...DEFAULTS, ...data.settings };
  flipped = Boolean(data.flipped);
  for (const uci of data.moves || []) if (!game.move(uci)) break;
  result = data.result || null;
  if (data.clock) clock = { ...data.clock, running: false, last: 0 };
}

function loadOnline() {
  let d = null;
  try {
    d = JSON.parse(localStorage.getItem(ONLINE_KEY));
  } catch {
    d = null;
  }
  const out = { room: null, game: null, rev: 0, flipped: false, pick: 'r' };
  if (!d || typeof d !== 'object') return out;
  if (d.pick === 'w' || d.pick === 'b') out.pick = d.pick;
  const room = d.room;
  const g = d.game;
  if (
    room && /^\d{4}$/.test(room.code) && (room.role === 'h' || room.role === 'g') && typeof room.id === 'string' &&
    g && Number.isInteger(g.gid) && Array.isArray(g.moves) && g.peer
  ) {
    out.room = room;
    out.game = g;
    out.rev = Number(d.rev) || 0;
    out.flipped = Boolean(d.flipped);
  }
  return out;
}

function saveOnline() {
  if (session) {
    net.game = session.game;
    net.rev = session.rev;
  }
  if (net.room) net.flipped = flipped;
  try {
    localStorage.setItem(ONLINE_KEY, JSON.stringify(net));
  } catch {
    // as above
  }
}

// ---- online room -----------------------------------------------------------------
// Two devices meet through public MQTT relays with a four-digit room code (see net.js), and
// session.js keeps their games in step even when messages are lost.

function randomId() {
  return Math.random().toString(36).slice(2, 10);
}

function resolvePick(pick) {
  if (pick === 'w' || pick === 'b') return pick;
  return Math.random() < 0.5 ? 'w' : 'b';
}

// Park the game on this device; it comes back when the room is left.
function parkLocalGame() {
  if (session) {
    closeRoom();
    return;
  }
  stopClock();
  save();
}

function hostGame() {
  parkLocalGame();
  const code = String(1000 + Math.floor(Math.random() * 9000));
  net.room = { code, role: 'h', id: 'h' + randomId(), peerId: null };
  net.game = match.newGame(1, resolvePick(net.pick));
  net.rev = 0;
  net.flipped = false;
  saveOnline();
  openRoom();
}

function joinGame(code) {
  parkLocalGame();
  net.room = { code, role: 'g', id: 'g' + randomId(), peerId: null };
  net.game = match.newGame(0, 'w'); // game 0: waiting to hear from the host
  net.rev = 0;
  net.flipped = false;
  screen = null;
  saveOnline();
  openRoom();
}

function openRoom() {
  closeRoom();
  stopAnim(true);
  const room = net.room;
  clock = null;
  flipped = Boolean(net.flipped);
  notice = '';
  clearSelection();
  game.reset();
  openedAt = Date.now();
  session = new Session({
    role: room.role,
    game: net.game,
    rev: net.rev,
    send: (msg) => {
      if (relay) relay.send(msg);
    },
    onChange: onSessionChange,
  });
  relay = new Relay({
    code: room.code,
    role: room.role,
    id: room.id,
    onMessage: onNet,
    onStatus: () => render(),
    onUp: () => {
      if (!session) return;
      session.tick();
      session.push();
    },
  });
  syncOnline();
  const d = online();
  seen = { gid: session.game.gid, host: session.game.host, moves: session.game.moves.slice() };
  shownEnd = d.result ? session.game.gid + ':' + d.result.reason : '';
  relay.start();
  beat = setInterval(() => {
    if (!session) return;
    session.tick();
    render();
  }, 3000);
  requestWakeLock();
  render();
}

function closeRoom() {
  if (beat) clearInterval(beat);
  beat = null;
  if (relay) relay.stop();
  relay = null;
  session = null;
}

function leaveRoom(sayBye) {
  const r = relay;
  if (r && sayBye !== false) r.send({ t: 'bye' });
  relay = null;
  closeRoom();
  if (r) setTimeout(() => r.stop(), 500);
  net.room = null;
  net.game = null;
  net.rev = 0;
  saveOnline();
  if (params.get('join')) history.replaceState(null, '', location.pathname + (SEAT ? `?seat=${SEAT}` : ''));
  // Back to the game on this device.
  stopAnim(true);
  screen = null;
  notice = '';
  game.reset();
  result = null;
  clock = null;
  flipped = false;
  clearSelection();
  restore();
  if (!clock && !game.history().length) clock = makeClock();
  releaseWakeLock();
  render();
}

// Bring the board in line with the online game. Returns the move just added, if exactly one was.
function syncOnline() {
  const g = session.game;
  const history = game.history();
  let keep = 0;
  while (keep < history.length && keep < g.moves.length && history[keep].uci === g.moves[keep]) keep++;
  for (let i = history.length; i > keep; i--) game.undo();
  let added = null;
  for (let i = keep; i < g.moves.length; i++) {
    added = game.move(g.moves[i]);
    if (!added) break;
  }
  const d = online();
  result = d.result;
  if (selected && (!d.myTurn || !game.get(selected))) clearSelection();
  else if (selected) targets = game.moves({ square: selected });
  return keep === history.length && g.moves.length === keep + 1 ? added : null;
}

function newGameNote(prev, g, d) {
  if (!prev.gid) return '';
  if (g.host === prev.host && g.moves.length === prev.moves.length - 1 && g.moves.every((u, i) => u === prev.moves[i])) {
    const who = match.turnAt(g.moves.length);
    return who === d.me ? 'Your move was taken back' : `${NAME[who]} took back their move`;
  }
  if (g.host !== prev.host) return `New game: you are ${NAME[d.me]}`;
  return 'A new game has started';
}

function onSessionChange(e) {
  if (!e || !e.presence) saveOnline();
  const g = session.game;
  const fresh = g.gid !== seen.gid;
  const added = syncOnline();
  const d = online();
  if (fresh) {
    stopAnim(true);
    notice = newGameNote(seen, g, d);
  } else if (g.moves.length !== seen.moves.length) {
    notice = '';
  }
  // Show the other player's move arriving; your own move needs no replay.
  if (!fresh && added && colorOf(added.piece) !== d.me) animateMove(added);
  seen = { gid: g.gid, host: g.host, moves: g.moves.slice() };
  render();
  const end = d.result ? g.gid + ':' + d.result.reason : '';
  if (end && end !== shownEnd) {
    shownEnd = end;
    showResult();
  } else if (!end) shownEnd = '';
}

function onNet(msg) {
  if (!session || !net.room) return;
  const room = net.room;
  if (msg.to && msg.to !== room.id) return;
  if (msg.t === 'full') {
    if (room.role === 'g' && !room.peerId) {
      const code = room.code;
      leaveRoom(false);
      openModal({
        title: 'Room is full',
        body: `<p>Room ${code} already has two players. Check the code on the other device.</p>`,
        buttons: [{ label: 'OK', value: true, primary: true }],
      });
    }
    return;
  }
  if (msg.t === 'bye') {
    if (msg.from === room.peerId) {
      session.lastSeen = 0;
      render();
    }
    return;
  }
  let arrived = false;
  if (room.role === 'h') {
    if (!room.peerId) {
      room.peerId = msg.from;
      arrived = true;
      saveOnline();
    } else if (room.peerId !== msg.from) {
      if (session.peerOnline()) {
        relay.send({ t: 'full', to: msg.from });
        return;
      }
      // Someone else took the empty seat: start them on a fresh game.
      room.peerId = msg.from;
      arrived = true;
      session.peerInst = null;
      session.peerRev = -1;
      const g = session.game;
      if (match.inProgress(g)) session.update(() => match.newGame(g.gid + 1, g.host));
      saveOnline();
    }
  } else if (room.peerId !== msg.from) {
    room.peerId = msg.from;
    saveOnline();
  }
  session.handle(msg);
  if (arrived) render();
}

function wake() {
  if (relay) relay.wake();
  if (session) {
    session.tick();
    session.push();
  }
}

// ---- online screens: join keypad and waiting room ---------------------------------------

function screenName() {
  if (!net.room) return screen === 'join' ? 'join' : null;
  if (!session) return null;
  if (net.room.role === 'h' && !net.room.peerId) return 'lobby';
  if (net.room.role === 'g' && session.game.gid === 0) return 'lobby';
  return null;
}

function renderScreens() {
  const name = screenName();
  show($('#join'), name === 'join');
  show($('#lobby'), name === 'lobby');
  if (name === 'join') renderJoin();
  if (name === 'lobby') renderLobby();
}

function renderJoin() {
  let boxes = '';
  for (let k = 0; k < 4; k++) boxes += `<span class="digit">${joinCode[k] || ''}</span>`;
  setHTML($('#code-boxes'), boxes);
  const go = $('[data-key="join"]');
  if (go) go.disabled = joinCode.length !== 4;
}

function renderLobby() {
  const room = net.room;
  const host = room.role === 'h';
  show($('#lobby-host'), host);
  show($('#lobby-guest'), !host);
  const up = relay && relay.up() > 0;
  if (host) {
    setText($('#lobby-url'), location.host + location.pathname.replace(/index\.html$/, ''));
    setText($('#lobby-code'), room.code);
    const picks = [
      ['w', 'White'],
      ['b', 'Black'],
      ['r', 'Random'],
    ];
    setHTML(
      $('#lobby-pick'),
      picks
        .map(([v, label]) => `<button type="button" data-pick-color="${v}" aria-pressed="${net.pick === v}"${net.pick === v ? ' class="on"' : ''}>${label}</button>`)
        .join(''),
    );
    setText($('#lobby-status'), up ? 'Waiting for the other player…' : 'Opening the room…');
    return;
  }
  setText($('#guest-code'), room.code);
  const slow = Date.now() - openedAt > 12000;
  setText(
    $('#lobby-status'),
    !up ? 'Connecting…' : slow ? `Nobody is hosting room ${room.code} yet. Check the code on the other device.` : 'Looking for the other player…',
  );
}

function pickColor(pick) {
  if (!session || role() !== 'h') return;
  net.pick = pick;
  const host = resolvePick(pick);
  session.update((g) => match.newGame(g.gid, host));
}

function buildKeypad() {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'del', '0', 'join'];
  $('#keypad').innerHTML = keys
    .map((k) => {
      const label = k === 'del' ? 'Delete' : k === 'join' ? 'Join' : k;
      return `<button type="button" data-key="${k}"${k === 'join' ? ' class="primary"' : ''}>${label}</button>`;
    })
    .join('');
}

function pressKey(k) {
  if (k === 'del') joinCode = joinCode.slice(0, -1);
  else if (k === 'join') {
    if (joinCode.length === 4) {
      const code = joinCode;
      joinCode = '';
      joinGame(code);
      return;
    }
  } else if (joinCode.length < 4) joinCode += k;
  render();
}

// ---- online actions -----------------------------------------------------------------

function act(fn) {
  if (session) session.update((g) => (fn(g, role()) ? undefined : false));
}

function rematch() {
  act(match.askRematch);
}

async function onlineDraw() {
  const d = online();
  const ok = await openModal({
    title: 'Offer a draw?',
    body: `<p>${NAME[d.them]} can accept or keep playing.</p>`,
    buttons: [
      { label: 'Offer draw', value: true, primary: true },
      { label: 'Cancel', value: false },
    ],
  });
  if (ok) act(match.offerDraw);
}

async function onlineResign() {
  const d = online();
  const ok = await openModal({
    title: 'Resign?',
    body: `<p>${NAME[d.them]} wins this game.</p>`,
    buttons: [
      { label: 'Resign', value: true, primary: true },
      { label: 'Keep playing', value: false },
    ],
  });
  if (ok) act(match.resign);
}

async function onlineNew() {
  const d = online();
  const code = net.room.code;
  const buttons = [];
  if (d.result) buttons.push({ label: 'Play again', value: 'again', primary: true });
  buttons.push({ label: 'Leave room', value: 'leave' });
  buttons.push({ label: 'Cancel', value: null });
  const body = d.result
    ? `<p>Play ${NAME[d.them]} again with colours swapped, or leave room ${code} to play on this device or start another online game.</p>`
    : `<p>This game is still going. Finish it first (resign, or agree a draw) to play again, or leave room ${code}.</p>`;
  const value = await openModal({ title: 'New game', body, buttons });
  if (value === 'again') rematch();
  else if (value === 'leave') confirmLeave();
}

async function confirmLeave() {
  const d = online();
  if (d && d.live && d.n > 0) {
    const ok = await openModal({
      title: `Leave room ${net.room.code}?`,
      body: '<p>The game is not finished. You can’t come back to it after leaving.</p>',
      buttons: [
        { label: 'Leave', value: true, primary: true },
        { label: 'Stay', value: false },
      ],
    });
    if (!ok) return;
  }
  leaveRoom();
}

function onInfoButton(action) {
  if (action === 'draw-yes') act((g, r) => match.answerDraw(g, r, true));
  else if (action === 'draw-no') act((g, r) => match.answerDraw(g, r, false));
  else if (action === 'again') rematch();
  else if (action === 'replay') replayLast();
}

// ---- modal --------------------------------------------------------------------------

let modalDone = null;

function isModalOpen() {
  return !$('#modal').hidden;
}

function openModal({ title, body = '', buttons = [], rotate = false, onClick = null }) {
  if (modalDone) closeModal(null);
  const modal = $('#modal');
  setText($('#modal-title'), title);
  const bodyEl = $('.modal-body', modal);
  bodyEl.innerHTML = body;
  $('.modal-buttons', modal).innerHTML = buttons
    .map((b, i) => `<button type="button" data-index="${i}"${b.primary ? ' class="primary"' : ''}>${b.label}</button>`)
    .join('');
  modal.classList.toggle('rot', rotate);
  modal.hidden = false;
  return new Promise((resolve) => {
    modalDone = { resolve, buttons, onClick };
  });
}

function closeModal(value) {
  const modal = $('#modal');
  modal.hidden = true;
  $('.modal-body', modal).innerHTML = '';
  const done = modalDone;
  modalDone = null;
  if (done) done.resolve(value);
}

function onModalClick(event) {
  if (!modalDone) return;
  if (event.target === $('#modal')) {
    closeModal(null);
    return;
  }
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.index !== undefined) {
    const spec = modalDone.buttons[Number(button.dataset.index)];
    if (spec.action) {
      spec.action(button);
      return;
    }
    closeModal(spec.value);
    return;
  }
  if (modalDone.onClick) modalDone.onClick(button);
}

function promptRotated(color) {
  return tableView() && color !== boardBottom;
}

function choosePromotion(color) {
  const pieces = ['q', 'r', 'b', 'n'].map((t) => (color === 'w' ? t.toUpperCase() : t));
  return openModal({
    title: 'Promote to',
    body: `<div class="promo">${pieces.map((p) => `<button type="button" data-piece="${p.toLowerCase()}">${pieceSVG(p, '')}</button>`).join('')}</div>`,
    buttons: [{ label: 'Cancel', value: null }],
    rotate: promptRotated(color),
    onClick: (button) => {
      if (button.dataset.piece) closeModal(button.dataset.piece);
    },
  });
}

async function chooseNewGame() {
  const busy = game.history().length > 0 && !result;
  const pick = await openModal({
    title: 'New game',
    body:
      '<div class="menu-list">' +
      '<button type="button" data-pick="local">Two players on this device</button>' +
      '<button type="button" data-pick="host">Host an online game</button>' +
      '<button type="button" data-pick="join">Join an online game</button>' +
      '</div>' +
      (busy ? '<p class="setting-note">A new game on this device clears this one. An online game keeps it until you leave the room.</p>' : ''),
    buttons: [{ label: 'Cancel', value: null }],
    onClick: (button) => {
      if (button.dataset.pick) closeModal(button.dataset.pick);
    },
  });
  if (pick === 'local') newGame();
  else if (pick === 'host') hostGame();
  else if (pick === 'join') {
    screen = 'join';
    joinCode = '';
    render();
  }
}

async function resign() {
  const loser = await openModal({
    title: 'Resign',
    body: '<p>Which player resigns?</p>',
    buttons: [
      { label: 'White resigns', value: 'w' },
      { label: 'Black resigns', value: 'b' },
      { label: 'Cancel', value: null },
    ],
  });
  if (!loser) return;
  finish({ winner: other(loser), reason: 'resign', loser });
  save();
  render();
}

async function offerDraw() {
  const ok = await openModal({
    title: 'Draw?',
    body: '<p>Do both players agree to a draw?</p>',
    buttons: [
      { label: 'Agree to draw', value: true, primary: true },
      { label: 'Cancel', value: false },
    ],
  });
  if (!ok) return;
  finish({ winner: null, reason: 'agreement' });
  save();
  render();
}

// ---- menu ----------------------------------------------------------------------

const MENU = [
  {
    key: 'view',
    label: 'Board view',
    local: true,
    options: [
      ['fixed', 'Fixed'],
      ['auto', 'Flip each turn'],
      ['table', 'Face to face'],
    ],
    note: 'Face to face: lay the tablet flat between you; Black’s pieces face Black.',
  },
  {
    key: 'anim',
    label: 'Moves',
    options: [
      ['steps', 'Step by step'],
      ['smooth', 'Slide'],
      ['off', 'Jump'],
    ],
    note: 'Step by step leaves the least ghosting on e-ink. Slide suits a laptop screen.',
  },
  {
    key: 'squares',
    label: 'Dark squares',
    options: [
      ['hatch', 'Hatched'],
      ['grey', 'Grey'],
    ],
  },
  {
    key: 'hints',
    label: 'Show legal moves',
    options: [
      [true, 'On'],
      [false, 'Off'],
    ],
  },
  {
    key: 'coords',
    label: 'Coordinates',
    options: [
      [true, 'On'],
      [false, 'Off'],
    ],
  },
  {
    key: 'clock',
    label: 'Clock (minutes + seconds per move)',
    local: true,
    options: Object.keys(CLOCKS).map((k) => [k, k === 'off' ? 'Off' : k]),
  },
];

function menuHTML() {
  const started = game.history().length > 0 && !result;
  let html = '';
  if (session) {
    const d = online();
    html +=
      `<div class="setting"><span class="setting-label">Online · room ${net.room.code} · you are ${NAME[d.me]}</span>` +
      '<div class="seg"><button type="button" data-menu="leave">Leave room</button></div></div>';
  }
  const groups = MENU.filter((m) => !(session && m.local)).map(({ key, label, options, note }) => {
    const buttons = options
      .map(([value, text]) => {
        const on = settings[key] === value;
        return `<button type="button" data-setting="${key}" data-value="${value}" aria-pressed="${on}"${on ? ' class="on"' : ''}>${text}</button>`;
      })
      .join('');
    let extra = note ? `<span class="setting-note">${note}</span>` : '';
    if (key === 'clock' && started) extra = '<span class="setting-note">Changes start with the next game.</span>';
    return `<div class="setting"><span class="setting-label">${label}</span><div class="seg">${buttons}</div>${extra}</div>`;
  });
  return (
    html +
    groups.join('') +
    '<div class="menu-actions">' +
    '<button type="button" data-menu="moves">Moves so far</button>' +
    '<button type="button" data-menu="pgn">Export PGN</button>' +
    '<button type="button" data-menu="flash">Clear ghosting</button>' +
    '</div>'
  );
}

function openMenu() {
  openModal({
    title: 'Menu',
    body: menuHTML(),
    buttons: [{ label: 'Close', value: null, primary: true }],
    onClick: (button) => {
      const item = button.dataset.menu;
      if (item === 'pgn') {
        exportPGN();
        return;
      }
      if (item === 'moves') {
        openModal({ title: 'Moves so far', body: `<div class="moves">${movesHTML()}</div>`, buttons: [{ label: 'Close', value: null, primary: true }] });
        const list = $('#modal .moves');
        list.scrollTop = list.scrollHeight;
        return;
      }
      if (item === 'flash') {
        closeModal(null);
        flashScreen();
        return;
      }
      if (item === 'leave') {
        closeModal(null);
        confirmLeave();
        return;
      }
      const key = button.dataset.setting;
      if (!key) return;
      const raw = button.dataset.value;
      settings[key] = raw === 'true' ? true : raw === 'false' ? false : raw;
      if (key === 'clock' && (!game.history().length || result)) {
        stopClock();
        clock = makeClock();
      }
      if (key === 'view') flipped = false;
      clearSelection();
      save();
      render();
      $('#modal .modal-body').innerHTML = menuHTML();
    },
  });
}

function pgnText() {
  const d = new Date();
  const date = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
  const headers = { Site: 'E-ink Chess', Date: date };
  if (session) headers.Event = 'Online game';
  if (result) headers.Termination = resultText().title;
  return game.pgn(headers, resultScore());
}

function exportPGN() {
  const text = pgnText();
  const buttons = [];
  if (navigator.share) {
    buttons.push({
      label: 'Share',
      action: () => navigator.share({ title: 'Chess game', text }).catch(() => {}),
    });
  }
  buttons.push({
    label: 'Copy',
    primary: true,
    action: async (button) => {
      const area = $('#modal .pgn');
      let ok = false;
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch {
        area.focus();
        area.select();
        ok = document.execCommand && document.execCommand('copy');
      }
      button.textContent = ok ? 'Copied' : 'Select and copy';
    },
  });
  buttons.push({ label: 'Close', value: null });
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  openModal({ title: 'Game in PGN', body: `<textarea class="pgn" readonly>${escaped}</textarea>`, buttons });
}

// Briefly paint the screen black then white so the e-ink panel does a full
// refresh and drops ghost images.
function flashScreen() {
  const flash = $('#flash');
  flash.className = '';
  flash.hidden = false;
  setTimeout(() => {
    flash.className = 'white';
    setTimeout(() => {
      flash.hidden = true;
    }, 250);
  }, 250);
}

// ---- wiring ---------------------------------------------------------------------

function onControl(action) {
  if (isModalOpen()) return;
  switch (action) {
    case 'undo':
      if (session) act(match.askUndo);
      else undo();
      break;
    case 'flip':
      stopAnim(true);
      flipped = !flipped;
      clearSelection();
      save();
      render();
      break;
    case 'draw':
      if (session) onlineDraw();
      else offerDraw();
      break;
    case 'resign':
      if (session) onlineResign();
      else resign();
      break;
    case 'new':
      if (session) onlineNew();
      else chooseNewGame();
      break;
    case 'menu':
      openMenu();
      break;
  }
}

function onKey(e) {
  if (e.key === 'Escape' && isModalOpen()) {
    closeModal(null);
    return;
  }
  if (isModalOpen() || screenName() !== 'join') return;
  if (/^\d$/.test(e.key)) pressKey(e.key);
  else if (e.key === 'Backspace') pressKey('del');
  else if (e.key === 'Enter') pressKey('join');
  else if (e.key === 'Escape') {
    screen = null;
    render();
  }
}

function init() {
  document.body.insertAdjacentHTML('afterbegin', pieceSprite());
  buildKeypad();
  restore();
  if (!clock && !game.history().length) clock = makeClock();

  $('#board').addEventListener('click', (e) => {
    const sq = e.target.closest('.sq');
    if (sq) tapSquare(sq.dataset.square);
  });
  $('#controls').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (btn) onControl(btn.dataset.action);
  });
  $('#info').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn || isModalOpen()) return;
    if (btn.id === 'replay') replayLast();
    else if (btn.dataset.info) onInfoButton(btn.dataset.info);
  });
  for (const el of document.querySelectorAll('.screen')) {
    el.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn || isModalOpen()) return;
      if (btn.dataset.key) pressKey(btn.dataset.key);
      else if (btn.dataset.pickColor) pickColor(btn.dataset.pickColor);
      else if (btn.dataset.go === 'back') {
        screen = null;
        render();
      } else if (btn.dataset.go === 'leave') leaveRoom();
    });
  }
  for (const btn of document.querySelectorAll('.clock')) btn.addEventListener('click', toggleClock);
  $('#modal').addEventListener('click', onModalClick);
  document.addEventListener('keydown', onKey);

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      stopAnim(true);
      layout();
    }, 120);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopClock();
      save();
      render();
    } else if (session) {
      wake();
      requestWakeLock();
      render();
    }
  });
  window.addEventListener('pagehide', save);
  window.addEventListener('online', wake);
  window.addEventListener('pageshow', wake);

  let saveCounter = 0;
  setInterval(() => {
    if (!clock || !clock.running) return;
    tickClock();
    renderClocks();
    if (++saveCounter % 20 === 0) save();
  }, 250);

  const join = (params.get('join') || '').replace(/\D/g, '').slice(0, 4);
  if (net.room) {
    if (join.length === 4 && join !== net.room.code && net.room.role === 'g') joinGame(join);
    else openRoom();
  } else if (join.length === 4) joinGame(join);
  else render();
  layout();
  layout();

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

init();
