// Converts the editor's grid model into MathML elementary-math markup.
// Pure module (no DOM) so it can be unit tested in Node.
//
// Grid model:
//   { rows: [{ carries: boolean, cells: string[], strikes: boolean[], locs?: string[] }], cols: number }
//   locs (carries rows only, optional): each carry's position (mscarry location); missing = "n"
//   strikes[c]: false, or the crossout style for that digit (true = opts.crossout)
// Options:
//   { mode: 'addition'|'subtraction'|'multiplication'|'repeating'|'longdiv',
//     longdivstyle, divisor, result }
//
// Positions: the polyfill (and the MathML spec) aligns every row on a decimal
// point. A row's "alignment boundary" is the grid column holding its decimal
// point (or the column just right of its last integer digit). Every row gets
// position = D - boundary, where D is the stack's decimal column, so the
// rendering reproduces the grid exactly.

export const LONGDIV_STYLES = [
  'lefttop',
  'stackedrightright',
  'mediumstackedrightright',
  'shortstackedrightright',
  'righttop',
  'left/\\right',
  'left)(right',
  ':right=right',
  'stackedleftleft',
  'stackedleftlinetop',
];

const NUMERIC = /^[0-9.,]$/;
const DIGIT = /^[0-9]$/;
const DASH = /^[-_‒–—−]$/;
const LETTER = /^\p{L}$/u;
// MathML defaults for mscarries; opts.carryLocation / opts.crossout override them.
const DEFAULT_LOCATION = 'n';
const DEFAULT_CROSSOUT = 'updiagonalstrike';

const OPERATOR_MAP = {
  '-': '−',
  '*': '×',
  'x': '×',
  'X': '×',
  '/': '÷',
};

function escapeXml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Character typed in a cell -> MathML leaf. */
function leafFor(ch) {
  if (NUMERIC.test(ch) || /^[0-9]+$/.test(ch)) return `<mn>${escapeXml(ch)}</mn>`;
  if (ch.length > 1 && /^[0-9.,]+$/.test(ch)) return `<mn>${escapeXml(ch)}</mn>`;
  if (ch.length === 1 && LETTER.test(ch) && !OPERATOR_MAP[ch]) return `<mi>${escapeXml(ch)}</mi>`;
  return `<mo>${escapeXml(OPERATOR_MAP[ch] ?? ch)}</mo>`;
}

function extent(cells) {
  let L = -1, R = -1;
  cells.forEach((c, i) => {
    if (c) {
      if (L < 0) L = i;
      R = i;
    }
  });
  return [L, R];
}

/** Classify a grid row: 'empty' | 'line' | 'carries' | 'content'. */
export function classifyRow(row) {
  const filled = row.cells.filter(c => c);
  const anyStrike = row.strikes.some(Boolean);
  if (filled.length === 0) return anyStrike && !row.carries ? 'content' : 'empty';
  if (row.carries) return 'carries';
  if (filled.every(c => DASH.test(c))) return 'line';
  return 'content';
}

/**
 * Split a content row into tokens (numbers are grouped into a single <mn>).
 * Returns { L, R, tokens: [{kind, text, start, end}], boundary, explicitPoint }.
 */
function analyzeContent(cells) {
  const [L, R] = extent(cells);
  const tokens = [];
  let i = L;
  while (i <= R) {
    const c = cells[i];
    if (!c) {
      tokens.push({ kind: 'none', start: i, end: i });
      i++;
    } else if (c.length === 1 && NUMERIC.test(c) && runHasDigit(cells, i, R)) {
      let j = i;
      while (j + 1 <= R && cells[j + 1] && cells[j + 1].length === 1 && NUMERIC.test(cells[j + 1])) j++;
      // A trailing "," is punctuation, not part of the number.
      while (j > i && cells[j] === ',') j--;
      tokens.push({ kind: 'mn', text: cells.slice(i, j + 1).join(''), start: i, end: j });
      i = j + 1;
    } else {
      tokens.push({ kind: 'other', text: c, start: i, end: i });
      i++;
    }
  }

  // Mirror the polyfill's (msrow) alignment rule exactly, walking the children
  // that will be emitted: the alignment point is the first "." (in an <mn>, or
  // a lone "." cell), or else the first non-<mn> child after a number;
  // with neither, it is just past the end of the row.
  let boundary = R + 1;
  let explicitPoint = -1;
  let foundNumber = false;
  for (const t of tokens) {
    const text = t.kind === 'none' ? '' : t.text;
    const isMn = t.kind === 'mn' || (t.kind === 'other' && leafFor(text).startsWith('<mn'));
    if (isMn) {
      const p = text.indexOf('.');
      if (p >= 0) {
        boundary = t.start + p;
        // Only a point inside a real number (with digits) says where the stack's decimal column is.
        if (t.kind === 'mn') explicitPoint = boundary;
        break;
      }
      foundNumber = true;
    } else if (foundNumber || text === '.') {
      boundary = t.start;
      break;
    }
  }
  return { L, R, tokens, boundary, explicitPoint };
}

