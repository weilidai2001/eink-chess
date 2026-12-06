// Chess rules engine: legal move generation, SAN, game-end detection.
// 0x88 board: square = rank * 16 + file, rank 0 is White's back rank.
// Pieces are FEN letters: upper case White, lower case Black.

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export const FLAG = {
  CAPTURE: 1,
  BIG_PAWN: 2,
  EN_PASSANT: 4,
  PROMOTION: 8,
  KINGSIDE: 16,
  QUEENSIDE: 32,
};

const KNIGHT = [33, 31, 18, 14, -33, -31, -18, -14];
const KING = [1, -1, 16, -16, 15, 17, -15, -17];
const DIAGONAL = [15, 17, -15, -17];
const STRAIGHT = [1, -1, 16, -16];
const PROMOTIONS = ['q', 'r', 'b', 'n'];

const SQ = { a1: 0, e1: 4, h1: 7, a8: 112, e8: 116, h8: 119 };

const fileOf = (sq) => sq & 7;
const rankOf = (sq) => sq >> 4;
const offBoard = (sq) => (sq & 0x88) !== 0;
const colorOf = (p) => (p === p.toUpperCase() ? 'w' : 'b');
const typeOf = (p) => p.toLowerCase();
const other = (c) => (c === 'w' ? 'b' : 'w');

export function squareName(sq) {
  return 'abcdefgh'[fileOf(sq)] + (rankOf(sq) + 1);
}

export function parseSquare(name) {
  if (!/^[a-h][1-8]$/.test(name)) throw new Error(`Bad square: ${name}`);
  return (name.charCodeAt(1) - 49) * 16 + (name.charCodeAt(0) - 97);
}

export class Chess {
  constructor(fen = START_FEN) {
    this.load(fen);
  }

  load(fen) {
    const parts = fen.trim().split(/\s+/);
    if (parts.length < 4) throw new Error('Invalid FEN');
    const board = new Array(128).fill(null);
    const kings = {};
    const rows = parts[0].split('/');
    if (rows.length !== 8) throw new Error('Invalid FEN');
    rows.forEach((row, i) => {
      const rank = 7 - i;
      let file = 0;
      for (const ch of row) {
        if (/[1-8]/.test(ch)) {
          file += Number(ch);
        } else if (/[pnbrqk]/i.test(ch) && file < 8) {
          const sq = rank * 16 + file;
          board[sq] = ch;
          if (ch === 'K') kings.w = sq;
          if (ch === 'k') kings.b = sq;
          file++;
        } else {
          throw new Error('Invalid FEN');
        }
      }
      if (file !== 8) throw new Error('Invalid FEN');
    });
    if (kings.w === undefined || kings.b === undefined) throw new Error('FEN needs both kings');

    this.board = board;
    this.kings = kings;
    this.turn = parts[1] === 'b' ? 'b' : 'w';
    const c = parts[2];
    this.castling = { K: c.includes('K'), Q: c.includes('Q'), k: c.includes('k'), q: c.includes('q') };
    this.ep = parts[3] === '-' ? -1 : parseSquare(parts[3]);
    this.halfmove = Number.parseInt(parts[4] ?? '0', 10) || 0;
    this.fullmove = Number.parseInt(parts[5] ?? '1', 10) || 1;
    this.startFen = fen.trim();
    this.stack = [];
    this.positionCounts = new Map();
    this._countPosition(1);
  }

  reset() {
    this.load(START_FEN);
  }

  get(name) {
    return this.board[parseSquare(name)];
  }

  // ---- attack detection -------------------------------------------------

