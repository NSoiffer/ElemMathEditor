import { generate, classifyRow, LONGDIV_STYLES, analyzeLongDiv, relayoutLongDiv, padToMargin, trimToContent, placeInGrid } from './generate.js';
import { EXAMPLES, TEMPLATE_PADDING } from './examples.js';
import { importMathML, ImportError } from './import.js';

// The W3C MathML polyfills (pinned commit). The elementary-math polyfill draws
// mstack / mlongdiv; everything else is left to the browser's native MathML.
const POLYFILL_BASE = 'https://cdn.jsdelivr.net/gh/w3c/mathml-polyfills@ba27e7cafa615d152ea90e5abb1e83ed79f7cb0f';

let transform = null; // (element) => void, once the polyfill has loaded

const state = {
  mode: 'addition',
  longdivstyle: 'lefttop',
  rows: [],
  cols: 10,
  focus: { r: 0, c: 0 },
};

const MAX_ROWS = 40;
const MAX_COLS = 40;

const $ = (id) => document.getElementById(id);

// ------------------------------------------------------- preferences
//
// Carry position (mscarries location) and crossout style, kept in a cookie so
// they survive reloads.

const PREFS_COOKIE = 'elemMathPrefs';
const prefs = { carryLocation: 'n', crossout: 'updiagonalstrike' };

function loadPrefs() {
  const m = document.cookie.match(new RegExp('(?:^|; )' + PREFS_COOKIE + '=([^;]*)'));
  if (!m) return;
  try {
    const saved = JSON.parse(decodeURIComponent(m[1]));
    for (const key of Object.keys(prefs)) if (typeof saved[key] === 'string') prefs[key] = saved[key];
  } catch { /* ignore a malformed cookie */ }
}

function savePrefs() {
  const value = encodeURIComponent(JSON.stringify(prefs));
  document.cookie = `${PREFS_COOKIE}=${value}; max-age=${60 * 60 * 24 * 365}; path=/; SameSite=Lax`;
}

/** Show the carry position and crossout style in the grid. */
function applyPrefsToGrid() {
  gridEl.dataset.carryLocation = prefs.carryLocation;
  gridEl.dataset.crossout = prefs.crossout;
}

function wirePrefs() {
  for (const [id, key] of [['carryLocation', 'carryLocation'], ['crossoutStyle', 'crossout']]) {
    const select = $(id);
    if (![...select.options].some(o => o.value === prefs[key])) prefs[key] = select.value; // stale cookie value
    select.value = prefs[key];
    select.addEventListener('change', () => {
      prefs[key] = select.value;
      savePrefs();
      applyPrefsToGrid();
      update();
    });
  }
  applyPrefsToGrid();
}
const gridEl = $('grid');

// ---------------------------------------------------------------- model

function emptyRow(cols = state.cols) {
  return { carries: false, cells: Array(cols).fill(''), strikes: Array(cols).fill(false) };
}

function resize(nRows, nCols) {
  nRows = clamp(nRows, 1, MAX_ROWS);
  nCols = clamp(nCols, 1, MAX_COLS);
  for (const row of state.rows) {
    row.cells.length = nCols;
    row.strikes.length = nCols;
    for (let c = 0; c < nCols; c++) {
      row.cells[c] ??= '';
      row.strikes[c] ??= false;
    }
  }
  state.cols = nCols;
  while (state.rows.length < nRows) state.rows.push(emptyRow());
  state.rows.length = nRows;
  state.focus.r = Math.min(state.focus.r, nRows - 1);
  state.focus.c = Math.min(state.focus.c, nCols - 1);
}

function syncSizeInputs() {
  $('nRows').value = state.rows.length;
  $('nCols').value = state.cols;
}

function clamp(n, lo, hi) {
  n = Number.isFinite(n) ? n : lo;
  return Math.max(lo, Math.min(hi, n));
}

/**
 * The template for `mode`, trimmed to what's filled in plus one empty row/column
 * all round (so it's as compact as possible). loadTemplate places it in the grid.
 */
function templateFor(mode, style = state.longdivstyle) {
  const ex = EXAMPLES[mode];
  const cols = Math.max(10, ...ex.rows.map(([t]) => [...t].length));
  const rows = Array.from({ length: ex.rows.length + 2 * TEMPLATE_PADDING }, () => emptyRow(cols));
  ex.rows.forEach(([text, opts = {}], i) => {
    const row = rows[TEMPLATE_PADDING + i];
    row.carries = !!opts.carries;
    [...text].forEach((ch, c) => { if (ch !== ' ') row.cells[c] = ch; });
    for (const c of opts.strike || []) row.strikes[c] = true;
  });
  let t = { rows, cols, shift: { top: 0, left: 0 } };
  // The long-division example is written for "lefttop"; rearrange it for the style.
  if (mode === 'longdiv' && style !== 'lefttop') t = relayoutLongDiv(t, 'lefttop', style);
  // Keep all the template's rows (blank ones are where the user types), trim the columns.
  const from = TEMPLATE_PADDING + t.shift.top;
  return trimToContent(t, 1, { from, to: from + ex.rows.length - 1 });
}

/**
 * Load a template into the grid, keeping the grid's current size if the
 * template fits (it's centred), and scroll it into view.
 */
function loadTemplate(mode) {
  const block = templateFor(mode);
  const t = placeInGrid(block, state.rows.length, state.cols);
  state.rows = t.rows;
  state.cols = t.cols;
  syncSizeInputs();
  buildGrid();
  update();
  revealContent();
}

/** Scroll so all the filled-in cells are visible (top-left first if they can't all fit). */
function revealContent() {
  let r0 = Infinity, r1 = -1, c0 = Infinity, c1 = -1;
  state.rows.forEach((row, r) => row.cells.forEach((cell, c) => {
    if (cell) { r0 = Math.min(r0, r); r1 = Math.max(r1, r); c0 = Math.min(c0, c); c1 = Math.max(c1, c); }
  }));
  if (r1 < 0) return;
  const opts = { block: 'nearest', inline: 'nearest' };
  cellInput(Math.min(r1 + 1, state.rows.length - 1), Math.min(c1 + 1, state.cols - 1))?.scrollIntoView(opts);
  cellInput(Math.max(r0 - 1, 0), Math.max(c0 - 1, 0))?.scrollIntoView(opts);
  state.focus = { r: r0, c: c0 };
  refreshGrid(); // move the grid's Tab stop to the template
}

