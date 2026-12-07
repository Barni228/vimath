# Math Notes

A note-taking app for math classes. You see typeset math as you type, not
LaTeX source.

Type `$` to start a formula. Inside it, `/` makes a fraction, `sqrt` a square
root, `inf` gives ∞, `lim` starts a limit, and so on. Type `$` again to get
back to the text, or `$$` for a formula on its own line. There, Enter starts
another line of math, and Enter on an empty line goes back to the text.
Click a formula, or move into it with the arrow keys, to change it. The
**?** button lists every shortcut, and **⚙** has the settings: text size,
lining up the lines of a formula at their `=` signs, full-size fractions,
and vim mode. **</>** (or ⌘E) shows the note's source, its Markdown and
LaTeX as text, to read or edit.

In vim mode, formulas have a normal mode too. Esc in a formula switches to
it, and Esc again goes back to the text. `h`, `j`, `k` and `l` move into and
out of formulas the way the arrow keys do. Other motions, and `x`, `d`, `c`
and `y`, treat a formula as one character. `gm` starts a formula from normal
mode, and `$` still does in insert mode. In normal mode the cursor
highlights the character or symbol under it.

In a formula, the motions go by the formula's own pieces rather than by
words of text:

- `h` and `l` go by symbol, visiting every one in order: a whole fraction or
  root first, then what is in it.
- `w`, `b` and `e` go by term. In `x² + 2x − 1 = 0`, `w` stops on `x²`,
  `+2x`, `−1`, `=` and `0`. The sign goes with the term after it, so `dw`
  deletes a whole term and the sum stays a sum. A fraction, root or bracket
  is part of its term and is skipped over; from inside one, `w` goes through
  the rest of it (numerator, then denominator) and then out.
- `W`, `B` and `E` go by side of an equation: everything between `=`, `<`,
  `≤`, `→` and other relations. So `cW` on the left side changes all of it.
  For both, a relation or comma is a stop of its own.
- `j` and `k` go between numerator and denominator, and between lines of
  math.
- `f`, `F`, `t` and `T` find a symbol on the line of math, inside fractions
  and exponents too, and `;` and `,` find the next one. `f=` goes to the
  `=`, so `dt=` deletes the left side. Some keys find what has no key of its
  own: `f/` a fraction, `f^` and `f_` an exponent or subscript, `f<` also
  `≤`, and `f*` a `·` or `×`.

Text objects work after an operator and in visual mode:

- `i(` and `a(` (also `[`, `|` and `<`): inside a pair of brackets, or all
  of it with the brackets.
- `i{` and `a{`: the innermost `{…}` around the cursor, as the LaTeX has it:
  a numerator, denominator, exponent, or root's inside (or a set). `a{` is
  the whole fraction, root or exponent, so `ci{` in a numerator rewrites it
  and `da{` in an exponent removes the exponent.
- `iw` and `aw`: the term under the cursor, without or with its sign. On the
  first term, `aw` takes the `+` after it instead, so `daw` turns `x + 1`
  into `1` rather than `+1`.
- `iW` and `aW`: the side of an equation, without or with its relation, so
  `daW` on `b` in `a = b = c` leaves `a = c`.

With an operator, `w` and `W` stay inside the numerator or bracket the
cursor is in, the way `dw` in vim stops at the end of a line. Emptying a
bracket or root leaves it in place to type in.

The operators `d`, `c` and `y` work in formulas too, with motions, on whole
lines of math (`dd`, `yy`) and in visual mode (`v`, `V`). What they take goes
in vim's registers as a formula, so `p` in the text puts a formula; nothing
goes to the system clipboard.

Notes are Markdown files, with formulas written as LaTeX between `$` signs,
so they open in other notes apps too. They are saved in the browser, and
**Download** saves a note as a `.md` file. Dropping `.md` files on the page
opens them.

## Running it

```sh
npm install
npm run dev      # http://localhost:5173
npm test         # unit tests
npm run test:e2e # end-to-end tests: the app in Chrome, typed at key by key
npm run build    # static site in dist/
```

The end-to-end tests (in `e2e/`) use the Chrome installed on the machine and
start the dev server themselves. The on-screen math keyboard's tests also run
in Safari's engine, as on an iPad: install it once with
`npx playwright install webkit`. `.github/workflows/test.yml` runs every test
on each push and pull request.

## Publishing on GitHub Pages

`.github/workflows/pages.yml` builds the site and publishes it on every push
to `main`. To use it, set **Settings → Pages → Source** to **GitHub Actions**
in the repository.

## How it works

- [CodeMirror 6](https://codemirror.net/) edits the note's Markdown text.
- [MathLive](https://mathlive.io/) typesets formulas and edits them.
- Each `$...$` and `$$...$$` in the text is shown as a typeset formula.
  Clicking one, or moving the cursor into it, opens a formula editor. Every
  change is written straight back into the text as LaTeX.

| File                          | What it does                                      |
| ----------------------------- | ------------------------------------------------- |
| `src/editor/markdown-math.ts` | Markdown syntax for `$...$` and `$$...$$`         |
| `src/editor/math-ranges.ts`   | Finds the formulas in a note                      |
| `src/editor/math-widgets.ts`  | Typeset formulas, editing them, moving in and out |
| `src/math/mathfield.ts`       | Formula editor setup and typesetting              |
| `src/editor/vim.ts`           | Vim mode in the text: a formula as one character  |
| `src/math/vim.ts`             | Vim's normal mode inside a formula                |
| `src/math/shortcuts.ts`       | What typing `sqrt`, `inf`, `lim`… turns into      |
| `src/math/latex.ts`           | Tidies the formula editor's LaTeX before saving   |
| `src/notes/store.ts`          | Saving notes in the browser                       |
