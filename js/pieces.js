// Original high-contrast chess pieces, drawn for e-ink on a 100×100 grid.
// White pieces: white fill, black outline. Black pieces: black fill with white
// seams. Both sit on a white halo so they stay distinct on hatched squares.

const rect = (x1, y1, x2, y2, r) =>
  `M${x1 + r} ${y1}H${x2 - r}Q${x2} ${y1} ${x2} ${y1 + r}V${y2 - r}Q${x2} ${y2} ${x2 - r} ${y2}` +
  `H${x1 + r}Q${x1} ${y2} ${x1} ${y2 - r}V${y1 + r}Q${x1} ${y1} ${x1 + r} ${y1}Z`;

const circle = (cx, cy, r) => `M${cx + r} ${cy}A${r} ${r} 0 1 1 ${cx - r} ${cy}A${r} ${r} 0 1 1 ${cx + r} ${cy}Z`;

// shapes: filled outlines, painted in order. lines: details in the contrast
// colour. dots: small filled details in the contrast colour.
const DESIGNS = {
  p: {
    shapes: [
      'M42 50C42 62 34 68 30 77L70 77C66 68 58 62 58 50Z',
      rect(24, 77, 76, 88, 3),
      rect(34, 43, 66, 51, 4),
      circle(50, 31, 12),
    ],
  },
  r: {
    shapes: [
      'M34 38L66 38L68 72L32 72Z',
      rect(22, 78, 78, 88, 3),
      rect(28, 70, 72, 79, 2),
      rect(28, 30, 72, 39, 2),
      'M26 12H36V20H43V12H57V20H64V12H74V31H26Z',
    ],
  },
  n: {
    shapes: [
      'M30 80C30 70 36 62 47 54C40 57 34 60 28 61C22 62 17 59 16 54L17 47C22 36 32 24 46 18L52 7L57 17C72 22 82 46 76 80Z',
      rect(24, 78, 78, 88, 3),
    ],
    lines: ['M61 24C70 34 73 52 70 72'],
    dots: [circle(37, 33, 3.6), circle(21.5, 52, 2)],
  },
  b: {
    shapes: [
      rect(24, 79, 76, 88, 3),
      rect(32, 70, 68, 79, 3),
      'M38 66C28 54 32 38 50 22C68 38 72 54 62 66Z',
      rect(34, 62, 66, 70, 3),
      circle(50, 16, 6.5),
    ],
    lines: ['M57 35L46 49'],
  },
  q: {
    shapes: [
      rect(22, 80, 78, 88, 3),
      rect(28, 72, 72, 81, 3),
      'M30 73L16 32L30 52L33 26L42 48L50 22L58 48L67 26L70 52L84 32L70 73Z',
      circle(16, 29, 5),
      circle(33, 23, 5),
      circle(50, 18, 5.5),
      circle(67, 23, 5),
      circle(84, 29, 5),
    ],
    lines: ['M33 64Q50 58 67 64'],
  },
  k: {
    shapes: [
      rect(22, 80, 78, 88, 3),
      rect(28, 72, 72, 81, 3),
      'M30 73C20 60 20 44 33 40C42 37 47 43 50 50C53 43 58 37 67 40C80 44 80 60 70 73Z',
      'M50 52C43 44 43 34 50 29C57 34 57 44 50 52Z',
      'M46 6H54V12H60V20H54V30H46V20H40V12H46Z',
    ],
    lines: ['M33 64Q50 58 67 64'],
  },
};

function symbol(color, type) {
  const { shapes, lines = [], dots = [] } = DESIGNS[type];
  const fill = color === 'w' ? '#fff' : '#000';
  const ink = color === 'w' ? '#000' : '#fff';
  const paths = (list) => list.map((d) => `<path d="${d}"/>`).join('');
  return (
    `<symbol id="pc-${color}${type}" viewBox="0 0 100 100">` +
    `<g fill="#fff" stroke="#fff" stroke-width="9" stroke-linejoin="round">${paths(shapes)}</g>` +
    `<g fill="${fill}" stroke="${ink}" stroke-width="${color === 'w' ? 3.5 : 2.6}" stroke-linejoin="round">${paths(shapes)}</g>` +
    `<g fill="none" stroke="${ink}" stroke-width="3.2" stroke-linecap="round">${paths(lines)}</g>` +
    `<g fill="${ink}">${paths(dots)}</g>` +
    '</symbol>'
  );
}

/** One hidden <svg> holding all twelve piece symbols. */
export function pieceSprite() {
  const symbols = [];
  for (const color of ['w', 'b']) for (const type of 'pnbrqk') symbols.push(symbol(color, type));
  return `<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden">${symbols.join('')}</svg>`;
}

const NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

/** "White knight" for "N". */
export function pieceLabel(letter) {
  return `${letter === letter.toUpperCase() ? 'White' : 'Black'} ${NAMES[letter.toLowerCase()]}`;
}

/** Markup for a piece given as a FEN letter ("N" white knight, "q" black queen). */
// The view box trims the empty margin round the artwork (halo included), so pieces fill more of
// their square and are easier to see.
export function pieceSVG(letter, className = 'piece') {
  const color = letter === letter.toUpperCase() ? 'w' : 'b';
  const type = letter.toLowerCase();
  const label = pieceLabel(letter);
  return `<svg class="${className}" viewBox="4 1 92 92" role="img" aria-label="${label}"><use href="#pc-${color}${type}"/></svg>`;
}