/** True when the grid holds nothing the user would lose: it's empty or still the unedited template (wherever it sits). */
function isPristine() {
  const mine = trimToContent({ rows: state.rows, cols: state.cols }, 0);
  if (mine.rows.length === 0) return true;
  const tmpl = trimToContent(templateFor(state.mode), 0);
  if (mine.rows.length !== tmpl.rows.length || mine.cols !== tmpl.cols) return false;
  return mine.rows.every((a, r) => {
    const b = tmpl.rows[r];
    return a.carries === b.carries &&
      a.cells.every((x, c) => x === b.cells[c]) &&
      a.strikes.every((x, c) => !!x === !!b.strikes[c]);
  });
}

const MODE_NAMES = {
  addition: 'addition',
  subtraction: 'subtraction',
  multiplication: 'multiplication',
  repeating: 'repeating decimal',
  longdiv: 'long division',
};

/** Ask whether to replace the user's work with a template. Resolves true to replace. */
function confirmReplace(mode, message) {
  const dialog = $('replaceDialog');
  $('replaceMessage').textContent = message ||
    `The grid has changes. Replace it with the ${MODE_NAMES[mode]} template?`;
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'replace'), { once: true });
    dialog.returnValue = '';
    dialog.showModal();
  });
}

/** Load `mode`'s template, asking first if that would throw away the user's changes. */
async function offerTemplate(mode) {
  if (isPristine()) {
    loadTemplate(mode);
  } else if (await confirmReplace(mode)) {
    checkpoint();
    loadTemplate(mode);
  }
}

// ---------------------------------------------------------- MathML import

const looksLikeStackMathML = (text) =>
  /^\s*<(?:[\w-]+:)?(?:math|mstack|mlongdiv)[\s>]/.test(text) && /<(?:[\w-]+:)?(?:mstack|mlongdiv)[\s>]/.test(text);

/**
 * Replace the grid with pasted MathML (asking first if the grid has changes).
 * Returns true if it was imported (or the user chose to keep their work); on a
 * problem with the MathML, puts the message in the import dialog and returns false.
 */
async function importIntoGrid(text) {
  let result;
  try {
    result = importMathML(text);
  } catch (err) {
    if (!(err instanceof ImportError)) console.error(err);
    $('importError').textContent = err instanceof ImportError ? err.message : `The MathML couldn't be read: ${err.message}`;
    return false;
  }
  if (!isPristine() && !await confirmReplace(result.mode, 'The grid has changes. Replace it with the pasted MathML?')) return true;

  checkpoint();
  applyModeUI(result.mode);
  if (result.longdivstyle) state.longdivstyle = result.longdivstyle;
  updateLongDivButton();
  // The carry position and crossout style come along with the MathML.
  let prefsChanged = false;
  for (const [key, id, label] of [['carryLocation', 'carryLocation', 'Carry position'], ['crossout', 'crossoutStyle', 'Crossout style']]) {
    const v = result[key];
    if (!v) continue;
    if (![...$(id).options].some(o => o.value === v)) {
      result.warnings.push(`${label} "${v}" isn't one of the choices; the current setting was kept.`);
    } else if (prefs[key] !== v) {
      prefs[key] = v;
      $(id).value = v;
      prefsChanged = true;
    }
  }
  if (prefsChanged) {
    savePrefs();
    applyPrefsToGrid();
  }

  const t = placeInGrid(trimToContent(result, 1), state.rows.length, state.cols);
  state.rows = t.rows;
  state.cols = t.cols;
  syncSizeInputs();
  buildGrid();
  update();
  revealContent();
  showImportNotes(result.warnings);
  return true;
}

/** After an import, list anything that couldn't be kept exactly. */
function showImportNotes(warnings) {
  const el = $('importNotes');
  el.replaceChildren();
  if (!warnings.length) {
    el.hidden = true;
    return;
  }
  const title = document.createElement('p');
  title.textContent = 'Imported, with these changes:';
  const list = document.createElement('ul');
  for (const w of warnings) {
    const li = document.createElement('li');
    li.textContent = w;
    list.appendChild(li);
  }
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Dismiss';
  close.addEventListener('click', () => { el.hidden = true; });
  el.append(title, list, close);
  el.hidden = false;
}

function openImportDialog(text = '') {
  $('importText').value = text;
  if (!text) $('importError').textContent = '';
  $('importDialog').showModal();
  $('importText').focus();
}

function wireImport() {
  $('importButton').addEventListener('click', () => openImportDialog());
  $('importForm').addEventListener('submit', async (e) => {
    if (e.submitter?.value !== 'import') return; // Cancel just closes
    e.preventDefault();
    const text = $('importText').value;
    if (!text.trim()) {
      $('importError').textContent = 'Paste some MathML first.';
      return;
    }
    $('importDialog').close();
    if (!await importIntoGrid(text)) openImportDialog(text);
  });
}

// ------------------------------------------------------------ undo/redo

const history = { undo: [], redo: [] };
const HISTORY_LIMIT = 200;

function snapshot() {
  return structuredClone({
    rows: state.rows,
    cols: state.cols,
    mode: state.mode,
    longdivstyle: state.longdivstyle,
    focus: state.focus,
  });
}

/** Record the current state so the change about to be made can be undone. */
function checkpoint() {
  history.undo.push(snapshot());
  if (history.undo.length > HISTORY_LIMIT) history.undo.shift();
  history.redo.length = 0;
  updateUndoButtons();
}

function restore(s) {
  state.rows = s.rows;
  state.cols = s.cols;
  state.longdivstyle = s.longdivstyle;
  applyModeUI(s.mode);
  syncSizeInputs();
  buildGrid();
  updateLongDivButton();
  update();
  focusCell(s.focus.r, s.focus.c);
}

