import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess, START_FEN } from '../js/engine.js';

// Reference node counts from https://www.chessprogramming.org/Perft_Results
const PERFT = [
  { name: 'start', fen: START_FEN, counts: [20, 400, 8902, 197281] },
  { name: 'kiwipete', fen: 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', counts: [48, 2039, 97862] },
  { name: 'position 3', fen: '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', counts: [14, 191, 2812, 43238] },
  { name: 'position 4', fen: 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', counts: [6, 264, 9467] },
  { name: 'position 5', fen: 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', counts: [44, 1486, 62379] },
  { name: 'position 6', fen: 'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10', counts: [46, 2079, 89890] },
];

for (const { name, fen, counts } of PERFT) {
  test(`perft ${name}`, () => {
    const game = new Chess(fen);
    counts.forEach((expected, i) => assert.equal(game.perft(i + 1), expected, `depth ${i + 1}`));
    assert.equal(game.fen(), new Chess(fen).fen(), 'board restored after search');
  });
}

const play = (game, sans) => sans.forEach((s) => assert.ok(game.move(s), `illegal: ${s}`));

test('fool’s mate is checkmate with # suffix', () => {
  const g = new Chess();
  play(g, ['f3', 'e5', 'g4', 'Qh4']);
  assert.equal(g.history().at(-1).san, 'Qh4#');
  assert.deepEqual(g.outcome(), { winner: 'b', reason: 'checkmate' });
});

test('stalemate', () => {
  const g = new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
  assert.deepEqual(g.outcome(), { winner: null, reason: 'stalemate' });
});

test('castling both sides, SAN and rook placement', () => {
  const g = new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  assert.equal(g.move({ from: 'e1', to: 'g1' }).san, 'O-O');
  assert.equal(g.get('f1'), 'R');
  assert.equal(g.move('O-O-O').san, 'O-O-O');
  assert.equal(g.get('d8'), 'r');
  assert.equal(g.get('c8'), 'k');
  assert.match(g.fen(), / w - - /);
});

test('cannot castle out of, through, or into check', () => {
  const through = new Chess('4k3/8/8/8/8/8/5r2/R3K2R w KQ - 0 1'); // f2 rook hits f1
  assert.ok(!through.moves({ square: 'e1' }).some((m) => m.to === 'g1'));
  assert.ok(through.moves({ square: 'e1' }).some((m) => m.to === 'c1'));
  const inCheck = new Chess('4k3/8/8/8/8/8/4r3/R3K2R w KQ - 0 1');
  assert.ok(!inCheck.moves({ square: 'e1' }).some((m) => m.to === 'g1' || m.to === 'c1'));
});

test('rook capture removes castling right', () => {
  const g = new Chess('r3k2r/8/8/8/8/8/6B1/R3K2R w KQkq - 0 1');
  g.move('Bxa8');
  assert.match(g.fen(), / b KQk - /);
});

test('en passant capture and its expiry', () => {
  const g = new Chess();
  play(g, ['e4', 'a6', 'e5', 'd5']);
  const ep = g.moves({ square: 'e5' }).find((m) => m.to === 'd6');
  assert.ok(ep, 'en passant available');
  const m = g.move('exd6');
  assert.equal(m.san, 'exd6');
  assert.equal(g.get('d5'), null);
  g.undo();
  assert.equal(g.get('d5'), 'p');
  play(g, ['h3', 'h6']);
  assert.ok(!g.moves({ square: 'e5' }).some((x) => x.to === 'd6'), 'expired');
});

test('en passant that would expose the king is illegal', () => {
  const g = new Chess('8/8/8/K2pP2r/8/8/8/7k w - d6 0 1');
  assert.ok(!g.moves({ square: 'e5' }).some((m) => m.to === 'd6'));
});

test('promotion requires a piece and supports underpromotion', () => {
  const g = new Chess('8/P7/8/8/8/8/8/k6K w - - 0 1');
  assert.equal(g.move({ from: 'a7', to: 'a8' }), null);
  const m = g.move({ from: 'a7', to: 'a8', promotion: 'n' });
  assert.equal(m.san, 'a8=N');
  assert.equal(g.get('a8'), 'N');
  g.undo();
  assert.equal(g.move('a8=Q+').san, 'a8=Q+');
});

test('SAN disambiguation by file, rank and square', () => {
  const file = new Chess('k7/8/8/8/8/8/8/KR5R w - - 0 1');
  assert.equal(file.move({ from: 'b1', to: 'd1' }).san, 'Rbd1');
  const rank = new Chess('7k/8/8/R7/8/8/8/R5K1 w - - 0 1');
  assert.equal(rank.move({ from: 'a1', to: 'a3' }).san, 'R1a3');
  const both = new Chess('k7/8/8/8/8/2Q1Q3/8/2Q4K w - - 0 1');
  assert.equal(both.move({ from: 'c3', to: 'd2' }).san, 'Qc3d2');
});

test('threefold repetition', () => {
  const g = new Chess();
  play(g, ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1']);
  assert.equal(g.outcome(), null);
  g.move('Ng8');
  assert.deepEqual(g.outcome(), { winner: null, reason: 'threefold' });
  g.undo();
  assert.equal(g.outcome(), null, 'undo forgets the repetition');
});

test('fifty-move rule', () => {
  const g = new Chess('k7/8/8/8/8/8/8/K6R w - - 99 80');
  g.move('Rh2');
  assert.deepEqual(g.outcome(), { winner: null, reason: 'fifty' });
});

test('insufficient material', () => {
  const draw = ['k7/8/8/8/8/8/8/K7 w - - 0 1', 'k7/8/8/8/8/8/8/KN6 w - - 0 1', 'k7/8/8/8/8/8/8/KB6 w - - 0 1', 'kb6/8/8/8/8/8/8/K1B5 w - - 0 1'];
  for (const fen of draw) assert.equal(new Chess(fen).isInsufficientMaterial(), true, fen);
  const play = ['k7/8/8/8/8/8/8/KP6 w - - 0 1', 'k7/8/8/8/8/8/8/KNN5 w - - 0 1', 'kb6/8/8/8/8/8/8/KB6 w - - 0 1'];
  for (const fen of play) assert.equal(new Chess(fen).isInsufficientMaterial(), false, fen);
});

test('loss on time against a lone king is a draw', () => {
  const g = new Chess('k7/8/8/8/8/8/8/KN5r w - - 0 1');
  assert.equal(g.canStillMate('w'), true, 'knight can mate when black has a rook');
  assert.equal(g.canStillMate('b'), true);
  assert.equal(new Chess('k7/8/8/8/8/8/8/KN6 w - - 0 1').canStillMate('w'), false);
});

test('undo restores every position exactly', () => {
  const g = new Chess();
  const fens = [g.fen()];
  play(g, ['e4', 'd5', 'exd5', 'Qxd5', 'Nc3', 'Qa5', 'd4', 'c6', 'Nf3', 'Bg4', 'Be2', 'e6', 'O-O', 'Nd7']);
  // collect by replaying
  const replay = new Chess();
  for (const m of g.history()) {
    replay.move(m.san);
    fens.push(replay.fen());
  }
  for (let i = fens.length - 1; i > 0; i--) {
    assert.equal(g.fen(), fens[i]);
    g.undo();
  }
  assert.equal(g.fen(), START_FEN);
  assert.equal(g.undo(), null);
});

test('PGN export', () => {
  const g = new Chess();
  play(g, ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6', 'Qxf7#']);
  const pgn = g.pgn({ Date: '2026.12.06' }, '1-0');
  assert.match(pgn, /\[Result "1-0"\]/);
  assert.match(pgn, /1\. e4 e5 2\. Qh5 Nc6 3\. Bc4 Nf6 4\. Qxf7# 1-0/);
});

test('rejects illegal moves and bad FEN', () => {
  const g = new Chess();
  assert.equal(g.move('e5'), null);
  assert.equal(g.move({ from: 'e1', to: 'e2' }), null);
  assert.throws(() => new Chess('8/8/8/8/8/8/8/8 w - - 0 1'));
  assert.throws(() => new Chess('nonsense'));
});