function runHasDigit(cells, i, R) {
  for (let j = i; j <= R && cells[j] && cells[j].length === 1 && NUMERIC.test(cells[j]); j++) {
    if (DIGIT.test(cells[j])) return true;
  }
  return false;
}

function dashRuns(cells) {
  const runs = [];
  let start = -1;
  for (let i = 0; i <= cells.length; i++) {
    const isDash = i < cells.length && cells[i] && DASH.test(cells[i]);
    if (isDash && start < 0) start = i;
    if (!isDash && start >= 0) {
      runs.push([start, i - 1]);
      start = -1;
    }
  }
  return runs;
}

function posAttr(pos) {
  return pos ? ` position="${pos}"` : '';
}

/**
 * Work out the stack's decimal column.
 * Returns { column, explicit, conflicts } where `column` is a grid column index
 * (it may equal `cols` — a virtual column just past the right edge).
 */
export function findDecimalColumn(analyzed) {
  const counts = new Map();
  for (const a of analyzed) {
    if (a.explicitPoint >= 0) counts.set(a.explicitPoint, (counts.get(a.explicitPoint) || 0) + 1);
  }
  if (counts.size > 0) {
    let best = -1, bestCount = -1;
    for (const [col, n] of counts) {
      if (n > bestCount || (n === bestCount && col > best)) {
        best = col;
        bestCount = n;
      }
    }
    return { column: best, explicit: true, conflicts: counts.size > 1 };
  }
  // No decimal point typed anywhere: the numbers are integers, so the point sits
  // just to the right of the right-most digit (right alignment).
  let column = 0;
  for (const a of analyzed) column = Math.max(column, a.boundary);
  return { column, explicit: false, conflicts: false };
}

/**
 * Build the MathML.
 * @returns {{ mathml: string, decimal: {column:number, explicit:boolean}, warnings: string[] }}
 */