function undo() {
  if (!history.undo.length) return;
  history.redo.push(snapshot());
  restore(history.undo.pop());
  updateUndoButtons();
}

function redo() {
  if (!history.redo.length) return;
  history.undo.push(snapshot());
  restore(history.redo.pop());
  updateUndoButtons();
}

function updateUndoButtons() {
  $('undo').disabled = history.undo.length === 0;
  $('redo').disabled = history.redo.length === 0;
}

// ------------------------------------------------------------------ grid

function buildGrid() {
  gridEl.replaceChildren();
  sel = null;

  const head = document.createElement('thead');
  const hr = document.createElement('tr');
  // Layout-only table (role="presentation"): each cell input carries its own row/column label.
  const corner = document.createElement('td');
  corner.className = 'rowhead';
  hr.appendChild(corner); // corner above row-type buttons
  for (let c = 0; c < state.cols; c++) {
    const th = document.createElement('td');
    th.className = 'colhead';
    th.dataset.c = c;
    hr.appendChild(th);
  }
  head.appendChild(hr);
  gridEl.appendChild(head);

  const body = document.createElement('tbody');
  state.rows.forEach((row, r) => {
    const tr = document.createElement('tr');
    tr.dataset.r = r;

    const th = document.createElement('td');
    th.className = 'rowhead';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'carry-toggle';
    btn.textContent = 'C';
    btn.title = `Make row ${r + 1} a carries row (mscarries)`;
    btn.setAttribute('aria-label', `Carries row ${r + 1}`);
    btn.setAttribute('aria-pressed', String(row.carries));
    btn.addEventListener('click', () => {
      checkpoint();
      row.carries = !row.carries;
      refreshGrid();
      update();
      focusCell(r, state.focus.r === r ? state.focus.c : 0);
    });
    th.appendChild(btn);
    tr.appendChild(th);

    for (let c = 0; c < state.cols; c++) {
      const td = document.createElement('td');
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'cell';
      input.dataset.r = r;
      input.dataset.c = c;
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.tabIndex = -1; // roving tabindex: only the current cell is a Tab stop (set in refreshGrid)
      input.addEventListener('keydown', onKeyDown);
      input.addEventListener('input', onInput);
      input.addEventListener('paste', onPaste);
      input.addEventListener('mousedown', onCellMouseDown);
      input.addEventListener('mouseenter', onCellMouseEnter);
      input.addEventListener('focus', () => {
        state.focus = { r, c };
        gridEl.querySelectorAll('input.cell[tabindex="0"]').forEach(el => { el.tabIndex = -1; });
        input.tabIndex = 0;
        input.select();
        markFocusRow();
      });
      td.appendChild(input);
      tr.appendChild(td);
    }
    body.appendChild(tr);
  });
  gridEl.appendChild(body);
  refreshGrid();
}

/** Sync cell values / classes with the model (and long-division decorations) without rebuilding. */
function refreshGrid() {
  state.rows.forEach((row, r) => {
    const tr = gridEl.querySelector(`tbody tr[data-r="${r}"]`);
    if (!tr) return;
    const kind = classifyRow(row);
    tr.className = `row-${kind}`;
    const btn = tr.querySelector('.carry-toggle');
    btn.setAttribute('aria-pressed', String(row.carries));
    // No carries in long division, and a line can't be a carries row.
    // (visibility, not display, for lines so the grid doesn't shift as a row becomes a line)
    btn.hidden = state.mode === 'longdiv';
    btn.style.visibility = kind === 'line' ? 'hidden' : '';
    tr.querySelectorAll('input.cell').forEach((input, c) => {
      const key = `${r},${c}`;
      const d = !row.cells[c] && decorations.text.get(key);
      const value = d ? d.ch : row.cells[c];
      if (input.value !== value) input.value = value;
      input.readOnly = !!d;
      input.classList.toggle('deco', !!d);
      const struck = !!row.strikes[c] && !row.carries;
      input.classList.toggle('struck', struck);
      input.tabIndex = r === state.focus.r && c === state.focus.c ? 0 : -1;
      input.setAttribute('aria-label',
        `Row ${r + 1}${ROW_KIND_LABEL[kind] || ''}, column ${c + 1}` +
        (d ? `, ${DECO_LABEL[d.kind] || `“${d.ch}” symbol`}` : '') +
        (struck ? ', crossed out' : ''));

      const sides = decorations.borders.get(key);
      const td = input.parentElement;
      for (const side of ['top', 'bottom', 'left', 'right']) td.classList.toggle(`ld-${side}`, !!sides && sides.has(side));
      // ")" and "(" are drawn by CSS on the cell, not as text
      td.classList.toggle('ld-rparen', !!d && (d.kind === 'rparen' || d.kind === 'rparenTop'));
      td.classList.toggle('ld-rparen-top', !!d && d.kind === 'rparenTop');
      td.classList.toggle('ld-lparen', !!d && d.kind === 'lparen');
    });
  });
  // Always keep one Tab stop in the grid.
  if (!gridEl.querySelector('input.cell[tabindex="0"]')) {
    const first = gridEl.querySelector('input.cell');
    if (first) first.tabIndex = 0;
  }
  markFocusRow();
}

const ROW_KIND_LABEL = { carries: ' (carries)', line: ' (line)' };
const DECO_LABEL = { rparen: 'division bracket', rparenTop: 'division bracket', lparen: 'opening bracket' };

function markFocusRow() {
  gridEl.querySelectorAll('tbody tr').forEach(tr =>
    tr.classList.toggle('focus-row', Number(tr.dataset.r) === state.focus.r));
}

