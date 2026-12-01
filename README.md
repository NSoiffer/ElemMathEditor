# Elementary Math Editor

A grid editor for MathML elementary-math notation: `mstack` (addition, subtraction,
multiplication, repeating decimals) and `mlongdiv` (long division), including carries,
borrows, crossouts and lines.

You type the problem into a grid the way you would write it on paper. The editor builds
the MathML, and a preview next to the grid shows how it renders. **Copy MathML** puts the
markup on the clipboard.

The [editor is live on github.io]( https://nsoiffer.github.io/ElemMathEditor/)

## Using the editor

### Choose a layout

Pick **Addition**, **Subtraction**, **Multiplication**, **Repeating decimal** or
**Long division** at the top. Each one loads a starter template with the operator and lines
already in place. If you've changed the grid, you're asked before it's replaced. You can
reset the grid to the template at any time with **Reset template**.

For long division, the picture next to the radio buttons opens a list of the ten
`longdivstyle` layouts, shown as pictures. Choosing one changes the layout and moves the
divisor and quotient in the grid to match.

### Type into the grid

- Type one character per cell: digits, a decimal point, or an operator. `-` is minus;
  `*` or `x` is ×. The cursor moves right as you type.
- **Lines:** a row containing only `-` characters is a line (`msline`). Dashes under only
  some columns draw a partial line. Put dashes above digits to draw a repeating-decimal bar.
- **Carries:** click the **C** button at the start of a row to make it a carries row
  (`mscarries`). Carries are shown smaller. A carries cell can hold two characters (such as
  a borrowed `12`), so the cursor doesn't move on by itself. Use <kbd>Space</kbd>,
  <kbd>Tab</kbd> or an arrow key.
- **Cross out:** **Cross out** (or <kbd>Ctrl</kbd>+<kbd>/</kbd>) strikes through the
  current digit. It's output as `mscarry crossout="…"` above that digit.
- **Carry position and crossout style:** each carry has its own position relative to its digit
  (`mscarry location`: above, below, left, right or a corner), and each crossed-out digit its own
  style (`crossout`: up or down diagonal, both, vertical or horizontal). The **Carry position** and
  **Crossout style** pull-downs set these for new carries and crossouts, and also change the
  selected ones (or the one the cursor is on). Both settings are remembered in a cookie.
- **Right-click menu:** right-click a cell (or press the Menu key or Shift+F10).
  **Carry ▸** lists the positions: picking one moves that digit's carry there, or puts the cursor
  in the carry spot above the digit (adding a carries row if there isn't one). **Cross out ▸**
  lists the crossout styles: picking one crosses the digit out in that style (or restyles just that
  digit). Neither changes any other carry or crossout; the choice also becomes the setting on the
  left for new ones. The menu also has Cut / Copy / Paste / Clear.
- **Decimal alignment:** numbers line up on their decimal points. If no decimal point is
  typed, numbers line up on their right edges. The red marker over the grid shows which
  column the editor is using, and each row gets the `position` needed to reproduce the grid
  exactly.

### Long division

Type the divisor and quotient in the grid, where the chosen layout puts them. The
divisor goes on the same row as the dividend, with one empty cell between them. For
example, the default layout (divisor on the left, quotient on top) for 100 ÷ 4 = 25 is:

```text
       25
    4 100
       8
      --
       20
       20
       --
        0
```

The editor draws the bracket and lines around the dividend for you; those cells can't be
edited. Typing on a separator such as `)`, `:` or `=` adds a digit to the number next to
it (the other numbers on that row move over to make room). Put the steps of the working
below the dividend.

### Keys and tools

| Key | Action |
|---|---|
| Arrow keys, <kbd>Home</kbd>, <kbd>End</kbd> | Move between cells |
| <kbd>Enter</kbd> | Move down a row |
| <kbd>Backspace</kbd> / <kbd>Delete</kbd> | Delete to the left / delete the current cell |
| <kbd>Space</kbd> | Clear the cell and move right |
| <kbd>Ctrl</kbd>+<kbd>/</kbd> | Cross out the current cell |
| <kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Ctrl</kbd>+<kbd>Y</kbd> | Undo / redo |
| <kbd>Tab</kbd> | Leave the grid |

The tools to the left of the grid change the number of rows and columns, insert or delete
the current row, cross out a cell, reset the template, and clear the grid. Pasting
multi-line text fills the grid starting at the current cell.

### Selecting, copying and pasting

Drag across cells, or hold <kbd>Shift</kbd> with the arrow keys (or <kbd>Home</kbd>/<kbd>End</kbd>),
to select part of a row or a block of rows. <kbd>Shift</kbd>+<kbd>Space</kbd> selects the whole
row and <kbd>Ctrl</kbd>+<kbd>A</kbd> the whole grid. <kbd>Ctrl</kbd>+<kbd>C</kbd> copies the
selection and <kbd>Ctrl</kbd>+<kbd>X</kbd> cuts it. <kbd>Ctrl</kbd>+<kbd>V</kbd> pastes at the
current cell (or at the top-left of a selection). <kbd>Delete</kbd> or <kbd>Backspace</kbd> clears it.
Copied text is plain text, one character per cell, so it can also be pasted into other programs.

### Pasting in MathML

**Paste MathML…** (or pasting MathML straight into the grid) turns an existing `mstack` or
`mlongdiv` into a grid you can edit. It accepts a `<math>` element whose only child is an
`mstack` or `mlongdiv` (an `mstyle` or `mrow` wrapper around it is fine), or the bare
`mstack`/`mlongdiv`. The layout, long-division style, carry position and crossout style are
set from the MathML, and the import can be undone.

What it handles: `mn`, `mo`, `mi`, `mtext` and `none` in rows; `msrow`, `msgroup` (`position`,
`shift`), `mscarries`/`mscarry` (`location`, `crossout`), `msline` (`length`, `position`), and
`stackalign` (`decimalpoint`, `right`, `left`; `center` is treated as `left`).

Limits: anything other than simple text inside a row (such as `mfrac` or `menclose`) and a
decimal point other than `.` are rejected. Attributes that only affect appearance
(`charspacing`, `mslinethickness`, colors, …) are dropped, and `msgroup` comes back out as
per-row `position`. Carry positions and crossout styles are kept for each carry and digit. After
an import, a note lists anything that couldn't be kept exactly.

### Preview

The preview uses the
[W3C MathML elementary-math polyfill](https://github.com/w3c/mathml-polyfills/tree/main/elem-math)
for `mstack` and `mlongdiv` (browsers don't draw these natively). All other MathML uses the
browser's native rendering. The MathML source is shown below the preview.

## Running it

It's a static site with no build step. ES modules need a web server, so open it through one,
for example:

```sh
npx http-server .
```

The polyfill is loaded from jsDelivr, so the preview needs an internet connection.

## Files

- `index.html`: the page
- `src/app.js`: grid UI, undo/redo, long-division decorations, preview
- `src/generate.js`: grid → MathML conversion and long-division layout logic (no DOM, so it can be tested in Node)
- `src/import.js`: MathML → grid (Paste MathML)
- `src/examples.js`: the starter template for each layout
- `src/style.css`