export function generate(model, opts = {}) {
  const warnings = [];
  let srcRows = model.rows;

  // Long division: the divisor and quotient are typed in the grid. Pull them
  // out (they become the first two children of mlongdiv); the rest is the stack.
  let divisorML = '<none/>', quotientML = '<none/>';
  const longdivstyle = opts.longdivstyle || 'lefttop';
  if (opts.mode === 'longdiv') {
    const a = analyzeLongDiv(srcRows, longdivstyle);
    if (a) {
      srcRows = srcRows.map(r => ({ ...r, cells: [...r.cells], strikes: [...r.strikes] }));
      const take = (seg) => {
        const chars = srcRows[seg.row].cells.slice(seg.L, seg.R + 1);
        for (let c = seg.L; c <= seg.R; c++) {
          srcRows[seg.row].cells[c] = '';
          srcRows[seg.row].strikes[c] = false;
        }
        return segmentML(chars);
      };
      if (a.divisor) divisorML = take(a.divisor);
      if (a.quotient) quotientML = take(a.quotient);
    }
  }

  const rows = srcRows.map(r => ({ ...r, kind: classifyRow(r) }));

  const contentInfo = new Map();
  rows.forEach((r, i) => {
    if (r.kind === 'content') contentInfo.set(i, analyzeContent(r.cells));
  });
  const decimal = findDecimalColumn([...contentInfo.values()].filter(a => a.L >= 0));
  if (decimal.conflicts) {
    warnings.push('Decimal points are typed in different columns; using the most common column. Rows with a different decimal column get a non-zero position.');
  }
  const D = decimal.column;

  // Overall width of non-line content (decides whether a line is "full width").
  let minL = Infinity, maxR = -Infinity;
  rows.forEach(r => {
    if (r.kind === 'content' || r.kind === 'carries') {
      const [L, R] = extent(r.cells);
      if (L >= 0) {
        minL = Math.min(minL, L);
        maxR = Math.max(maxR, R);
      }
    }
  });

  const nextNonEmpty = (i) => {
    for (let j = i + 1; j < rows.length; j++) if (rows[j].kind !== 'empty') return j;
    return -1;
  };

  const out = [];
  const carriesEmitted = new Set(); // content rows whose strikes were folded into a carries row

  const crossout = opts.crossout || DEFAULT_CROSSOUT;
  // Each carry has its own position (locs). The row gets the most common one as
  // its location; carries placed differently are wrapped in <mscarry location>.
  const emitCarries = (carryCells, strikes, locs = []) => {
    const cols = [];
    carryCells.forEach((c, i) => { if (c || strikes[i]) cols.push(i); });
    if (cols.length === 0) return;
    const L = cols[0], R = cols[cols.length - 1];
    const locOf = (i) => locs[i] || DEFAULT_LOCATION;
    const counts = new Map();
    for (let i = L; i <= R; i++) if (carryCells[i]) counts.set(locOf(i), (counts.get(locOf(i)) || 0) + 1);
    const rowLoc = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || DEFAULT_LOCATION;
    const rowLocAttr = rowLoc !== DEFAULT_LOCATION ? ` location="${escapeXml(rowLoc)}"` : '';
    const kids = [];
    for (let i = L; i <= R; i++) {
      const c = carryCells[i];
      const inner = c ? leafFor(c) : '<none/>';
      const loc = c ? locOf(i) : rowLoc;
      // An mscarry states its location whenever it isn't "n": the polyfill doesn't
      // let mscarry inherit the location of its mscarries.
      const locAttr = loc !== DEFAULT_LOCATION || loc !== rowLoc ? ` location="${escapeXml(loc)}"` : '';
      const style = typeof strikes[i] === 'string' ? strikes[i] : crossout;
      if (strikes[i]) kids.push(`<mscarry${locAttr} crossout="${escapeXml(style)}">${inner}</mscarry>`);
      else if (loc !== rowLoc) kids.push(`<mscarry${locAttr}>${inner}</mscarry>`);
      else kids.push(inner);
    }
    out.push({ tag: 'mscarries', attrs: posAttr(D - (R + 1)) + rowLocAttr, kids });
  };

  rows.forEach((r, i) => {
    if (r.kind === 'empty') return;

    if (r.kind === 'carries') {
      const n = nextNonEmpty(i);
      let strikes = new Array(r.cells.length).fill(false);
      if (n >= 0 && rows[n].kind === 'content') {
        strikes = rows[n].strikes.slice();
        carriesEmitted.add(n);
      } else {
        warnings.push(`Row ${i + 1} is a carries row but the row after it is not a number row.`);
      }
      emitCarries(r.cells, strikes, r.locs);
      return;
    }

    if (r.kind === 'line') {
      for (const [L, R] of dashRuns(r.cells)) {
        // A plain <msline/> spans exactly the width of the stack's content, so use
        // it only for a line that matches that width. A line sticking out past the
        // content (or shorter than it) gets an explicit length and position.
        // In long division the polyfill stretches a plain <msline/> across the
        // divisor and ")" too, so there it always gets an explicit length.
        if (L === minL && R === maxR && opts.mode !== 'longdiv') {
          out.push({ tag: 'msline', attrs: '', kids: null });
        } else {
          out.push({ tag: 'msline', attrs: ` length="${R - L + 1}"${posAttr(D - (R + 1))}`, kids: null });
        }
      }
      return;
    }

    // content row
    if (!carriesEmitted.has(i) && r.strikes.some(Boolean)) {
      emitCarries(new Array(r.cells.length).fill(''), r.strikes.slice());
    }
    const a = contentInfo.get(i);
    if (a.L < 0) return;
    const pos = posAttr(D - a.boundary);
    if (a.tokens.length === 1 && a.tokens[0].kind === 'mn') {
      out.push({ tag: 'mn', attrs: pos, text: a.tokens[0].text });
    } else {
      const kids = a.tokens.map(t =>
        t.kind === 'none' ? '<none/>' : t.kind === 'mn' ? `<mn>${escapeXml(t.text)}</mn>` : leafFor(t.text));
      out.push({ tag: 'msrow', attrs: pos, kids });
    }
  });

  const indent = '    ';
  const lines = out.map(e => {
    if (e.tag === 'mn') return `${indent}<mn${e.attrs}>${escapeXml(e.text)}</mn>`;
    if (e.kids === null) return `${indent}<${e.tag}${e.attrs}/>`;
    return `${indent}<${e.tag}${e.attrs}>${e.kids.join('')}</${e.tag}>`;
  });

  let open, close;
  if (opts.mode === 'longdiv') {
    open = `  <mlongdiv longdivstyle="${escapeXml(longdivstyle)}">`;
    close = '  </mlongdiv>';
    lines.unshift(`${indent}${divisorML}`, `${indent}${quotientML}`);
  } else {
    open = '  <mstack>';
    close = '  </mstack>';
  }
  const mathml = ['<math display="block">', open, ...lines, close, '</math>'].join('\n');
  return { mathml, decimal, warnings };
}