function showDecimalColumn(decimal) {
  $('gridDecimal').textContent = decimal.explicit
    ? `Decimal point is in column ${decimal.column + 1}.`
    : `No decimal point typed; numbers line up on their right edge, after column ${decimal.column}.`;
  gridEl.querySelectorAll('.colhead').forEach(th => {
    const c = Number(th.dataset.c);
    th.classList.toggle('point-here', decimal.explicit && c === decimal.column);
    th.classList.toggle('point-after', !decimal.explicit && c === decimal.column - 1);
    th.title = '';
    if (decimal.explicit && c === decimal.column) th.title = 'Decimal point column';
    if (!decimal.explicit && c === decimal.column - 1) th.title = 'Implied decimal point is right of this column';
  });
  gridEl.querySelectorAll('tbody td:not(.rowhead)').forEach(td => {
    const c = Number(td.querySelector('input').dataset.c);
    td.classList.toggle('point-col', decimal.explicit && c === decimal.column);
    td.classList.toggle('point-edge', !decimal.explicit && c === decimal.column - 1);
  });
}

function cellInput(r, c) {
  return gridEl.querySelector(`input.cell[data-r="${r}"][data-c="${c}"]`);
}

function focusCell(r, c) {
  r = clamp(r, 0, state.rows.length - 1);
  c = clamp(c, 0, state.cols - 1);
  const input = cellInput(r, c);
  if (input) input.focus();
}

/**
 * After the grid grows, scroll so the new rows/columns are in view.
 * `at` says where they were added: rows at the 'top' or 'bottom', columns on the 'left' or 'right'.
 */
