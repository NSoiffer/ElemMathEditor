// Converts pasted MathML (an mstack or mlongdiv) into the editor's grid model.
//
// This is the reverse of generate.js. Each row is laid out the way the
// elem-math polyfill lays it out (see processChild / process_msrow /
// addUnderlineToCells in elemMath.js), using column positions measured from
// the stack's decimal point:
//   p = 0 is the first column right of the alignment point, p = -1 the column
//   just left of it, and so on. A row with n cells, `nRight` of them right of
//   its alignment point, and a total shift s (position + msgroup shift) puts
//   cell i at p = i - (n - nRight) - s.
//
// Limitations (anything else is rejected with a message, or noted in `warnings`):
//   - only token elements (mn, mo, mi, mtext, none, ...) inside rows; no mfrac etc.
//   - stackalign="decimalpoint" (the default) or "right"
//   - mstyle is unwrapped; its attributes, charspacing, charalign,
//     mslinethickness, scriptsizemultiplier and colors are ignored
//   - carry positions and crossout styles are kept for each carry / crossed-out digit
//   - msgroup is flattened (it comes back out as per-row `position`)

import { relayoutLongDiv, LONGDIV_STYLES } from './generate.js';

export class ImportError extends Error {}

const TOKENS = new Set(['mn', 'mo', 'mi', 'mtext', 'ms', 'none', 'mspace']);
const DEFAULT_CROSSOUT = 'updiagonalstrike';

/**
 * Read pasted text and return { stack, warnings } for its mstack/mlongdiv (or throw ImportError).
 * Wrappers with a single child (mstyle, mrow) around the stack are unwrapped.
 */
export function findStack(text) {
  let src = text.trim();
  if (!src.startsWith('<')) throw new ImportError('That doesn\'t look like MathML. Paste a <math>, <mstack> or <mlongdiv> element.');
  // Parse inside <math> so MathML rules apply (e.g. <none/> is self-closing).
  if (!/^<(?:[\w-]+:)?math[\s>]/.test(src)) src = `<math>${src}</math>`;
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${src}`, 'text/html');
  const roots = [...doc.body.children];
  if (roots.length !== 1 || roots[0].localName !== 'math') {
    throw new ImportError('Paste a single <math>, <mstack> or <mlongdiv> element.');
  }
  const warnings = [];
  let el = roots[0];
  if (el.getAttribute('decimalpoint') && el.getAttribute('decimalpoint') !== '.') checkDecimalPoint(el);
  for (;;) {
    const kids = [...el.children];
    if (kids.length !== 1) break;
    const kid = kids[0];
    if (kid.localName === 'mstack' || kid.localName === 'mlongdiv') {
      checkDecimalPoint(kid);
      return { stack: kid, warnings };
    }
    if (kid.localName !== 'mstyle' && kid.localName !== 'mrow') break;
    checkDecimalPoint(kid);
    const ignored = [...kid.attributes].map(a => a.name).filter(n => n !== 'decimalpoint');
    if (ignored.length) warnings.push(`The <${kid.localName}> around the stack was removed (its ${ignored.join(', ')} ignored).`);
    el = kid;
  }
  throw new ImportError('The <math> element must contain exactly one <mstack> or <mlongdiv> (optionally inside an <mstyle>).');
}

/** The grid only knows "." as a decimal point. */
function checkDecimalPoint(el) {
  const bad = [el, ...el.querySelectorAll('[decimalpoint]')]
    .map(e => e.getAttribute('decimalpoint')).find(v => v && v !== '.');
  if (bad) throw new ImportError(`decimalpoint="${bad}" isn't supported; only "." can be used as the decimal point.`);
}

const int = (v) => {
  const n = parseInt(v ?? '0', 10);
  return Number.isFinite(n) ? n : 0;
};

/** The text of a token element ('' for <none/> and <mspace/>). */
function tokenText(el) {
  if (!TOKENS.has(el.localName)) {
    throw new ImportError(`<${el.localName}> isn't supported inside a row; only simple elements such as <mn>, <mo> and <mi> are.`);
  }
  return el.localName === 'none' || el.localName === 'mspace' ? '' : el.textContent.trim();
}

/** Grid cells for an expression made of tokens (and mrows of tokens): one per digit of an <mn>. */
function exprCells(el) {
  if (el.localName === 'mn') return [...el.textContent.trim()];
  if (el.localName === 'mrow' || el.localName === 'mstyle') return [...el.children].flatMap(exprCells);
  const t = tokenText(el);
  return [t];
}

/**
 * Lay out an mstack / mlongdiv element.
 * @returns {{ rows, cols, mode, longdivstyle?, carryLocation?, crossout?, warnings: string[] }}
 */
