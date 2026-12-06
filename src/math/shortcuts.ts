import type { InlineShortcutDefinitions } from 'mathlive';

type Shortcut = InlineShortcutDefinitions[string];

// Typed letter sequences that turn into math while editing a formula, on top
// of the formula editor's own (such as `sqrt`, `lim`, `alpha`, `->`, `<=`).
// `#?` is a placeholder box to fill in; Tab jumps between them.
//
// `null` removes a built-in shortcut, mostly ones that produce commands only
// this formula editor understands (such as `\differentialD`), which other
// Markdown and LaTeX tools would show as errors.
const OVERRIDES: Record<string, Shortcut | null> = {
  // Editor-only commands
  ii: null,
  jj: null,
  ee: null,
  dx: null,
  dy: null,
  dt: null,
  '∂': '\\partial',
  '∆': '\\Delta',
  "''": '^{\\prime\\prime}',
  '?=': '\\overset{?}{=}',
  ':=': null,
  '::': null,
  deg: { after: 'digit+space', value: '^{\\circ}' },
  setminus: '\\setminus',
  // `$` finishes a formula instead (see the editor)
  $: null,
  // `/` makes a fraction, so `//` is a plain slash
  '//': '/',

  // Plain by default: limits are rarely wanted, and `_` `^` add them
  int: '\\int',
  log: '\\log',

  // Additions
  inf: '\\infty',
  pm: '\\pm',
  mp: '\\mp',
  iint: '\\iint',
  iiint: '\\iiint',
  oint: '\\oint',
  partial: '\\partial',
  abs: '\\left|#?\\right|',
  norm: '\\left\\Vert#?\\right\\Vert',
  vec: '\\vec{#?}',
  hat: '\\hat{#?}',
  bar: '\\overline{#?}',
  tilde: '\\tilde{#?}',
  // The bar for evaluating between limits, as after an integral: F(x)|₁²
  eval: '\\Big|_{#?}^{#?}',
  binom: '\\binom{#?}{#?}',
  choose: '\\binom{#?}{#?}',
  empty: '\\emptyset',
  notin: '\\notin',
  cup: '\\cup',
  cap: '\\cap',
  subset: '\\subset',
  subseteq: '\\subseteq',
  implies: '\\implies',
  cdot: '\\cdot',
  cdots: '\\cdots',
  dots: '\\dots',
  ell: '\\ell',
  hbar: '\\hbar',
  angle: '\\angle',
  perp: '\\perp',
  mat: '\\begin{pmatrix}#?&#?\\\\#?&#?\\end{pmatrix}',
  bmat: '\\begin{bmatrix}#?&#?\\\\#?&#?\\end{bmatrix}',
  vmat: '\\begin{vmatrix}#?&#?\\\\#?&#?\\end{vmatrix}',
  cases: '\\begin{cases}#?&#?\\\\#?&#?\\end{cases}',
};

/** The formula editor's shortcuts with the changes above applied. */
export function withNoteShortcuts(defaults: Readonly<InlineShortcutDefinitions>): InlineShortcutDefinitions {
  const result: InlineShortcutDefinitions = { ...defaults };
  for (const [key, value] of Object.entries(OVERRIDES)) {
    if (value === null) delete result[key];
    else result[key] = value;
  }
  return result;
}

/** What the help panel lists: what to type, and an example of the result. */
export const SHORTCUT_HELP: { typed: string; latex: string; note?: string }[] = [
  { typed: 'a/b', latex: '\\frac{a}{b}', note: '/ makes a fraction' },
  { typed: 'sqrt', latex: '\\sqrt{x}' },
  { typed: 'nthroot', latex: '\\sqrt[n]{x}' },
  { typed: 'x^2', latex: 'x^2' },
  { typed: 'x_1', latex: 'x_1' },
  { typed: 'inf', latex: '\\infty' },
  { typed: 'lim', latex: '\\lim_{x\\to a}' },
  { typed: 'sum', latex: '\\sum_{i=1}^{n}' },
  { typed: 'int', latex: '\\int f(x)\\,dx' },
  { typed: 'defint', latex: '\\int_a^b' },
  { typed: 'eval', latex: 'x^2\\Big|_1^2', note: 'evaluate from 1 to 2: Tab goes to the top limit' },
  { typed: 'partial', latex: '\\partial' },
  { typed: 'grad', latex: '\\nabla' },
  { typed: '->', latex: '\\to' },
  { typed: '=>', latex: '\\Rightarrow' },
  { typed: '<=>', latex: '\\iff' },
  { typed: '<=  >=  !=', latex: '\\le\\;\\ge\\;\\ne' },
  { typed: '~~', latex: '\\approx' },
  { typed: '+-', latex: '\\pm' },
  { typed: 'xx', latex: '\\times' },
  { typed: '*', latex: '\\cdot' },
  { typed: 'alpha  theta  pi', latex: '\\alpha\\;\\theta\\;\\pi' },
  { typed: 'Delta  Sigma', latex: '\\Delta\\;\\Sigma' },
  { typed: 'RR  NN  ZZ  QQ  CC', latex: '\\mathbb{R}\\;\\mathbb{N}\\;\\mathbb{Z}\\;\\mathbb{Q}\\;\\mathbb{C}' },
  { typed: 'in  notin', latex: '\\in\\;\\notin' },
  { typed: 'sub  sube', latex: '\\subset\\;\\subseteq' },
  { typed: 'uu  nn', latex: '\\cup\\;\\cap' },
  { typed: 'AA  EE', latex: '\\forall\\;\\exists' },
  { typed: 'abs', latex: '\\left|x\\right|' },
  { typed: 'norm', latex: '\\left\\Vert v\\right\\Vert' },
  { typed: 'vec  hat  bar', latex: '\\vec{v}\\;\\hat{x}\\;\\overline{z}' },
  { typed: 'mat', latex: '\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}' },
  { typed: 'cases', latex: 'f(x)=\\begin{cases}1&x>0\\\\0&x\\le0\\end{cases}' },
  { typed: 'binom', latex: '\\binom{n}{k}' },
  { typed: 'text  or  "', latex: '\\text{if }x>0', note: 'words in a formula; " goes back to math' },
  { typed: '90deg', latex: '90^{\\circ}' },
];