function revealGrowth(prevRows, prevCols, { rowsAt = 'bottom', colsAt = 'right' } = {}) {
  const r = state.rows.length > prevRows ? (rowsAt === 'top' ? 0 : state.rows.length - 1) : state.focus.r;
  const c = state.cols > prevCols ? (colsAt === 'left' ? 0 : state.cols - 1) : state.focus.c;
  if (state.rows.length === prevRows && state.cols === prevCols) return;
  cellInput(clamp(r, 0, state.rows.length - 1), clamp(c, 0, state.cols - 1))
    ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function normalizeChar(ch) {
  if (ch === '*') return '×';
  return ch;
}

function setCell(r, c, value) {
  if (state.rows[r].cells[c] === value) return;
  checkpoint();
  state.rows[r].cells[c] = value;
  refreshGrid();
  update();
}

// ------------------------------------------------------------ selection
//
// A rectangular block of cells (usually part or all of one row). Shift+arrows,
// Shift+Home/End, Shift+Space (whole row), Ctrl+A (whole grid) or dragging with
// the mouse select; Ctrl+C / Ctrl+X copy or cut it as plain text (one character
// per cell, spaces for empty cells), and pasting puts text at its top-left.

let sel = null; // { ar, ac, fr, fc }: anchor and far corner
let dragAnchor = null;

function selRect() {
  if (!sel) return null;
  return {
    r0: Math.min(sel.ar, sel.fr), r1: Math.max(sel.ar, sel.fr),
    c0: Math.min(sel.ac, sel.fc), c1: Math.max(sel.ac, sel.fc),
  };
}

function setSelection(ar, ac, fr, fc) {
  sel = ar === fr && ac === fc ? null : { ar, ac, fr, fc };
  renderSelection();
}

function clearSelection() {
  if (!sel) return;
  sel = null;
  renderSelection();
}

/** Move the focus to (r, c), extending the selection from its anchor (or the current cell). */
function extendSelectionTo(r, c) {
  const [ar, ac] = sel ? [sel.ar, sel.ac] : [state.focus.r, state.focus.c];
  r = clamp(r, 0, state.rows.length - 1);
  c = clamp(c, 0, state.cols - 1);
  focusCell(r, c);
  setSelection(ar, ac, r, c);
}

function renderSelection() {
  const s = selRect();
  gridEl.querySelectorAll('tbody td:not(.rowhead)').forEach(td => {
    const input = td.firstElementChild;
    const r = Number(input.dataset.r), c = Number(input.dataset.c);
    td.classList.toggle('selected', !!s && r >= s.r0 && r <= s.r1 && c >= s.c0 && c <= s.c1);
  });
  $('gridStatus').textContent = !s ? ''
    : s.r0 === s.r1 ? `Selected row ${s.r0 + 1}, columns ${s.c0 + 1} to ${s.c1 + 1}`
    : `Selected rows ${s.r0 + 1} to ${s.r1 + 1}, columns ${s.c0 + 1} to ${s.c1 + 1}`;
}

/** The selection, or just the current cell. */
function activeRect() {
  return selRect() || { r0: state.focus.r, r1: state.focus.r, c0: state.focus.c, c1: state.focus.c };
}

function rectText(s) {
  const lines = [];
  for (let r = s.r0; r <= s.r1; r++) {
    let line = '';
    for (let c = s.c0; c <= s.c1; c++) line += state.rows[r].cells[c] || ' ';
    lines.push(line.replace(/\s+$/, ''));
  }
  return lines.join('\n');
}

function clearRect(s) {
  checkpoint();
  for (let r = s.r0; r <= s.r1; r++) {
    for (let c = s.c0; c <= s.c1; c++) {
      state.rows[r].cells[c] = '';
      state.rows[r].strikes[c] = false;
    }
  }
  refreshGrid();
  update();
}

function onCopy(e) {
  if (!gridEl.contains(document.activeElement)) return;
  e.preventDefault();
  e.clipboardData.setData('text/plain', rectText(activeRect()));
}

function onCut(e) {
  if (!gridEl.contains(document.activeElement)) return;
  e.preventDefault();
  const s = activeRect();
  e.clipboardData.setData('text/plain', rectText(s));
  clearRect(s);
  clearSelection();
}

function onCellMouseDown(e) {
  if (e.button !== 0) return;
  e.preventDefault(); // focus and selection are managed here
  const r = Number(e.target.dataset.r), c = Number(e.target.dataset.c);
  if (e.shiftKey) {
    extendSelectionTo(r, c);
  } else {
    clearSelection();
    focusCell(r, c);
  }
  dragAnchor = sel ? [sel.ar, sel.ac] : [r, c];
}

function onCellMouseEnter(e) {
  if (!dragAnchor || !(e.buttons & 1)) return;
  const r = Number(e.target.dataset.r), c = Number(e.target.dataset.c);
  focusCell(r, c);
  setSelection(dragAnchor[0], dragAnchor[1], r, c);
}

// ------------------------------------------------------------- keyboard

function onKeyDown(e) {
  const r = Number(e.target.dataset.r);
  const c = Number(e.target.dataset.c);
  const row = state.rows[r];
  const ctrl = e.ctrlKey || e.metaKey;

  if (ctrl && e.key === '/') {
    e.preventDefault();
    toggleStrike();
    return;
  }
  if (ctrl && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    setSelection(0, 0, state.rows.length - 1, state.cols - 1);
    return;
  }
  if (ctrl || e.altKey) return; // copy/cut/paste events and undo/redo are handled elsewhere

  if (e.shiftKey) {
    const target = {
      ArrowLeft: [r, c - 1], ArrowRight: [r, c + 1], ArrowUp: [r - 1, c], ArrowDown: [r + 1, c],
      Home: [r, 0], End: [r, state.cols - 1],
    }[e.key];
    if (target) {
      e.preventDefault();
      extendSelectionTo(...target);
      return;
    }
    if (e.key === ' ') { // whole row
      e.preventDefault();
      setSelection(r, 0, r, state.cols - 1);
      return;
    }
  }

  switch (e.key) {
    case 'ArrowLeft': e.preventDefault(); clearSelection(); focusCell(r, c - 1); return;
    case 'ArrowRight': e.preventDefault(); clearSelection(); focusCell(r, c + 1); return;
    case 'ArrowUp': e.preventDefault(); clearSelection(); focusCell(r - 1, c); return;
    case 'ArrowDown': e.preventDefault(); clearSelection(); focusCell(r + 1, c); return;
    case 'Home': e.preventDefault(); clearSelection(); focusCell(r, 0); return;
    case 'End': e.preventDefault(); clearSelection(); focusCell(r, state.cols - 1); return;
    case 'Enter': e.preventDefault(); clearSelection(); focusCell(r + 1, c); return;
    case 'Escape': clearSelection(); return;
    case 'Backspace':
      e.preventDefault();
      if (sel) {
        clearRect(selRect());
        clearSelection();
      } else if (row.cells[c]) {
        setCell(r, c, row.carries ? row.cells[c].slice(0, -1) : '');
      } else if (c > 0) {
        setCell(r, c - 1, '');
        focusCell(r, c - 1);
      }
      return;
    case 'Delete':
      e.preventDefault();
      if (sel) {
        clearRect(selRect());
        clearSelection();
        return;
      }
      if (row.strikes[c]) {
        checkpoint();
        row.strikes[c] = false;
        refreshGrid();
        update();
      }
      setCell(r, c, '');
      return;
    case ' ':
      e.preventDefault();
      clearSelection();
      if (!row.carries) setCell(r, c, '');
      focusCell(r, c + 1);
      return;
  }

  if (e.key.length === 1) {
    e.preventDefault();
    clearSelection();
    const ch = normalizeChar(e.key);
    if (insertAtLongDivSeparator(r, c, ch, e.target.readOnly)) return;
    if (e.target.readOnly) return; // other long-division decorations
    if (row.carries) {
      // Carries can be two characters (e.g. a borrowed "12"); don't auto-advance.
      const cur = e.target.selectionStart === 0 && e.target.selectionEnd === e.target.value.length ? '' : row.cells[c];
      setCell(r, c, (cur + ch).slice(-2));
      e.target.setSelectionRange(e.target.value.length, e.target.value.length);
    } else {
      setCell(r, c, ch);
      focusCell(r, c + 1);
    }
  }
}

/**
 * Long division: the dividend's row holds the dividend, the divisor (and, in the
 * one-line styles, the quotient) separated by single empty cells, some showing
 * ")", ":", "=" etc. Typing on such a separator adds a digit to the number
 * beside it instead of joining the numbers together:
 *   - left of the dividend, the divisor grows: everything to the left moves left;
 *   - right of the dividend, the number before the separator grows: everything
 *     to the right moves right.
 * The dividend's left edge never moves, so the working below stays lined up.
 * Returns true if it handled the key.
 */
function insertAtLongDivSeparator(r, c, ch, isDecoration) {
  if (state.mode !== 'longdiv') return false;
  const row = state.rows[r];
  if (row.cells[c]) return false;
  const a = analyzeLongDiv(state.rows, state.longdivstyle);
  if (!a || a.d !== r) return false;
  const between = c > 0 && row.cells[c - 1] && row.cells[c + 1];
  if (!isDecoration && !between) return false;

  checkpoint();
  if (c < a.dividend.L) {
    if (row.cells[0]) { // no room on the left: add a column
      if (!growColumns(1, 0)) return true;
      c += 1;
    }
    const rw = state.rows[r];
    rw.cells.shift();
    rw.cells.splice(c - 1, 0, ch);
    rw.strikes.shift();
    rw.strikes.splice(c - 1, 0, false);
    refreshGrid();
    update();
    focusCell(r, c); // stay on the separator so more digits keep extending the divisor
  } else {
    if (row.cells[state.cols - 1] && !growColumns(0, 1)) return true;
    const rw = state.rows[r];
    rw.cells.splice(c, 0, ch);
    rw.cells.pop();
    rw.strikes.splice(c, 0, false);
    rw.strikes.pop();
    refreshGrid();
    update();
    focusCell(r, c + 1); // the separator moved here
  }
  return true;
}

/** Add empty columns on the left/right of every row. Returns false if the grid is at its maximum width. */
function growColumns(left, right) {
  if (state.cols + left + right > MAX_COLS) return false;
  const prevCols = state.cols;
  for (const row of state.rows) {
    row.cells = [...Array(left).fill(''), ...row.cells, ...Array(right).fill('')];
    row.strikes = [...Array(left).fill(false), ...row.strikes, ...Array(right).fill(false)];
  }
  state.cols += left + right;
  state.focus.c += left;
  syncSizeInputs();
  buildGrid();
  revealGrowth(state.rows.length, prevCols, { colsAt: left ? 'left' : 'right' });
  return true;
}

// Fallback for input that doesn't come through keydown (IME, mobile keyboards).
function onInput(e) {
  const r = Number(e.target.dataset.r);
  const c = Number(e.target.dataset.c);
  const row = state.rows[r];
  const v = [...e.target.value].filter(ch => ch !== ' ').map(normalizeChar).join('');
  setCell(r, c, row.carries ? v.slice(-2) : v.slice(-1));
}

function onPaste(e) {
  const text = e.clipboardData.getData('text/plain');
  if (!text) return;
  e.preventDefault();
  // Pasting MathML into the grid imports it instead of typing it character by character.
  if (looksLikeStackMathML(text)) {
    importIntoGrid(text).then(ok => { if (!ok) openImportDialog(text); });
    return;
  }
  checkpoint();
  // Paste at the top-left of the selection, or at the current cell.
  const s = selRect();
  const r0 = s ? s.r0 : Number(e.target.dataset.r);
  const c0 = s ? s.c0 : Number(e.target.dataset.c);
  clearSelection();
  const lines = text.replace(/\r/g, '').replace(/\n$/, '').split('\n');
  const needRows = r0 + lines.length;
  const needCols = c0 + Math.max(...lines.map(l => [...l].length));
  if (needRows > state.rows.length || needCols > state.cols) {
    const prevRows = state.rows.length, prevCols = state.cols;
    resize(Math.max(needRows, state.rows.length), Math.max(needCols, state.cols));
    syncSizeInputs();
    buildGrid();
    revealGrowth(prevRows, prevCols);
  }
  lines.forEach((line, i) => {
    [...line].forEach((ch, j) => {
      const r = r0 + i, c = c0 + j;
      if (r < state.rows.length && c < state.cols) state.rows[r].cells[c] = ch === ' ' ? '' : normalizeChar(ch);
    });
  });
  refreshGrid();
  update();
  focusCell(r0, c0);
}

function toggleStrike() {
  const { r, c } = state.focus;
  const row = state.rows[r];
  if (row.carries) return; // crossouts apply to digits, not to carries
  checkpoint();
  row.strikes[c] = !row.strikes[c];
  refreshGrid();
  update();
  focusCell(r, c);
}

// ---------------------------------------- long-division grid decorations
//
// In long-division mode the divisor and quotient are typed in the grid (where
// they go depends on the style; see analyzeLongDiv). The grid adds an
// approximation of the layout around them: lines are CSS borders, ")" and "("
// are drawn by CSS, and "/", "\", ":" and "=" are shown as text. These
// decoration cells are read-only.

let decorations = { text: new Map(), borders: new Map() };

/**
 * Work out the decorations for the current style.
 * Anything that would fall outside the grid is simply not drawn (the grid never shifts).
 * @returns {{text: Map, borders: Map}}
 */
function computeDecorations() {
  const text = new Map();
  const borders = new Map();
  const style = state.longdivstyle;
  const a = state.mode === 'longdiv' ? analyzeLongDiv(state.rows, style) : null;
  if (!a) return { text, borders };

  const { d, divisor, quotient } = a;
  const { L, R } = a.dividend;
  let lastRow = d;
  state.rows.forEach((row, i) => { if (row.cells.some(Boolean)) lastRow = Math.max(lastRow, i); });

  const isEmpty = (r, c) => !state.rows[r]?.cells[c];
  // Symbols only go in empty cells, never over something the user typed.
  const sym = (r, c, ch, kind = 'sym') => {
    if (r >= 0 && c >= 0 && c < state.cols && isEmpty(r, c)) text.set(`${r},${c}`, { ch, kind });
  };
  const edge = (r, c, side) => {
    if (r < 0 || c < 0 || r >= state.rows.length || c >= state.cols) return;
    const key = `${r},${c}`;
    if (!borders.has(key)) borders.set(key, new Set());
    borders.get(key).add(side);
  };
  const hline = (r, c0, c1, side) => { for (let c = c0; c <= c1; c++) edge(r, c, side); };
  const vline = (r0, r1, c, side) => { for (let r = r0; r <= r1; r++) edge(r, c, side); };
  const qR = quotient && quotient.row < d ? quotient.R : -Infinity;
  switch (style) {
    case 'lefttop':
      // the ")" cell draws its own short piece of the line, ending where the arc starts
      sym(d, L - 1, '', 'rparenTop');
      hline(d, L, Math.max(R, qR), 'top');
      break;
    case 'stackedleftlinetop':
      vline(d, d, L, 'left');
      hline(d, L, Math.max(R, qR), 'top');
      break;
    case 'righttop': {
      const vL = divisor ? divisor.L : R + 2;
      const vR = divisor ? divisor.R : vL;
      vline(d, d, vL, 'left');
      hline(d, vL, vR, 'bottom');
      hline(d, L, Math.max(vR, qR), 'top');
      break;
    }
    case 'stackedrightright':
    case 'mediumstackedrightright':
    case 'shortstackedrightright': {
      const c0 = divisor ? divisor.L : R + 2;
      const c1 = Math.max(divisor ? divisor.R : c0, quotient ? quotient.R : c0);
      hline(d, c0, c1, 'bottom');
      const bottom = style === 'stackedrightright' ? Math.max(lastRow, d + 1)
        : style === 'mediumstackedrightright' ? d + 1 : d;
      vline(d, bottom, c0, 'left');
      break;
    }
    case 'stackedleftleft': {
      const c0 = Math.min(divisor ? divisor.L : L - 2, quotient ? quotient.L : L - 2);
      hline(d, c0, L - 1, 'bottom');
      vline(d, d + 1, L, 'left');
      break;
    }
    case 'left/\\right':
      sym(d, L - 1, '/');
      sym(d, R + 1, '\\');
      break;
    case 'left)(right':
      sym(d, L - 1, '', 'rparen');
      sym(d, R + 1, '', 'lparen');
      break;
    case ':right=right':
      sym(d, R + 1, ':');
      if (divisor) sym(d, divisor.R + 1, '=');
      break;
  }

  return { text, borders };
}

// -------------------------------------------------------------- render

let pending = false;
function update() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    render();
  });
}