/** A run of grid cells (divisor or quotient) -> MathML. */
function segmentML(cells) {
  const { tokens } = analyzeContent(cells);
  const kids = tokens.filter(t => t.kind !== 'none')
    .map(t => (t.kind === 'mn' ? `<mn>${escapeXml(t.text)}</mn>` : leafFor(t.text)));
  if (kids.length === 0) return '<none/>';
  return kids.length === 1 ? kids[0] : `<mrow>${kids.join('')}</mrow>`;
}

// --------------------------------------------------------- long division
//
// Where the divisor and quotient sit in the grid depends on the style:
//   divisor:  same row as the dividend, left of it (LEFT_DIVISOR) or right of it,
//             separated from it by at least one empty cell.
//   quotient: the row above the dividend (QUOTIENT_ABOVE), the dividend's row
//             (INLINE, after the dividend/divisor), or the row below, on the
//             divisor's side.

export const LEFT_DIVISOR = new Set(['lefttop', 'stackedleftlinetop', 'stackedleftleft', 'left/\\right', 'left)(right']);
export const QUOTIENT_ABOVE = new Set(['lefttop', 'stackedleftlinetop', 'righttop']);
export const INLINE = new Set(['left/\\right', 'left)(right', ':right=right']);

/** Runs of non-empty cells: [{L, R}]. */
function groups(cells) {
  const out = [];
  let start = -1;
  for (let i = 0; i <= cells.length; i++) {
    const filled = i < cells.length && !!cells[i];
    if (filled && start < 0) start = i;
    if (!filled && start >= 0) {
      out.push({ L: start, R: i - 1 });
      start = -1;
    }
  }
  return out;
}

const span = (row, gs) => (gs.length ? { row, L: gs[0].L, R: gs[gs.length - 1].R } : null);

/**
 * Find the dividend, divisor and quotient in the grid.
 * @returns {null | {d:number, dividend:{row,L,R}, divisor:{row,L,R}|null, quotient:{row,L,R}|null}}
 */
export function analyzeLongDiv(rows, style) {
  const isContent = (r) => classifyRow(r) === 'content' && r.cells.some(Boolean);
  const content = [];
  rows.forEach((r, i) => { if (isContent(r)) content.push(i); });
  if (content.length === 0) return null;

  // The dividend row is the first one holding two separate numbers (dividend + divisor).
  // With the quotient above, skip the top row (that's the quotient, e.g. "25 R 1").
  const withTwo = content.filter(i => groups(rows[i].cells).length >= 2);
  let d;
  if (QUOTIENT_ABOVE.has(style)) {
    d = withTwo.find(i => i > content[0]) ?? withTwo[0] ?? content[0];
  } else {
    d = withTwo[0] ?? content[0];
  }

  const g = groups(rows[d].cells);
  const left = LEFT_DIVISOR.has(style);
  let dividend, divisor = null, quotient = null;
  if (g.length >= 2) {
    [divisor, dividend] = left ? [g[0], g[1]] : [g[1], g[0]];
  } else {
    dividend = g[0];
  }

  if (INLINE.has(style)) {
    quotient = span(d, g.slice(2));
  } else if (QUOTIENT_ABOVE.has(style)) {
    for (let i = d - 1; i >= 0; i--) {
      if (!rows[i].cells.some(Boolean)) continue;
      if (isContent(rows[i])) quotient = span(i, groups(rows[i].cells));
      break;
    }
  } else if (d + 1 < rows.length && isContent(rows[d + 1])) {
    const gg = groups(rows[d + 1].cells);
    quotient = span(d + 1, left ? gg.filter(x => x.R < dividend.L) : gg.filter(x => x.L > dividend.R));
  }

  return {
    d,
    dividend: { row: d, ...dividend },
    divisor: divisor && { row: d, ...divisor },
    quotient,
  };
}

/**
 * Move the divisor and quotient to where `toStyle` puts them, growing the grid
 * if needed. Pure: returns { rows, cols, shift: {top, left} }.
 */
