# Elementary Math Editor

A grid editor for MathML elementary-math notation: `mstack` (addition, subtraction,
multiplication, repeating decimals) and `mlongdiv` (long division), including carries,
borrows, crossouts and lines.

You type the problem into a grid the way you would write it on paper. The editor builds
the MathML, and a preview next to the grid shows how it renders. **Copy MathML** puts the
markup on the clipboard.

The [editor is live on github.io]([url](https://github.com/NSoiffer/ElemMathEditor))

## Using the editor

### Choose a layout

Pick **Addition**, **Subtraction**, **Multiplication**, **Repeating decimal** or
**Long division** at the top. Each one loads a starter template with the operator and lines
already in place. If you've changed the grid, you're asked before it's replaced. You can
load the template again at any time with **Load template**.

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
  current digit. It's output as `mscarry crossout="updiagonalstrike"` above that digit.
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
edited. Put the steps of the working below the dividend.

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
the current row, cross out a cell, load the template, and clear the grid. Pasting
multi-line text fills the grid starting at the current cell.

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
- `src/examples.js`: the starter template for each layout
- `src/style.css`