let lastMathML = '';

function render() {
  const { mathml, decimal, warnings } = generate(
    { rows: state.rows, cols: state.cols },
    { mode: state.mode, longdivstyle: state.longdivstyle, carryLocation: prefs.carryLocation, crossout: prefs.crossout });
  decorations = computeDecorations();
  refreshGrid();

  lastMathML = mathml;
  $('source').textContent = mathml;
  showDecimalColumn(decimal);

  const warnEl = $('warnings');
  warnEl.replaceChildren(...warnings.map(w => {
    const li = document.createElement('li');
    li.textContent = w;
    return li;
  }));

  const target = $('render');
  target.innerHTML = mathml;
  if (transform) {
    try {
      transform(target);
    } catch (err) {
      console.error(err);
      warnEl.insertAdjacentHTML('beforeend', '<li>The polyfill could not draw this layout (see the console).</li>');
    }
  }
}

// ------------------------------------------------- long division styles

// The button shows a compact sample. The list adds a little working below the
// dividend, which is what tells the three "stacked right" layouts apart.
const LD_SAMPLE = (style) =>
  `<math><mlongdiv longdivstyle="${style}"><mn>3</mn><mn>145</mn><mn>435</mn></mlongdiv></math>`;
const LD_LIST_SAMPLE = (style) =>
  `<math><mlongdiv longdivstyle="${style}"><mn>3</mn><mn>4</mn><mn>12</mn><mn>12</mn><msline/><mn>0</mn></mlongdiv></math>`;