export function relayoutLongDiv(model, fromStyle, toStyle) {
  let rows = model.rows.map(r => ({ ...r, cells: [...r.cells], strikes: [...r.strikes] }));
  let cols = model.cols;
  const shift = { top: 0, left: 0 };
  const a = analyzeLongDiv(rows, fromStyle);
  if (!a) return { rows, cols, shift };

  const take = (seg) => {
    if (!seg) return [];
    const chars = rows[seg.row].cells.slice(seg.L, seg.R + 1);
    for (let c = seg.L; c <= seg.R; c++) {
      rows[seg.row].cells[c] = '';
      rows[seg.row].strikes[c] = false;
    }
    return chars;
  };
  const V = take(a.divisor);
  const Q = take(a.quotient);
  let d = a.d;
  let { L, R } = a.dividend;
  const blankRow = () => ({ carries: false, cells: Array(cols).fill(''), strikes: Array(cols).fill(false) });

  const left = LEFT_DIVISOR.has(toStyle);
  let qRow = null;
  if (Q.length && !INLINE.has(toStyle)) {
    qRow = QUOTIENT_ABOVE.has(toStyle) ? d - 1 : d + 1;
    // Need a free spot for the quotient: insert a row if the neighbour is a line or carries row.
    const neighbour = rows[qRow];
    if (neighbour && neighbour.cells.some(Boolean) && classifyRow(neighbour) !== 'content') {
      if (qRow < d) {
        rows.splice(d, 0, blankRow());
        d++;
        qRow = d - 1;
      } else {
        rows.splice(d + 1, 0, blankRow());
      }
    }
  }

  // Quotient over the dividend: line up decimal points, otherwise right-align.
  const dividendChars = rows[d].cells.slice(L, R + 1);
  const pDiv = dividendChars.indexOf('.');
  const pQ = Q.indexOf('.');
  const qAboveStart = pDiv >= 0 && pQ >= 0 ? L + pDiv - pQ : R - Q.length + 1;

  const place = []; // [row, startCol, chars]
  if (V.length) place.push(left ? [d, L - 1 - V.length, V] : [d, R + 2, V]);
  if (Q.length) {
    if (toStyle === ':right=right') place.push([d, R + 2 + (V.length ? V.length + 1 : 0), Q]);
    else if (INLINE.has(toStyle)) place.push([d, R + 2, Q]);
    else if (QUOTIENT_ABOVE.has(toStyle)) place.push([qRow, qAboveStart, Q]);
    else place.push([qRow, left ? L - 1 - Q.length : R + 2, Q]);
  }

  // Grow the grid to fit.
  let top = 0, bottom = 0, padL = 0, padR = 0;
  for (const [r, c0, chars] of place) {
    top = Math.max(top, -r);
    bottom = Math.max(bottom, r - (rows.length - 1));
    padL = Math.max(padL, -c0);
    padR = Math.max(padR, c0 + chars.length - 1 - (cols - 1));
  }
  if (padL || padR) {
    cols += padL + padR;
    rows = rows.map(r => ({
      ...r,
      cells: [...Array(padL).fill(''), ...r.cells, ...Array(padR).fill('')],
      strikes: [...Array(padL).fill(false), ...r.strikes, ...Array(padR).fill(false)],
    }));
  }
  rows = [...Array.from({ length: top }, blankRow), ...rows, ...Array.from({ length: bottom }, blankRow)];
  shift.top = top;
  shift.left = padL;

  for (const [r, c0, chars] of place) {
    chars.forEach((ch, i) => { rows[r + top].cells[c0 + padL + i] = ch; });
  }
  return { rows, cols, shift };
}

/**
 * Add empty rows/columns so there are at least `margin` empty ones on every side
 * of the filled-in cells (and of carries rows). Pure: returns { rows, cols, added: {top, left} }.
 */
