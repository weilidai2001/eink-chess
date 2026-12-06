import { Chess } from './engine.js';
import { pieceLabel, pieceSprite, pieceSVG } from './pieces.js';

const STORAGE_KEY = 'eink-chess:v1';
const NAME = { w: 'White', b: 'Black' };
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const CLOCKS = { off: null, '3+2': [3, 2], '5+0': [5, 0], '10+0': [10, 0], '15+10': [15, 10], '30+0': [30, 0] };
const DEFAULTS = { view: 'fixed', squares: 'hatch', hints: true, coords: true, clock: 'off' };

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
  const gap = 8;
  const frame = 6;
  let size;
  if (landscape) {
    size = Math.min(H - 2 * pad, W - 2 * pad - gap - 270) - frame;
  } else {
    const h = (sel) => $(sel).getBoundingClientRect().height;
    const reserved = h('#player-top') + h('#player-bottom') + h('#controls') + 4 * gap + 2 * pad + 72;
    size = Math.min(W - 2 * pad, H - reserved) - frame;
  }
  app.style.setProperty('--sq', `${Math.max(28, Math.floor(size / 8))}px`);
}

// ---- board ----------------------------------------------------------------

function bottomColor() {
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

function renderBoard() {
  const bottom = bottomColor();
  if (bottom !== boardBottom) buildBoard(bottom);
  const board = $('#board');
  toggle(board, 'hatch', settings.squares === 'hatch');
  toggle(board, 'grey', settings.squares === 'grey');
  toggle(board, 'no-coords', !settings.coords);

  const history = game.history();
  const last = history[history.length - 1];
  const check = game.inCheck() ? kingSquare(game.turn) : null;
  const hint = new Map(settings.hints ? targets.map((m) => [m.to, m]) : []);

  for (const [name, el] of Object.entries(squares)) {
    const piece = game.get(name);
    const marks = [];
    if (name === selected) marks.push('sel');
    if (last && (name === last.from || name === last.to)) marks.push('last');
    if (hint.has(name)) marks.push(hint.get(name).captured ? 'capture' : 'target');
    if (name === check) marks.push('check');
    const rotate = Boolean(piece) && settings.view === 'table' && colorOf(piece) !== bottom;
    const sig = `${piece || '-'}${rotate ? '^' : ''} ${marks.join(' ')}`;
    if (squareSig[name] === sig) continue;
    squareSig[name] = sig;
    el.className = `sq ${el.dataset.shade} ${marks.join(' ')}`;
    el.setAttribute('aria-label', piece ? `${name} ${pieceLabel(piece)}` : name);
    el.innerHTML = el.dataset.coords + (piece ? pieceSVG(piece, rotate ? 'piece rot' : 'piece') : '');
  }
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

function playerStatus(color) {
  if (result) {
    if (result.winner === color) return 'wins';
    if (result.winner === null) return 'draw';
    return { checkmate: 'checkmated', resign: 'resigned', time: 'out of time' }[result.reason] || 'lost';
  }
  if (game.turn !== color) return '';
  if (game.inCheck()) return 'CHECK';
  return clock && clock.started && !clock.running ? 'paused: tap clock' : 'to move';
}

function renderPlayer(el, color, rotated, mat) {
  toggle(el, 'rot', rotated);
  toggle(el, 'active', !result && game.turn === color);
  setText($('.player-name', el), NAME[color]);
  setText($('.player-status', el), playerStatus(color));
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

function renderPlayers() {
  const mat = material();
  renderPlayer($('#player-top'), other(boardBottom), settings.view === 'table', mat);
  renderPlayer($('#player-bottom'), boardBottom, false, mat);
}

function renderClocks() {
  if (!clock) return;
  for (const btn of document.querySelectorAll('.clock')) {
    const color = btn.dataset.color;
    setText(btn, formatClock(clock[color]));
    toggle(btn, 'low', clock[color] < 20000);
  }
}

// ---- moves list and controls --------------------------------------------------

function resultScore() {
  if (!result) return '*';
  return result.winner === 'w' ? '1-0' : result.winner === 'b' ? '0-1' : '1/2-1/2';
}

function resultText() {
  const r = result;
  const win = r.winner ? `${NAME[r.winner]} wins` : 'Draw';
  switch (r.reason) {
    case 'checkmate':
      return { title: 'Checkmate', line: win };
    case 'stalemate':
      return { title: 'Stalemate', line: 'Draw' };
    case 'insufficient':
      return { title: 'Draw', line: 'Not enough material left to checkmate' };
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

function renderMoves() {
  const el = $('#moves');
  const history = game.history();
  let html = '';
  history.forEach((m, i) => {
    if (i % 2 === 0) html += `<span class="n">${i / 2 + 1}.</span>`;
    html += `<span class="m${i === history.length - 1 ? ' cur' : ''}">${m.san}</span> `;
  });
  if (!history.length && !result) html = '<span class="empty">White moves first. Tap a piece, then tap where it goes.</span>';
  if (result) {
    const { title, line } = resultText();
    html += `<span class="result">${resultScore().replace('1/2-1/2', '½–½')} · ${title}${line && line !== title && line !== 'Draw' ? ` — ${line}` : ''}</span>`;
  }
  const changed = el.dataset.html !== html;
  setHTML(el, html);
  if (changed) el.scrollTop = el.scrollHeight;
}

function renderControls() {
  const played = game.history().length > 0;
  const set = (action, disabled) => {
    const btn = $(`#controls [data-action="${action}"]`);
    if (btn.disabled !== disabled) btn.disabled = disabled;
  };
  set('undo', !played && !result);
  set('draw', Boolean(result) || !played);
  set('resign', Boolean(result) || !played);
}

function render() {
  renderBoard();
  renderPlayers();
  renderMoves();
  renderControls();
}

// ---- playing ----------------------------------------------------------------

function clearSelection() {
  selected = null;
  targets = [];
}

async function tapSquare(name) {
  if (result || isModalOpen()) return;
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
  openModal({
    title,
    body: `<p>${line}</p>`,
    buttons: [
      { label: 'New game', value: 'new', primary: true },
      { label: 'View board', value: null },
    ],
  }).then((value) => {
    if (value === 'new') newGame();
  });
}

function newGame() {
  game.reset();
  result = null;
  clearSelection();
  stopClock();
  clock = makeClock();
  save();
  render();
}

function undo() {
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

// ---- clock --------------------------------------------------------------------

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
  releaseWakeLock();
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

// Keep the tablet awake only while a clock is running.
async function requestWakeLock() {
  if (wakeLock || !('wakeLock' in navigator)) return;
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
  return settings.view === 'table' && color !== boardBottom;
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

async function confirmNewGame() {
  if (game.history().length && !result) {
    const ok = await openModal({
      title: 'New game?',
      body: '<p>The current game will be lost.</p>',
      buttons: [
        { label: 'New game', value: true, primary: true },
        { label: 'Cancel', value: false },
      ],
    });
    if (!ok) return;
  }
  newGame();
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
    options: [
      ['fixed', 'Fixed'],
      ['auto', 'Flip each turn'],
      ['table', 'Face to face'],
    ],
    note: 'Face to face: lay the tablet flat between you; Black’s pieces face Black.',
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
    options: Object.keys(CLOCKS).map((k) => [k, k === 'off' ? 'Off' : k]),
  },
];

function menuHTML() {
  const started = game.history().length > 0 && !result;
  const groups = MENU.map(({ key, label, options, note }) => {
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
    groups.join('') +
    '<div class="menu-actions">' +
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
      if (button.dataset.menu === 'pgn') {
        exportPGN();
        return;
      }
      if (button.dataset.menu === 'flash') {
        closeModal(null);
        flashScreen();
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
      undo();
      break;
    case 'flip':
      flipped = !flipped;
      clearSelection();
      save();
      render();
      break;
    case 'draw':
      offerDraw();
      break;
    case 'resign':
      resign();
      break;
    case 'new':
      confirmNewGame();
      break;
    case 'menu':
      openMenu();
      break;
  }
}

function init() {
  document.body.insertAdjacentHTML('afterbegin', pieceSprite());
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
  for (const btn of document.querySelectorAll('.clock')) btn.addEventListener('click', toggleClock);
  $('#modal').addEventListener('click', onModalClick);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isModalOpen()) closeModal(null);
  });

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(layout, 120);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopClock();
      save();
      render();
    }
  });
  window.addEventListener('pagehide', save);

  let saveCounter = 0;
  setInterval(() => {
    if (!clock || !clock.running) return;
    tickClock();
    renderClocks();
    if (++saveCounter % 20 === 0) save();
  }, 250);

  render();
  layout();
  layout();

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

init();