export function importStack(stack) {
  const warnings = [];
  const warn = (msg) => { if (!warnings.includes(msg)) warnings.push(msg); };

  // How rows line up: on the decimal point (default), or on their right or left
  // edges. The grid reproduces the look; the MathML written back out always
  // uses decimal-point alignment with positions.
  const stackAlign = (stack.getAttribute('stackalign') || 'decimalpoint').toLowerCase();
  let align = { decimalpoint: 'decimal', right: 'right', left: 'left', center: 'left' }[stackAlign];
  if (!align) {
    warn(`stackalign="${stackAlign}" isn't valid; the numbers were lined up on their decimal points.`);
    align = 'decimal';
  }
  if (stackAlign === 'center') warn('stackalign="center" is not supported; the rows were lined up on their left edges.');
  if (align !== 'decimal') warn(`The rows keep their ${stackAlign} alignment in the grid, but the MathML is written with decimal-point alignment.`);
  const useDecimal = align === 'decimal';
  for (const attr of ['charalign', 'charspacing', 'align']) {
    if (stack.hasAttribute(attr)) warn(`The ${attr} attribute was ignored.`);
  }

  const isLongDiv = stack.localName === 'mlongdiv';
  const children = [...stack.children];
  if (isLongDiv && children.length < 3) {
    throw new ImportError('An <mlongdiv> needs a divisor, a quotient and at least one row (the dividend).');
  }

  // Rows in polyfill order. Content/carries rows: { kind, cells: [{p, text}] };
  // carries rows also { crossouts: Map(p -> style) }. Lines: { kind: 'line', from, to } or { full: true }.
  const rows = [];
  const locations = new Set();
  const crossoutStyles = new Set();

  /** Cells of an msrow-like element and how many lie right of its alignment point (process_msrow). */
  const rowCells = (els) => {
    const texts = [];
    let nRight = 0, pastAlign = false, foundNumber = false;
    for (const el of els) {
      if (el.localName === 'mn') {
        const chars = [...el.textContent.trim()];
        texts.push(...chars);
        if (pastAlign) {
          nRight += chars.length;
        } else {
          const i = chars.indexOf(el.getAttribute('decimalpoint') || '.');
          if (i >= 0) {
            nRight += chars.length - i;
            pastAlign = true;
          }
        }
        foundNumber = true;
      } else {
        const t = tokenText(el);
        texts.push(t);
        if (pastAlign || foundNumber || t === '.') {
          nRight += 1;
          pastAlign = true;
        }
      }
    }
    return { texts, nRight: useDecimal ? nRight : 0 };
  };

  // Column of each cell of a row, as the polyfill places it. A row is padded on
  // the right by a positive shift or on the left by a negative one; then rows
  // line up on their decimal point (whose index the left padding doesn't move),
  // or on their right or left edges.
  let lastN = 0; // padded length of the last row placed (msline in left alignment needs it)
  const place = (texts, nRight, shift) => {
    const n = texts.length, padL = Math.max(0, -shift), padR = Math.max(0, shift);
    const N = padL + n + padR;
    lastN = N;
    return texts.map((text, i) => {
      const d = padL + i;
      const p = align === 'decimal' ? d - (n + padR - nRight) : align === 'right' ? d - N : d;
      return { p, text };
    });
  };

  const processChildren = (els, position, rowShift) => {
    for (const el of els) {
      processChild(el, position);
      position += rowShift;
    }
  };

  const processChild = (el, position) => {
    const shift = position + int(el.getAttribute('position'));
    const name = el.localName;
    switch (name) {
      case 'msgroup':
        processChildren([...el.children], shift, int(el.getAttribute('shift')));
        return;
      case 'msline': {
        const length = int(el.getAttribute('length'));
        if (el.hasAttribute('mslinethickness')) warn('mslinethickness was ignored.');
        // It underlines the previous row, counting from that row's alignment point
        // (its right edge when not aligning on decimal points).
        const end = align === 'left' ? lastN - shift : -shift;
        rows.push(length <= 0 ? { kind: 'line', full: true } : { kind: 'line', from: end - length, to: end - 1 });
        return;
      }
      case 'mscarries': {
        const rowLoc = el.getAttribute('location') || 'n';
        const rowCross = el.getAttribute('crossout') || 'none';
        if (el.hasAttribute('scriptsizemultiplier')) warn('scriptsizemultiplier was ignored.');
        const texts = [];
        const crossouts = [];
        const locList = [];
        for (const child of el.children) {
          let loc = rowLoc, cross = rowCross, content = child;
          if (child.localName === 'mscarry') {
            loc = child.getAttribute('location') || rowLoc;
            cross = child.getAttribute('crossout') || rowCross;
            const inner = [...child.children];
            if (inner.length > 1) throw new ImportError('An <mscarry> may contain only one element.');
            content = inner[0] || null;
          }
          texts.push(content ? exprCells(content).join('') : '');
          crossouts.push(cross);
          locList.push(texts[texts.length - 1] ? loc : '');
          if (content && texts[texts.length - 1]) locations.add(loc);
          if (cross !== 'none') crossoutStyles.add(cross);
        }
        // Carries line up with the right end of the row they annotate, so with
        // left alignment they're placed once that row is known (see below).
        const savedN = lastN;
        const cells = align === 'left'
          ? texts.map((text, i) => ({ rel: Math.max(0, -shift) + i - (Math.max(0, -shift) + texts.length + Math.max(0, shift)), text }))
          : place(texts, 0, shift);
        lastN = savedN;
        rows.push({ kind: 'carries', cells, crossoutList: crossouts, locList });
        return;
      }
      case 'mstyle': {
        if (el.attributes.length) warn('Attributes on <mstyle> inside the stack were ignored.');
        const kids = [...el.children];
        if (kids.length === 1 && kids[0].localName === 'msline') {
          processChild(kids[0], shift);
          return;
        }
        const { texts, nRight } = rowCells(kids);
        rows.push({ kind: 'content', cells: place(texts, nRight, shift), N: lastN });
        return;
      }
      case 'msrow': {
        const { texts, nRight } = rowCells([...el.children]);
        rows.push({ kind: 'content', cells: place(texts, nRight, shift), N: lastN });
        return;
      }
      case 'mn': {
        const chars = [...el.textContent.trim()];
        const i = chars.indexOf(el.getAttribute('decimalpoint') || '.');
        const nRight = useDecimal && i >= 0 ? chars.length - i : 0;
        rows.push({ kind: 'content', cells: place(chars, nRight, shift), N: lastN });
        return;
      }
      case 'none':
        return;
      default: {
        const t = tokenText(el); // throws for non-token elements
        rows.push({ kind: 'content', cells: place([t], 0, shift), N: lastN });
      }
    }
  };

  processChildren(children.slice(isLongDiv ? 2 : 0), 0, 0);

  // Finish carries rows: left-aligned ones take their columns from the next
  // row's right end; a crossout on a carry strikes the digit below it.
  rows.forEach((row, i) => {
    if (row.kind !== 'carries') return;
    if (align === 'left') {
      const next = rows.slice(i + 1).find(r => r.kind === 'content');
      const right = next ? next.N : 0; // left alignment: p is the index from the row's left edge
      row.cells = row.cells.map(c => ({ p: right + c.rel, text: c.text }));
    }
    row.crossouts = new Map();
    row.cells.forEach((c, k) => { if (row.crossoutList[k] !== 'none') row.crossouts.set(c.p, row.crossoutList[k]); });
  });

  // Long division: divisor and quotient.
  let divisorCells = [], quotientCells = [];
  if (isLongDiv) {
    divisorCells = exprCells(children[0]).filter((t, i, a) => t !== '' || (i > 0 && i < a.length - 1));
    const q = children[1].localName === 'mn' || children[1].localName === 'msrow'
      ? rowCells(children[1].localName === 'mn' ? [children[1]] : [...children[1].children])
      : { texts: exprCells(children[1]), nRight: 0 };
    quotientCells = place(q.texts, q.nRight, 0);
  }

  // Column range.
  let minP = Infinity, maxP = -Infinity;
  const see = (p) => { minP = Math.min(minP, p); maxP = Math.max(maxP, p); };
  let contentMin = Infinity, contentMax = -Infinity;
  for (const row of rows) {
    if (row.kind === 'line') {
      if (!row.full) { see(row.from); see(row.to); }
    } else {
      for (const c of row.cells) {
        see(c.p);
        contentMin = Math.min(contentMin, c.p);
        contentMax = Math.max(contentMax, c.p);
      }
    }
  }
  if (contentMin === Infinity) { contentMin = minP; contentMax = maxP; }
  for (const row of rows) {
    if (row.kind === 'line' && row.full) {
      row.from = contentMin;
      row.to = contentMax;
      see(row.from);
      see(row.to);
    }
  }
  if (minP === Infinity) throw new ImportError('There is nothing in the stack to import.');

  // Long division: the dividend is the first number row. Quotient goes on a new
  // row just above it (aligned on the decimal point, as the polyfill does for
  // lefttop); the divisor goes left of it with one empty cell for the ")".
  const dividendIndex = rows.findIndex(r => r.kind === 'content' && r.cells.some(c => c.text));
  let divisorStart = 0;
  if (isLongDiv) {
    if (dividendIndex < 0) throw new ImportError('The <mlongdiv> has no dividend row.');
    const dividendL = Math.min(...rows[dividendIndex].cells.filter(c => c.text).map(c => c.p));
    divisorStart = dividendL - 1 - divisorCells.length;
    if (divisorCells.length) { see(divisorStart); }
    quotientCells.forEach(c => see(c.p));
  }

  const cols = maxP - minP + 1;
  const col = (p) => p - minP;
  const blank = () => ({ carries: false, cells: Array(cols).fill(''), strikes: Array(cols).fill(false) });
  const out = [];
  let pendingCrossouts = null;
  rows.forEach((row, i) => {
    if (isLongDiv && i === dividendIndex) {
      const q = blank();
      quotientCells.forEach(c => { q.cells[col(c.p)] = c.text; });
      out.push(q);
    }
    const r = blank();
    if (row.kind === 'line') {
      for (let p = row.from; p <= row.to; p++) r.cells[col(p)] = '-';
    } else {
      row.cells.forEach(c => { if (c.text) r.cells[col(c.p)] = c.text; });
      if (row.kind === 'carries') {
        r.carries = true;
        r.locs = Array(cols).fill('');
        row.cells.forEach((c, k) => { if (c.text) r.locs[col(c.p)] = row.locList[k] || 'n'; });
        pendingCrossouts = row.crossouts;
      } else if (pendingCrossouts) {
        for (const [p, style] of pendingCrossouts) r.strikes[col(p)] = style;
        pendingCrossouts = null;
      }
      if (row.kind === 'content' && r.cells.filter(Boolean).every(t => /^[-_‒–—−]$/.test(t)) && r.cells.some(Boolean)) {
        warn('A row holding only a minus sign will be read as a line.');
      }
      if (isLongDiv && i === dividendIndex) {
        divisorCells.forEach((t, k) => { r.cells[col(divisorStart) + k] = t; });
      }
    }
    out.push(r);
  });

  // Carry position / crossout style: one of each for the whole problem.
  const result = { rows: out, cols, warnings };
  // The most common carry position becomes the setting for new carries.
  if (locations.size) {
    const counts = new Map();
    rows.forEach(r => (r.locList || []).forEach(l => { if (l) counts.set(l, (counts.get(l) || 0) + 1); }));
    result.carryLocation = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  }
  // The most common crossout style becomes the setting for new crossouts.
  if (crossoutStyles.size) {
    const counts = new Map();
    out.forEach(r => r.strikes.forEach(st => { if (typeof st === 'string') counts.set(st, (counts.get(st) || 0) + 1); }));
    result.crossout = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || [...crossoutStyles][0];
  }

  if (isLongDiv) {
    result.mode = 'longdiv';
    let style = stack.getAttribute('longdivstyle') || 'lefttop';
    if (!LONGDIV_STYLES.includes(style)) {
      warn(`longdivstyle="${style}" isn't one of the supported layouts; lefttop was used.`);
      style = 'lefttop';
    }
    result.longdivstyle = style;
    if (style !== 'lefttop') {
      const t = relayoutLongDiv({ rows: out, cols }, 'lefttop', style);
      result.rows = t.rows;
      result.cols = t.cols;
    }
  } else {
    result.mode = guessMode(out);
  }
  return result;
}

/** Pick the layout radio button that best fits an imported mstack. */
function guessMode(rows) {
  const texts = rows.flatMap(r => (r.carries ? [] : r.cells.filter(Boolean)));
  if (texts.some(t => t === '×' || t === '·' || t === '*')) return 'multiplication';
  const contentRows = rows.filter(r => !r.carries && r.cells.some(Boolean));
  const isLine = (r) => r.cells.filter(Boolean).every(t => /^[-_‒–—−]$/.test(t));
  if (rows.some(r => !isLine(r) && r.cells.some(t => t === '−' || t === '-'))) return 'subtraction';
  if (texts.includes('+')) return 'addition';
  // A partial line over a single decimal number: repeating decimal.
  const numbers = contentRows.filter(r => !isLine(r));
  if (numbers.length === 1 && numbers[0].cells.includes('.') && contentRows.some(isLine)) return 'repeating';
  return 'addition';
}

/** Parse pasted text and lay it out. Throws ImportError with a user-facing message. */
export function importMathML(text) {
  const { stack, warnings } = findStack(text);
  const result = importStack(stack);
  result.warnings.unshift(...warnings);
  return result;
}