export function padToMargin(model, margin) {
  let { rows, cols } = model;
  let minR = Infinity, maxR = -Infinity, minC = Infinity, maxC = -Infinity;
  rows.forEach((row, r) => {
    const used = row.cells.some(Boolean) || row.carries;
    row.cells.forEach((cell, c) => {
      if (cell) {
        minC = Math.min(minC, c);
        maxC = Math.max(maxC, c);
      }
    });
    if (used) {
      minR = Math.min(minR, r);
      maxR = Math.max(maxR, r);
    }
  });
  const none = { top: 0, left: 0 };
  if (minR === Infinity) return { rows, cols, added: none };
  if (minC === Infinity) { minC = 0; maxC = 0; }

  const top = Math.max(0, margin - minR);
  const bottom = Math.max(0, maxR + margin - (rows.length - 1));
  const left = Math.max(0, margin - minC);
  const right = Math.max(0, maxC + margin - (cols - 1));
  if (!(top || bottom || left || right)) return { rows, cols, added: none };

  cols += left + right;
  const blank = () => ({ carries: false, cells: Array(cols).fill(''), strikes: Array(cols).fill(false) });
  rows = [
    ...Array.from({ length: top }, blank),
    ...rows.map(r => ({
      ...r,
      cells: [...Array(left).fill(''), ...r.cells, ...Array(right).fill('')],
      strikes: [...Array(left).fill(false), ...r.strikes, ...Array(right).fill(false)],
      ...(r.locs ? { locs: [...Array(left).fill(''), ...r.locs, ...Array(right).fill('')] } : {}),
    })),
    ...Array.from({ length: bottom }, blank),
  ];
  return { rows, cols, added: { top, left } };
}

/** Bounding box of the filled-in cells (carries rows count even when empty), or null. */
function contentBox(rows) {
  let minR = Infinity, maxR = -Infinity, minC = Infinity, maxC = -Infinity;
  rows.forEach((row, r) => {
    row.cells.forEach((cell, c) => {
      if (cell) {
        minC = Math.min(minC, c);
        maxC = Math.max(maxC, c);
      }
    });
    if (row.cells.some(Boolean) || row.carries) {
      minR = Math.min(minR, r);
      maxR = Math.max(maxR, r);
    }
  });
  if (minR === Infinity) return null;
  if (minC === Infinity) { minC = 0; maxC = 0; }
  return { minR, maxR, minC, maxC };
}

/**
 * Crop to the filled-in cells plus `margin` empty rows/columns on each side.
 * `keepRows` ({from, to}) are kept even if blank (e.g. a template's rows for the user to fill in).
 * Pure: returns { rows, cols } ({ rows: [], cols: 0 } if nothing is filled in).
 */
export function trimToContent(model, margin, keepRows = null) {
  let box = contentBox(model.rows);
  if (keepRows) {
    box = box || { minR: keepRows.from, maxR: keepRows.to, minC: 0, maxC: 0 };
    box.minR = Math.min(box.minR, keepRows.from);
    box.maxR = Math.max(box.maxR, keepRows.to);
  }
  if (!box) return { rows: [], cols: 0 };
  const cols = box.maxC - box.minC + 1 + 2 * margin;
  const blank = () => ({ carries: false, cells: Array(cols).fill(''), strikes: Array(cols).fill(false) });
  const pad = (arr, fill) => [...Array(margin).fill(fill), ...arr, ...Array(margin).fill(fill)];
  const rows = [
    ...Array.from({ length: margin }, blank),
    ...model.rows.slice(box.minR, box.maxR + 1).map(r => ({
      ...r,
      cells: pad(r.cells.slice(box.minC, box.maxC + 1), ''),
      strikes: pad(r.strikes.slice(box.minC, box.maxC + 1), false),
      ...(r.locs ? { locs: pad(r.locs.slice(box.minC, box.maxC + 1), '') } : {}),
    })),
    ...Array.from({ length: margin }, blank),
  ];
  return { rows, cols };
}

/**
 * Put a (trimmed) block into a grid of at least nRows x nCols, centred
 * horizontally and near the top (at most `maxTop` extra rows above).
 * Pure: returns { rows, cols }.
 */
export function placeInGrid(block, nRows, nCols, maxTop = 1) {
  const rowsN = Math.max(nRows, block.rows.length);
  const cols = Math.max(nCols, block.cols);
  const left = Math.floor((cols - block.cols) / 2);
  const top = Math.min(maxTop, Math.floor((rowsN - block.rows.length) / 2));
  const blank = () => ({ carries: false, cells: Array(cols).fill(''), strikes: Array(cols).fill(false) });
  const rows = Array.from({ length: rowsN }, blank);
  block.rows.forEach((r, i) => {
    const dst = rows[top + i];
    dst.carries = r.carries;
    r.cells.forEach((cell, c) => { dst.cells[left + c] = cell; });
    r.strikes.forEach((s, c) => { dst.strikes[left + c] = s; });
    if (r.locs) {
      dst.locs = Array(cols).fill('');
      r.locs.forEach((l, c) => { dst.locs[left + c] = l; });
    }
  });
  return { rows, cols };
}
