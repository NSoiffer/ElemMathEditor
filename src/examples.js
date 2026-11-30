// Starter templates for each mode: only the structural parts (operators and
// lines) are filled in; the number cells are left blank for the user.
// Each row: [text, options]. Text is placed character by character starting at
// column 0 (spaces = empty cells). options: { carries: true } marks a carries row.
// The editor adds blank rows above and below (see TEMPLATE_PADDING).

export const TEMPLATE_PADDING = 2;

export const EXAMPLES = {
  addition: {
    rows: [
      ['', { carries: true }],
      [''],
      ['   +'],
      ['   -----'],
      [''],
    ],
  },
  subtraction: {
    rows: [
      ['', { carries: true }],
      [''],
      ['   −'],
      ['   -----'],
      [''],
    ],
  },
  multiplication: {
    rows: [
      [''],
      [''],
      ['   ×'],
      ['   -----'],
      [''],
      [''],
      ['   -----'],
      [''],
    ],
  },
  // 0.18 with the bar over the repeating "18"
  repeating: {
    rows: [
      ['      --'],
      ['    0.18'],
    ],
  },
  // Long division is a worked example (100 ÷ 4 = 25) rather than a blank template.
  // It is laid out for "lefttop" (quotient above, divisor left of the dividend
  // with a gap for the ")"); other styles get it rearranged by relayoutLongDiv.
  longdiv: {
    rows: [
      ['       25'],
      ['    4 100'],
      ['       8'],
      ['      --'],
      ['       20'],
      ['       20'],
      ['       --'],
      ['        0'],
    ],
  },
};
