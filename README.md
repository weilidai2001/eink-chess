# E-ink Chess

Two-player chess for one black-and-white e-ink tablet, made for the Boox Note Air 2 and playable in
any browser. Static files, no build step, no dependencies, works offline after the first visit.

**Play:** https://weilidai2001.github.io/eink-chess/

## Features

- Full rules: castling, en passant, promotion with piece choice, check, checkmate, stalemate,
  threefold repetition, fifty-move rule, insufficient material. Resign and agreed draw.
- Built for e-ink: pure black and white, hatched dark squares (grey optional), no animation,
  tap-tap moves, and only the squares that change are redrawn.
- Three board views: fixed, flip each turn, and face to face (Black's pieces and bar upside down,
  for a tablet lying flat between two players).
- Optional clock (3+2 up to 30+0) that pauses when the screen is hidden or the clock is tapped.
- Undo, PGN export, a "Clear ghosting" full-screen refresh, and the game is saved on every move.

## On a Boox

Open the link in the browser, then use the browser menu's **Add to Home screen** to get a
full-screen app. In the E-Ink Center, the **HD** or **Normal** refresh mode shows the hatching best.

## Development

```bash
npm test     # rules engine: perft counts and rule cases (Node 18+)
npm start    # serves on http://localhost:8642
```

`js/engine.js` is the rules engine, `js/pieces.js` the piece artwork, `js/app.js` the interface.
[docs/market-research.md](docs/market-research.md) explains the design choices.

When you change a file the app caches, bump `CACHE` in `sw.js` so installed copies update.

## License

MIT
