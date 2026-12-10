# E-ink Chess

Two-player chess made for a black-and-white e-ink tablet (Boox Note Air 2) and playable in any
browser: two players on one device, or one on the tablet and one on a laptop over the internet.
Static files, no build step, no dependencies, no server of its own.

**Play:** https://weilidai2001.github.io/eink-chess/

## Playing on two devices

1. On one device tap **New → Host an online game**, pick your colour, and read out the four-digit
   room code.
2. On the other device tap **New → Join an online game** and enter the code (keypad or keyboard).
   A link with `?join=1234` joins straight away.
3. Each device plays only its own colour, and the board faces that player.

Both devices need the internet: they meet through public MQTT relays over secure WebSockets, the
same approach as the [e-ink battleship](https://github.com/weilidai2001/eink-battleship) game.
Lost or repeated messages, the tablet sleeping, and page reloads all recover.

So nobody can play for the other person, each device can only:

- move its own pieces, on its own turn;
- **undo its own last move**, and only until the other player has replied (the button is off on
  your turn);
- offer a draw after its own move; the other player accepts or says no;
- resign, and ask for a rematch (colours swap; both players must agree).

Leaving the room brings back whatever game was on the device before.

## Features

- Full rules: castling, en passant, promotion with piece choice, check, checkmate, stalemate,
  threefold repetition, fifty-move rule, insufficient material. Resign and agreed draw.
- Big board: the move list lives in the menu (**Menu → Moves so far**), so the board takes the
  room, and the pieces fill their squares.
- **Replay**: the strip under the board says the last move in words ("Black knight g8 → f6,
  takes pawn") and replays it when tapped: the position before the move, then the move.
- Moves animate in a way that suits e-ink: **Step by step** (three still frames, the default on
  touch screens) keeps ghosting low; **Slide** (the default with a mouse) is smooth; **Jump** is
  off. Change it under **Menu → Moves**.
- Built for e-ink: pure black and white, hatched dark squares (grey optional), tap-tap moves, and
  only the squares that change are redrawn. **Menu → Clear ghosting** flashes the panel.
- On one device: three board views (fixed, flip each turn, face to face with Black's side upside
  down), an optional clock (3+2 up to 30+0), and undo.
- PGN export, and every game is saved on every move.

## On a Boox

Open the link in the browser, then use the browser menu's **Add to Home screen** to get a
full-screen app (and a bigger board). In the E-Ink Center, the **HD** or **Normal** refresh mode
shows the hatching best.

## Development

```bash
npm test     # rules engine (perft, rule cases) and online games over a lossy relay (Node 18+)
npm start    # serves on http://localhost:8642
```

To play both sides on one computer, open the second tab with `?seat=b` so the two keep separate
saved games, e.g. `http://localhost:8642/?seat=b&join=1234`.

| File | What it does |
|---|---|
| `js/engine.js` | Rules engine: legal moves, SAN, game end |
| `js/pieces.js` | Piece artwork |
| `js/match.js` | One online game as plain data: who may move, undo, draw offers, merging the other device's state |
| `js/session.js` | Keeps both devices in step over an unreliable relay |
| `js/net.js`, `js/mqtt.js` | Room topics on public MQTT brokers; a tiny MQTT client |
| `js/app.js` | Board, animation, screens, taps, layout |

[docs/market-research.md](docs/market-research.md) explains the design choices. For older
e-reader WebViews, new code avoids optional chaining and class fields, and new CSS avoids `inset`,
`aspect-ratio` and flex `gap`. When you change a file the app caches, bump `CACHE` in `sw.js` so
installed copies update.

## License

MIT
