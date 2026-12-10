# Market research: chess web apps (December 2026)

Goal: a chess game two people can play on one black-and-white e-ink tablet (Boox Note Air 2,
10.3" Carta, 1404×1872 at 227 dpi), opened from a URL in any browser.

## What exists

| Product | Form | Two players, one device | E-ink friendly | Notes |
|---|---|---|---|---|
| [Chess.com](https://support.chess.com/en/articles/8583716-how-do-i-play-in-person-against-a-friend-on-the-app) | Web + app | App only ("Play in Person"). [No pass-and-play in the browser](https://www.chess.com/forum/view/help-support/how-to-play-with-another-person-on-one-device) | No: colour boards, animations | Workaround is the analysis board with the engine off |
| [Lichess](https://lichess.org/blog/YCLDKBMAACIAi9tX/lichess-otb-mode) | Web + app | App has an over-the-board mode (pieces flipped for the far player, clock). [The website has none](https://lichess.org/forum/lichess-feedback/browser-2-player-game) | No dedicated e-ink theme | Gold standard for the OTB feature set |
| [Chess Pass & Play](https://chess-pass-and-play.netlify.app/), [Coddy](https://coddy.tech/chess/play/friend), [Puter Chess](https://apps.puter.com/app/chess), [Checkr](https://robinvda.itch.io/checkr) | Web | Yes, usually by flipping the board each turn | No: colour themes, animated moves | Optional clocks and saved games are common |
| [phichess](https://github.com/philer/phichess) | Open-source PWA | Yes | Not targeted | Checkmate detection was still on its to-do list |
| [Square Chess](https://f-droid.org/en/packages/com.dataespresso.squarechess/) | Android app | Mostly vs computer | Yes: black-and-white board, no animations | Needs an install, not a URL |
| [PaperGames](https://root-nation.com/en/games-en/game-news-en/en-papergames-collection-for-e-readers/) | Browser game collection | Chess is one of 46 games | Yes: built for Kindle, Kobo, Tolino | Works offline after first launch |
| [InkChess](https://www.mobileread.com/forums/showthread.php?p=4524615) | Local HTML on Kobo | Yes | Yes | Full rules; sideloaded, Kobo only |

Libraries: most open-source web boards use chess.js (BSD) with chessground, and
[chessground is GPL-3.0](https://www.npmjs.com/package/chessground), which makes the whole site GPL.

## The gap

Nothing found is all of: opened from a URL with no install, designed for e-ink first, built for
two people sitting on either side of one tablet, and still playable offline. The mainstream apps
keep their over-the-board mode inside native apps; the e-ink apps are sideloaded, single-device,
or vs-computer.

## What this app does about it

E-ink guidance ([Microchip](https://developerhelp.microchip.com/xwiki/bin/view/software-tools/mgs/dev-kits/epd-ug/fundamentals/),
[community principles](https://friends.grishka.me/posts/168524)) is consistent: high contrast,
no animation, few repaints, avoid subtle gradients, expect ghosting.

- **Pure black and white.** Dark squares are hatched by default (crisp in every Boox refresh mode,
  where greys get dithered); a grey option is there for HD mode.
- **No hover, no drag, no smooth animation by default.** Tap a piece, tap a square. Only squares
  that change are redrawn, so the panel repaints as little as possible. A move animates in three
  still frames rather than a smooth slide: every e-ink repaint can leave a ghost, and three frames
  read as movement while costing three repaints. Laptops get a smooth slide.
- **Original high-contrast SVG pieces** with a white halo, so black pieces stay distinct on hatched
  squares. No Unicode glyphs (Android renders some as colour emoji).
- **Face-to-face mode** like Lichess OTB: black's pieces and info bar are upside down so the tablet
  can lie flat between the players. Also fixed and flip-each-turn views.
- **Full rules**: castling, en passant, promotion choice, check, checkmate, stalemate, threefold
  repetition, fifty-move rule, insufficient material; resign and agreed draw.
- **Optional clock** with increment, updating only the digits.
- **Survives the browser being killed**: the game is saved on every move. Undo, PGN export.
- **Offline**: a service worker caches the app after the first visit.
- **No dependencies**, no build step, MIT-licensed own rules engine verified with perft counts.

## Two devices (added December 2026)

The tablet player and a laptop player each get their own screen, which also stops either of them
tapping moves for the other. The networking is the one built for the sister
[e-ink battleship](https://github.com/weilidai2001/eink-battleship) game: a four-digit room code,
public MQTT relays over secure WebSockets (one of them on port 443, which most networks allow), and
whole-state sync with revision numbers so lost or repeated messages and reloads recover.

What is specific to chess:

- The moves list is shared, but each device only adds moves for its own colour and checks the
  other device's moves against the rules before taking them.
- **Undo** is only for the player who just moved, until the other player replies, and needs no
  approval. The host carries it out as a new game number with the shortened move list, so both
  devices always agree on which move was taken back, even if the reply was already on its way.
- **Draw offers** are made after your own move (the etiquette in over-the-board chess), so the
  offer cannot go stale on the side that made it.
- Online games have no clock: the two devices' clocks would have to agree across sleep and
  network delays, and casual games between family members rarely use one.

For younger players the move list is replaced on the main screen by the last move in words and a
**Replay** button, which also leaves more room for the board.