  isAttacked(sq, by) {
    const b = this.board;
    if (by === 'w') {
      if (!offBoard(sq - 15) && b[sq - 15] === 'P') return true;
      if (!offBoard(sq - 17) && b[sq - 17] === 'P') return true;
    } else {
      if (!offBoard(sq + 15) && b[sq + 15] === 'p') return true;
      if (!offBoard(sq + 17) && b[sq + 17] === 'p') return true;
    }
    const n = by === 'w' ? 'N' : 'n';
    for (const d of KNIGHT) if (!offBoard(sq + d) && b[sq + d] === n) return true;
    const k = by === 'w' ? 'K' : 'k';
    for (const d of KING) if (!offBoard(sq + d) && b[sq + d] === k) return true;
    const [bishop, rook, queen] = by === 'w' ? ['B', 'R', 'Q'] : ['b', 'r', 'q'];
    for (const d of DIAGONAL) {
      for (let t = sq + d; !offBoard(t); t += d) {
        const p = b[t];
        if (p) {
          if (p === bishop || p === queen) return true;
          break;
        }
      }
    }
    for (const d of STRAIGHT) {
      for (let t = sq + d; !offBoard(t); t += d) {
        const p = b[t];
        if (p) {
          if (p === rook || p === queen) return true;
          break;
        }
      }
    }
    return false;
  }

  inCheck() {
    return this.isAttacked(this.kings[this.turn], other(this.turn));
  }

  // ---- move generation --------------------------------------------------

  _pseudoMoves() {
    const us = this.turn;
    const them = other(us);
    const b = this.board;
    const moves = [];
    const add = (from, to, flags, captured = null) => {
      const piece = b[from];
      if (typeOf(piece) === 'p' && (rankOf(to) === 7 || rankOf(to) === 0)) {
        for (const promo of PROMOTIONS) {
          moves.push({ from, to, piece, captured, promotion: promo, flags: flags | FLAG.PROMOTION });
        }
      } else {
        moves.push({ from, to, piece, captured, promotion: null, flags });
      }
    };

    for (let from = 0; from < 128; from++) {
      if (offBoard(from)) {
        from += 7;
        continue;
      }
      const piece = b[from];
      if (!piece || colorOf(piece) !== us) continue;
      const type = typeOf(piece);

      if (type === 'p') {
        const dir = us === 'w' ? 16 : -16;
        const one = from + dir;
        if (!offBoard(one) && !b[one]) {
          add(from, one, 0);
          const two = one + dir;
          const startRank = us === 'w' ? 1 : 6;
          if (rankOf(from) === startRank && !b[two]) add(from, two, FLAG.BIG_PAWN);
        }
        for (const side of [-1, 1]) {
          const to = one + side;
          if (offBoard(to)) continue;
          const target = b[to];
          if (target && colorOf(target) === them) {
            add(from, to, FLAG.CAPTURE, target);
          } else if (to === this.ep) {
            add(from, to, FLAG.CAPTURE | FLAG.EN_PASSANT, us === 'w' ? 'p' : 'P');
          }
        }
        continue;
      }

      if (type === 'n' || type === 'k') {
        for (const d of type === 'n' ? KNIGHT : KING) {
          const to = from + d;
          if (offBoard(to)) continue;
          const target = b[to];
          if (!target) add(from, to, 0);
          else if (colorOf(target) === them) add(from, to, FLAG.CAPTURE, target);
        }
      } else {
        const dirs = type === 'b' ? DIAGONAL : type === 'r' ? STRAIGHT : KING;
        for (const d of dirs) {
          for (let to = from + d; !offBoard(to); to += d) {
            const target = b[to];
            if (!target) {
              add(from, to, 0);
            } else {
              if (colorOf(target) === them) add(from, to, FLAG.CAPTURE, target);
              break;
            }
          }
        }
      }
    }

    // Castling: king and rook unmoved, squares between empty, king does not
    // start in, pass through or land on an attacked square.
    const home = us === 'w' ? SQ.e1 : SQ.e8;
    const [kRight, qRight] = us === 'w' ? ['K', 'Q'] : ['k', 'q'];
    const rook = us === 'w' ? 'R' : 'r';
    if (this.kings[us] === home && (this.castling[kRight] || this.castling[qRight]) && !this.isAttacked(home, them)) {
      if (
        this.castling[kRight] &&
        b[home + 3] === rook &&
        !b[home + 1] &&
        !b[home + 2] &&
        !this.isAttacked(home + 1, them) &&
        !this.isAttacked(home + 2, them)
      ) {
        add(home, home + 2, FLAG.KINGSIDE);
      }
      if (
        this.castling[qRight] &&
        b[home - 4] === rook &&
        !b[home - 1] &&
        !b[home - 2] &&
        !b[home - 3] &&
        !this.isAttacked(home - 1, them) &&
        !this.isAttacked(home - 2, them)
      ) {
        add(home, home - 2, FLAG.QUEENSIDE);
      }
    }
    return moves;
  }

