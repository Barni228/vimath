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
highlights the character or symbol under it. In a formula, `h` and `l` visit
every symbol in order: a whole fraction or root first, then what is in it.

Notes are Markdown files, with formulas written as LaTeX between `$` signs,
so they open in other notes apps too. They are saved in the browser, and
**Download** saves a note as a `.md` file. Dropping `.md` files on the page
opens them.

## Running it

```sh
npm install
npm run dev      # http://localhost:5173
npm test         # unit tests
npm run build    # static site in dist/
```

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