// Spoken/tooltip descriptions: the picker shows pictures, not the attribute names.
const LD_DESCRIPTIONS = {
  'lefttop': 'Divisor on the left with a bracket, quotient on top',
  'stackedrightright': 'Divisor on the right, quotient below it, vertical line down the whole problem',
  'mediumstackedrightright': 'Divisor on the right, quotient below it, vertical line beside divisor and quotient',
  'shortstackedrightright': 'Divisor on the right, quotient below it, vertical line beside the divisor only',
  'righttop': 'Quotient on top, divisor on the right in a corner',
  'left/\\right': 'All on one line: divisor, slash, dividend, backslash, quotient',
  'left)(right': 'All on one line: divisor, closing parenthesis, dividend, opening parenthesis, quotient',
  ':right=right': 'All on one line: dividend, colon, divisor, equals, quotient',
  'stackedleftleft': 'Divisor on the left, quotient below it',
  'stackedleftlinetop': 'Quotient on top, divisor on the left behind a vertical line',
};

function buildLongDivList() {
  const list = $('ldStyleList');
  list.replaceChildren();
  LONGDIV_STYLES.forEach((style, i) => {
    const li = document.createElement('li');
    li.role = 'option';
    li.id = `ld-opt-${i}`;
    li.dataset.style = style;
    li.title = LD_DESCRIPTIONS[style];
    li.setAttribute('aria-label', LD_DESCRIPTIONS[style]);
    li.innerHTML = `<span class="ld-preview" aria-hidden="true">${LD_LIST_SAMPLE(style)}</span>`;
    li.addEventListener('click', () => chooseLongDivStyle(style));
    list.appendChild(li);
  });
  if (transform) transform(list);
  updateLongDivButton();
}

function updateLongDivButton() {
  const cur = $('ldStyleCurrent');
  cur.innerHTML = LD_SAMPLE(state.longdivstyle);
  if (transform) transform(cur);
  $('ldStyleButton').title = `Long division layout: ${LD_DESCRIPTIONS[state.longdivstyle]}`;
  $('ldStyleButton').setAttribute('aria-label', `Long division layout: ${LD_DESCRIPTIONS[state.longdivstyle]}`);
  $('ldStyleList').querySelectorAll('li').forEach(li =>
    li.setAttribute('aria-selected', String(li.dataset.style === state.longdivstyle)));
}

function chooseLongDivStyle(style) {
  closeLongDivList();
  const from = state.longdivstyle;
  if (style !== from || state.mode !== 'longdiv') checkpoint();
  if (state.mode === 'longdiv' && style !== from && isPristine()) {
    // Untouched example: just show the new style's own (compact) version of it.
    state.longdivstyle = style;
    loadTemplate('longdiv');
  } else if (state.mode === 'longdiv' && style !== from) {
    // Move the divisor and quotient to where the new style puts them.
    const prevRows = state.rows.length, prevCols = state.cols;
    const moved = relayoutLongDiv({ rows: state.rows, cols: state.cols }, from, style);
    // keep a free row/column around everything, as the templates do
    const padded = padToMargin(moved, 1);
    const t = { ...padded, shift: { top: moved.shift.top + padded.added.top, left: moved.shift.left + padded.added.left } };
    state.rows = t.rows;
    state.cols = t.cols;
    state.focus = { r: state.focus.r + t.shift.top, c: state.focus.c + t.shift.left };
    syncSizeInputs();
    buildGrid();
    revealGrowth(prevRows, prevCols, { rowsAt: t.shift.top ? 'top' : 'bottom', colsAt: t.shift.left ? 'left' : 'right' });
  }
  state.longdivstyle = style;
  updateLongDivButton();
  if (state.mode !== 'longdiv') selectMode('longdiv', { checkpointDone: true });
  update();
  $('ldStyleButton').focus();
}

function openLongDivList() {
  const list = $('ldStyleList');
  list.hidden = false;
  $('ldStyleButton').setAttribute('aria-expanded', 'true');
  // Keep the whole popup on screen: slide it left if it would run off the right edge.
  list.style.left = '0px';
  const rect = list.getBoundingClientRect();
  const margin = 8;
  const overflowRight = rect.right - (document.documentElement.clientWidth - margin);
  if (overflowRight > 0) list.style.left = `${-Math.min(overflowRight, rect.left - margin)}px`;
  const i = Math.max(0, LONGDIV_STYLES.indexOf(state.longdivstyle));
  setActiveOption(i);
  list.focus();
}