  _legalMoves() {
    const us = this.turn;
    const legal = [];
    for (const m of this._pseudoMoves()) {
      const undo = this._make(m);
      if (!this.isAttacked(this.kings[us], other(us))) legal.push(m);
      this._unmake(undo);
    }
    return legal;
  }

  _hasLegalMove() {
    const us = this.turn;
    for (const m of this._pseudoMoves()) {
      const undo = this._make(m);
      const ok = !this.isAttacked(this.kings[us], other(us));
      this._unmake(undo);
      if (ok) return true;
    }
    return false;
  }

  _make(m) {
    const b = this.board;
    const us = this.turn;
    const undo = {
      move: m,
      castling: { ...this.castling },
      ep: this.ep,
      halfmove: this.halfmove,
      fullmove: this.fullmove,
    };

    b[m.to] = m.promotion ? (us === 'w' ? m.promotion.toUpperCase() : m.promotion) : m.piece;
    b[m.from] = null;
    if (m.flags & FLAG.EN_PASSANT) b[m.to + (us === 'w' ? -16 : 16)] = null;
    if (m.flags & FLAG.KINGSIDE) {
      b[m.from + 1] = b[m.from + 3];
      b[m.from + 3] = null;
    } else if (m.flags & FLAG.QUEENSIDE) {
      b[m.from - 1] = b[m.from - 4];
      b[m.from - 4] = null;
    }

    if (typeOf(m.piece) === 'k') {
      this.kings[us] = m.to;
      if (us === 'w') this.castling.K = this.castling.Q = false;
      else this.castling.k = this.castling.q = false;
    }
    for (const sq of [m.from, m.to]) {
      if (sq === SQ.h1) this.castling.K = false;
      else if (sq === SQ.a1) this.castling.Q = false;
      else if (sq === SQ.h8) this.castling.k = false;
      else if (sq === SQ.a8) this.castling.q = false;
    }

    this.ep = m.flags & FLAG.BIG_PAWN ? (m.from + m.to) / 2 : -1;
    this.halfmove = typeOf(m.piece) === 'p' || m.captured ? 0 : this.halfmove + 1;
    if (us === 'b') this.fullmove++;
    this.turn = other(us);
    return undo;
  }

  _unmake(undo) {
    const m = undo.move;
    const b = this.board;
    this.turn = other(this.turn);
    const us = this.turn;
    this.castling = undo.castling;
    this.ep = undo.ep;
    this.halfmove = undo.halfmove;
    this.fullmove = undo.fullmove;

    b[m.from] = m.piece;
    b[m.to] = null;
    if (m.flags & FLAG.EN_PASSANT) b[m.to + (us === 'w' ? -16 : 16)] = m.captured;
    else if (m.captured) b[m.to] = m.captured;
    if (m.flags & FLAG.KINGSIDE) {
      b[m.from + 3] = b[m.from + 1];
      b[m.from + 1] = null;
    } else if (m.flags & FLAG.QUEENSIDE) {
      b[m.from - 4] = b[m.from - 1];
      b[m.from - 1] = null;
    }
    if (typeOf(m.piece) === 'k') this.kings[us] = m.from;
  }

  // ---- SAN ----------------------------------------------------------------

  _san(m, legal) {
    let san;
    if (m.flags & FLAG.KINGSIDE) {
      san = 'O-O';
    } else if (m.flags & FLAG.QUEENSIDE) {
      san = 'O-O-O';
    } else if (typeOf(m.piece) === 'p') {
      san = (m.captured ? 'abcdefgh'[fileOf(m.from)] + 'x' : '') + squareName(m.to);
      if (m.promotion) san += '=' + m.promotion.toUpperCase();
    } else {
      const rivals = legal.filter((o) => o.piece === m.piece && o.to === m.to && o.from !== m.from);
      let dis = '';
      if (rivals.length) {
        const sameFile = rivals.some((o) => fileOf(o.from) === fileOf(m.from));
        const sameRank = rivals.some((o) => rankOf(o.from) === rankOf(m.from));
        const name = squareName(m.from);
        dis = !sameFile ? name[0] : !sameRank ? name[1] : name;
      }
      san = m.piece.toUpperCase() + dis + (m.captured ? 'x' : '') + squareName(m.to);
    }
    const undo = this._make(m);
    if (this.inCheck()) san += this._hasLegalMove() ? '+' : '#';
    this._unmake(undo);
    return san;
  }

  _public(m, san) {
    return {
      from: squareName(m.from),
      to: squareName(m.to),
      piece: m.piece,
      captured: m.captured,
      promotion: m.promotion,
      flags: m.flags,
      san,
      uci: squareName(m.from) + squareName(m.to) + (m.promotion || ''),
    };
  }

  /** Legal moves for the side to move, optionally only those from one square. */
  moves({ square } = {}) {
    const from = square === undefined ? null : parseSquare(square);
    return this._legalMoves()
      .filter((m) => from === null || m.from === from)
      .map((m) => this._public(m, undefined));
  }