function closeLongDivList() {
  $('ldStyleList').hidden = true;
  $('ldStyleButton').setAttribute('aria-expanded', 'false');
}

let activeOption = 0;
function setActiveOption(i) {
  const list = $('ldStyleList');
  const opts = list.querySelectorAll('li');
  activeOption = (i + opts.length) % opts.length;
  opts.forEach((li, j) => li.classList.toggle('active', j === activeOption));
  list.setAttribute('aria-activedescendant', opts[activeOption].id);
  opts[activeOption].scrollIntoView({ block: 'nearest' });
}

function wireLongDivDropdown() {
  const btn = $('ldStyleButton');
  const list = $('ldStyleList');
  btn.addEventListener('click', () => (list.hidden ? openLongDivList() : closeLongDivList()));
  list.addEventListener('keydown', (e) => {
    // the popup is a grid; arrow up/down move by a whole row of it
    const cols = getComputedStyle(list).gridTemplateColumns.split(' ').length;
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); setActiveOption(activeOption + cols); break;
      case 'ArrowUp': e.preventDefault(); setActiveOption(activeOption - cols); break;
      case 'ArrowRight': e.preventDefault(); setActiveOption(activeOption + 1); break;
      case 'ArrowLeft': e.preventDefault(); setActiveOption(activeOption - 1); break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        chooseLongDivStyle(LONGDIV_STYLES[activeOption]);
        break;
      case 'Escape':
      case 'Tab':
        closeLongDivList();
        btn.focus();
        break;
    }
  });
  document.addEventListener('mousedown', (e) => {
    if (!list.hidden && !$('longdivStyleWrap').contains(e.target)) closeLongDivList();
  });
}

// ---------------------------------------------------------------- modes

/** Update the mode radio buttons and mode-dependent UI (no template handling). */
function applyModeUI(mode) {
  state.mode = mode;
  document.querySelector(`input[name="mode"][value="${mode}"]`).checked = true;
  document.body.dataset.mode = mode;
}

async function selectMode(mode, { checkpointDone = false } = {}) {
  if (mode === state.mode) return;
  const pristine = isPristine(); // judged against the mode being left
  if (!checkpointDone) checkpoint(); // the mode switch and any template load undo together
  applyModeUI(mode);
  refreshGrid();
  update();
  if (pristine || await confirmReplace(mode)) loadTemplate(mode);
}

// ----------------------------------------------------------------- copy

async function copyMathML() {
  const status = $('copyStatus');
  try {
    await navigator.clipboard.writeText(lastMathML);
    status.textContent = 'Copied';
  } catch {
    // Clipboard API can be blocked (e.g. file:// pages); fall back to a selection copy.
    const ta = document.createElement('textarea');
    ta.value = lastMathML;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    status.textContent = ok ? 'Copied' : 'Copy failed — select the MathML below instead';
  }
  clearTimeout(copyMathML.t);
  copyMathML.t = setTimeout(() => { status.textContent = ''; }, 2000);
}

// ----------------------------------------------------------------- init

async function loadPolyfill() {
  const note = $('polyfillNote');
  try {
    const [{ _MathTransforms }] = await Promise.all([
      import(`${POLYFILL_BASE}/common/math-transforms.js`),
      import(`${POLYFILL_BASE}/elem-math/elemMath.js`),
    ]);
    transform = (el) => _MathTransforms.transform(el);
    note.textContent = 'mstack / mlongdiv drawn by the W3C MathML elementary-math polyfill; other MathML uses native browser rendering.';
  } catch (err) {
    console.error(err);
    note.textContent = 'Could not load the MathML polyfill — showing native browser rendering only (browsers do not natively support mstack/mlongdiv).';
    note.classList.add('error');
  }
}

function init() {
  document.querySelectorAll('input[name="mode"]').forEach(radio =>
    radio.addEventListener('change', () => selectMode(radio.value)));

  $('nRows').addEventListener('change', () => {
    checkpoint();
    const prevRows = state.rows.length;
    resize(Number($('nRows').value), state.cols);
    syncSizeInputs();
    buildGrid();
    update();
    revealGrowth(prevRows, state.cols);
  });
  $('nCols').addEventListener('change', () => {
    checkpoint();
    const prevCols = state.cols;
    resize(state.rows.length, Number($('nCols').value));
    syncSizeInputs();
    buildGrid();
    update();
    revealGrowth(state.rows.length, prevCols);
  });
  $('insertRow').addEventListener('click', () => {
    checkpoint();
    const { r, c } = state.focus;
    state.rows.splice(r, 0, emptyRow());
    syncSizeInputs();
    buildGrid();
    update();
    focusCell(r, c);
  });
  $('deleteRow').addEventListener('click', () => {
    checkpoint();
    const { r, c } = state.focus;
    if (state.rows.length > 1) state.rows.splice(r, 1);
    else state.rows[0] = emptyRow();
    syncSizeInputs();
    buildGrid();
    update();
    focusCell(Math.min(r, state.rows.length - 1), c);
  });
  $('toggleStrike').addEventListener('click', toggleStrike);
  $('loadExample').addEventListener('click', () => offerTemplate(state.mode));
  $('clearGrid').addEventListener('click', () => {
    checkpoint();
    state.rows = state.rows.map(() => emptyRow());
    refreshGrid();
    update();
    focusCell(0, 0);
  });
  $('undo').addEventListener('click', undo);
  $('redo').addEventListener('click', redo);
  $('copyMathML').addEventListener('click', copyMathML);
  wireLongDivDropdown();
  wireImport();
  loadPrefs();
  wirePrefs();
  document.addEventListener('copy', onCopy);
  document.addEventListener('cut', onCut);
  document.addEventListener('mouseup', () => { dragAnchor = null; });

  // Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (key === 'y' || (key === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
  });

  applyModeUI(state.mode);
  resize(10, 10);
  buildGrid();
  buildLongDivList();
  loadTemplate(state.mode);
  updateUndoButtons();

  loadPolyfill().then(() => {
    buildLongDivList();
    update();
  });
}

init();