  /** Play a move given as SAN ("Nf3"), UCI ("g1f3") or { from, to, promotion }. Returns null if illegal. */
  move(input) {
    const legal = this._legalMoves();
    let match;
    if (typeof input === 'string') {
      const text = input.trim();
      if (/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(text)) {
        return this.move({ from: text.slice(0, 2), to: text.slice(2, 4), promotion: text[4] });
      }
      const clean = (s) => s.replace(/[+#?!]/g, '').replace(/0/g, 'O');
      match = legal.find((m) => clean(this._san(m, legal)) === clean(text));
    } else {
      const from = parseSquare(input.from);
      const to = parseSquare(input.to);
      const promo = input.promotion ? input.promotion.toLowerCase() : null;
      match = legal.find((m) => m.from === from && m.to === to && (m.promotion || null) === (m.promotion ? promo : null));
    }
    if (!match) return null;

    const san = this._san(match, legal);
    const undo = this._make(match);
    undo.san = san;
    this.stack.push(undo);
    this._countPosition(1);
    return this._public(match, san);
  }

  undo() {
    const undo = this.stack.pop();
    if (!undo) return null;
    this._countPosition(-1);
    this._unmake(undo);
    return this._public(undo.move, undo.san);
  }

  history() {
    return this.stack.map((u) => this._public(u.move, u.san));
  }

  // ---- positions ------------------------------------------------------------

  _placement() {
    const rows = [];
    for (let rank = 7; rank >= 0; rank--) {
      let row = '';
      let empty = 0;
      for (let file = 0; file < 8; file++) {
        const p = this.board[rank * 16 + file];
        if (p) {
          if (empty) row += empty;
          row += p;
          empty = 0;
        } else {
          empty++;
        }
      }
      rows.push(row + (empty || ''));
    }
    return rows.join('/');
  }

  _castlingText() {
    const text = ['K', 'Q', 'k', 'q'].filter((r) => this.castling[r]).join('');
    return text || '-';
  }

  fen() {
    const ep = this.ep === -1 ? '-' : squareName(this.ep);
    return [this._placement(), this.turn, this._castlingText(), ep, this.halfmove, this.fullmove].join(' ');
  }

  // Two positions repeat only if the same side can make the same moves, so the
  // en passant square counts only when an en passant capture is actually legal.
  _positionKey() {
    let ep = '-';
    if (this.ep !== -1 && this._legalMoves().some((m) => m.flags & FLAG.EN_PASSANT)) ep = squareName(this.ep);
    return `${this._placement()} ${this.turn} ${this._castlingText()} ${ep}`;
  }

  _countPosition(delta) {
    const key = this._positionKey();
    const n = (this.positionCounts.get(key) || 0) + delta;
    if (n > 0) this.positionCounts.set(key, n);
    else this.positionCounts.delete(key);
  }

  // ---- game end ---------------------------------------------------------------

  isCheckmate() {
    return this.inCheck() && !this._hasLegalMove();
  }

  isStalemate() {
    return !this.inCheck() && !this._hasLegalMove();
  }

  isThreefoldRepetition() {
    return (this.positionCounts.get(this._positionKey()) || 0) >= 3;
  }

  isFiftyMoves() {
    return this.halfmove >= 100;
  }

  _pieces() {
    const list = [];
    for (let sq = 0; sq < 128; sq++) {
      if (offBoard(sq)) {
        sq += 7;
        continue;
      }
      if (this.board[sq]) list.push({ sq, p: this.board[sq] });
    }
    return list;
  }

  /** Neither side can ever checkmate: K v K, K+minor v K, or only same-coloured bishops. */
  isInsufficientMaterial() {
    const rest = this._pieces().filter(({ p }) => typeOf(p) !== 'k');
    if (rest.length === 0) return true;
    if (rest.length === 1 && 'nb'.includes(typeOf(rest[0].p))) return true;
    if (rest.every(({ p }) => typeOf(p) === 'b')) {
      const shade = (sq) => (fileOf(sq) + rankOf(sq)) % 2;
      return rest.every(({ sq }) => shade(sq) === shade(rest[0].sq));
    }
    return false;
  }

  /** Whether `color` could still deliver mate, for deciding a loss on time. */
  canStillMate(color) {
    const own = this._pieces().filter(({ p }) => colorOf(p) === color && typeOf(p) !== 'k');
    if (own.length === 0) return false;
    const theirs = this._pieces().filter(({ p }) => colorOf(p) !== color && typeOf(p) !== 'k');
    if (own.length === 1 && 'nb'.includes(typeOf(own[0].p)) && theirs.length === 0) return false;
    return true;
  }

  /** { winner: 'w' | 'b' | null, reason } when the rules end the game, else null. */
  outcome() {
    const hasMove = this._hasLegalMove();
    if (!hasMove && this.inCheck()) return { winner: other(this.turn), reason: 'checkmate' };
    if (!hasMove) return { winner: null, reason: 'stalemate' };
    if (this.isInsufficientMaterial()) return { winner: null, reason: 'insufficient' };
    if (this.isFiftyMoves()) return { winner: null, reason: 'fifty' };
    if (this.isThreefoldRepetition()) return { winner: null, reason: 'threefold' };
    return null;
  }

  // ---- PGN ----------------------------------------------------------------------

  pgn(headers = {}, result = '*') {
    const tags = { Event: 'Casual game', Site: '', Date: '????.??.??', Round: '-', White: 'White', Black: 'Black', ...headers, Result: result };
    if (this.startFen !== START_FEN) {
      tags.SetUp = '1';
      tags.FEN = this.startFen;
    }
    const lines = Object.entries(tags).map(([k, v]) => `[${k} "${String(v).replace(/"/g, "'")}"]`);
    const startParts = this.startFen.split(/\s+/);
    let number = Number.parseInt(startParts[5] ?? '1', 10) || 1;
    let color = startParts[1] === 'b' ? 'b' : 'w';
    const tokens = [];
    this.stack.forEach((u, i) => {
      if (color === 'w') tokens.push(`${number}.`);
      else if (i === 0) tokens.push(`${number}...`);
      tokens.push(u.san);
      if (color === 'b') number++;
      color = other(color);
    });
    tokens.push(result);
    const text = [];
    let line = '';
    for (const t of tokens) {
      if (line && line.length + t.length + 1 > 80) {
        text.push(line);
        line = t;
      } else {
        line = line ? `${line} ${t}` : t;
      }
    }
    text.push(line);
    return `${lines.join('\n')}\n\n${text.join('\n')}\n`;
  }

  perft(depth) {
    if (depth === 0) return 1;
    const moves = this._legalMoves();
    if (depth === 1) return moves.length;
    let nodes = 0;
    for (const m of moves) {
      const undo = this._make(m);
      nodes += this.perft(depth - 1);
      this._unmake(undo);
    }
    return nodes;
  }
}
