// Turns what the formula editor produces into the LaTeX stored in a note.

/**
 * Makes the formula editor's LaTeX read the way a person would write it:
 *
 * - no empty limits left by unused placeholders: `\int_{}^{}` is `\int`
 * - plain brackets where they don't need to grow: `f\left(x\right)` is `f(x)`
 * - no brackets around a whole numerator or denominator, as when typing
 *   `(1+2)/3`: `\frac{\left(1+2\right)}{3}` is `\frac{1+2}{3}`
 * - braces around short arguments: `\frac12` is `\frac{1}{2}`
 */
export function tidyLatex(latex: string): string {
  return unwrapFractionParts(plainBrackets(braceShortArguments(dropEmptyScripts(latex)))).trim();
}

function dropEmptyScripts(latex: string): string {
  return latex.replace(/(?<!\\)(?:[_^]\{\})+/g, (match, offset: number, whole: string) => {
    // `\int_{}^{}f` must become `\int f`, not `\intf`.
    const commandBefore = /\\[a-zA-Z]+$/.test(whole.slice(0, offset));
    const letterAfter = /[a-zA-Z]/.test(whole.charAt(offset + match.length));
    return commandBefore && letterAfter ? ' ' : '';
  });
}

function braceShortArguments(latex: string): string {
  return latex
    .replace(/\\([dt]?frac|[dt]?binom)(\d)(\d)/g, '\\$1{$2}{$3}')
    .replace(/\\sqrt(\d)/g, '\\sqrt{$1}');
}

// `\left` or `\right` and the delimiter after it (`\leftarrow` is not one).
const FENCE = /\\(left|right)(?![a-zA-Z])\s*(\\[a-zA-Z]+|\\.|.)/g;
const OPENING: Record<string, string> = { '(': '(', '[': '[', '\\lbrack': '[', '|': '|', '\\vert': '|', '\\lvert': '|' };
const CLOSING: Record<string, string> = { ')': ')', ']': ']', '\\rbrack': ']', '|': '|', '\\vert': '|', '\\rvert': '|' };
// Content taller than a line of text, which brackets have to grow around.
const TALL =
  /\\(?:[dtc]?frac|[dt]?binom|sum|prod|coprod|int|iint|iiint|oint|lim|limsup|liminf|sqrt|begin|left|overline|underline|overbrace|underbrace|overset|underset|stackrel|displaystyle|bigcup|bigcap|bigoplus|bigotimes)(?![a-zA-Z])/;

function plainBrackets(latex: string): string {
  // Innermost pairs first: an outer pair can only become plain once the
  // pairs inside it have.
  for (;;) {
    const open: RegExpExecArray[] = [];
    const edits: { from: number; to: number; text: string }[] = [];
    for (const token of latex.matchAll(FENCE)) {
      if (token[1] === 'left') {
        open.push(token);
        continue;
      }
      const left = open.pop();
      if (!left) continue;
      const opening = OPENING[left[2]];
      const closing = CLOSING[token[2]];
      const inside = latex.slice(left.index + left[0].length, token.index);
      if (!opening || !closing || TALL.test(inside)) continue;
      edits.push({ from: left.index, to: left.index + left[0].length, text: opening });
      edits.push({ from: token.index, to: token.index + token[0].length, text: closing });
    }
    if (edits.length === 0) return latex;
    edits.sort((a, b) => b.from - a.from);
    for (const edit of edits) latex = latex.slice(0, edit.from) + edit.text + latex.slice(edit.to);
  }
}

/** The `{...}` group starting at `at`, or null. */
function readGroup(latex: string, at: number): { content: string; end: number } | null {
  if (latex[at] !== '{') return null;
  let depth = 0;
  for (let i = at; i < latex.length; i++) {
    const ch = latex[i];
    if (ch === '\\') i++;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return { content: latex.slice(at + 1, i), end: i + 1 };
  }
  return null;
}

/** `(a+b)` or `\left(a+b\right)` without its brackets, if they enclose all of it. */
function withoutEnclosingParens(text: string): string {
  const t = text.trim();
  if (t.startsWith('(') && t.endsWith(')')) {
    let depth = 0;
    for (let i = 0; i < t.length; i++) {
      if (t[i] === '\\') i++;
      else if (t[i] === '(') depth++;
      else if (t[i] === ')' && --depth === 0 && i < t.length - 1) return text;
    }
    return depth === 0 ? t.slice(1, -1) : text;
  }
  if (t.startsWith('\\left(') && /\\right\s*\)$/.test(t)) {
    let depth = 0;
    const tokens = [...t.matchAll(FENCE)];
    for (const [k, token] of tokens.entries()) {
      depth += token[1] === 'left' ? 1 : -1;
      if (depth === 0 && k < tokens.length - 1) return text;
    }
    const last = tokens[tokens.length - 1];
    return t.slice(tokens[0][0].length, last.index);
  }
  return text;
}

function unwrapFractionParts(latex: string): string {
  let out = '';
  let i = 0;
  while (i < latex.length) {
    if (latex[i] !== '\\') {
      out += latex[i++];
      continue;
    }
    const command = /\\(?:[a-zA-Z]+|.)/y;
    command.lastIndex = i;
    const name = command.exec(latex)?.[0] ?? '\\';
    i += name.length;
    out += name;
    if (!/^\\[dt]?frac$/.test(name)) continue;
    const numerator = readGroup(latex, i);
    const denominator = numerator && readGroup(latex, numerator.end);
    if (!numerator || !denominator) continue;
    const part = (group: { content: string }) => withoutEnclosingParens(unwrapFractionParts(group.content));
    out += `{${part(numerator)}}{${part(denominator)}}`;
    i = denominator.end;
  }
  return out;
}

/**
 * The formula editor writes a formula of several lines as `\displaylines{...}`.
 * Store it as `gathered`, which LaTeX and other Markdown apps understand too,
 * and drop the environment once only one line is left.
 */
function linesAsGathered(latex: string): string {
  const lines = /^\\displaylines\s*/.exec(latex);
  const group = lines && readGroup(latex, lines[0].length);
  if (group && group.end === latex.length) return `\\begin{gathered}${group.content}\\end{gathered}`;
  const gathered = /^\\begin\{gathered\}([\s\S]*)\\end\{gathered\}$/.exec(latex);
  if (gathered && !/\\\\|\\begin\{/.test(gathered[1])) return gathered[1].trim();
  return latex;
}

/** What is inside `\begin{name}...\end{name}`, if that is all of `latex`. */
function environmentBody(latex: string, name: string): string | null {
  const text = latex.trim();
  const open = `\\begin{${name}}`;
  const close = `\\end{${name}}`;
  if (!text.startsWith(open) || !text.endsWith(close)) return null;
  let depth = 0;
  for (const match of text.matchAll(/\\(begin|end)\{[^}]*\}/g)) {
    depth += match[1] === 'begin' ? 1 : -1;
    // The first environment must close at the very end.
    if (depth === 0 && match.index + match[0].length < text.length) return null;
  }
  return text.slice(open.length, -close.length);
}

/**
 * The rows of a table, each a list of its cells: split at the table's own
 * `\\` and `&`, not at those of groups or environments inside it.
 */
function tableRows(body: string): string[][] {
  const rows: string[][] = [[]];
  let cell = '';
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '\\') {
      const environment = /^\\(begin|end)\{[^}]*\}/.exec(body.slice(i));
      if (environment) {
        depth += environment[1] === 'begin' ? 1 : -1;
        cell += environment[0];
        i += environment[0].length - 1;
      } else if (body[i + 1] === '\\' && depth === 0) {
        rows[rows.length - 1].push(cell);
        rows.push([]);
        cell = '';
        i++;
      } else {
        cell += ch + (body[i + 1] ?? '');
        i++;
      }
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    if (ch === '&' && depth === 0) {
      rows[rows.length - 1].push(cell);
      cell = '';
    } else {
      cell += ch;
    }
  }
  rows[rows.length - 1].push(cell);
  return rows;
}

/** A row's cells put back together, keeping `\alpha` and a letter after it apart. */
function joinCells(cells: string[]): string {
  return cells
    .map((cell) => cell.trim())
    .reduce((joined, cell) => (/\\[a-zA-Z]+$/.test(joined) && /^[a-zA-Z]/.test(cell) ? `${joined} ${cell}` : joined + cell), '');
}

const RELATION =
  /^(?:[=<>]|\\(?:le|leq|ge|geq|ne|neq|lt|gt|approx|equiv|sim|simeq|cong|propto|ll|gg|Rightarrow|Leftarrow|Leftrightarrow|iff|implies|impliedby)(?![a-zA-Z]))/;

/**
 * A line of a formula marked (`&`) where it lines up with the others: before
 * its first `=`, `<`, `≤` or the like. A line without one lines up at its end.
 */
function alignLine(line: string): string {
  const at = alignPoint(line);
  return `${line.slice(0, at)}&${line.slice(at)}`;
}

/** Where a line lines up (see `alignLine`), as an index into it. */
function alignPoint(line: string): number {
  let depth = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    else if (depth === 0 && RELATION.test(line.slice(i))) return i;
    if (ch === '\\') {
      const rest = line.slice(i);
      const environment = /^\\(begin|end)\{[^}]*\}/.exec(rest);
      if (environment) depth += environment[1] === 'begin' ? 1 : -1;
      i += (environment ?? /^\\(?:[a-zA-Z]+|.)/.exec(rest) ?? [ch])[0].length - 1;
    }
  }
  return line.length;
}

/**
 * Lined-up lines as edited (`\begin{align}...`) with line `index` joined onto
 * the line before it, lined up again. Where the two met is marked with the
 * only `\placeholder{}`, so the caret can be put there. Null if there is no
 * line `index` to join.
 */
export function joinLinedUpLines(latex: string, index: number): string | null {
  const body = environmentBody(latex, 'align');
  if (body === null || index < 1) return null;
  const rows = tableRows(body.replace(/\\placeholder\{\}/g, ''));
  if (index >= rows.length) return null;
  const before = joinCells(rows[index - 1]);
  const joined = joinCells([before, joinCells(rows[index])]);
  const meet = before.length;
  const at = alignPoint(joined);
  const marker = '\\placeholder{}';
  const line =
    meet <= at
      ? `${joined.slice(0, meet)}${marker}${joined.slice(meet, at)}&${joined.slice(at)}`
      : `${joined.slice(0, at)}&${joined.slice(at, meet)}${marker}${joined.slice(meet)}`;
  rows.splice(index - 1, 2, [line]);
  return `\\begin{align}${rows.map((cells) => cells.map((cell) => cell.trim()).join('&')).join('\\\\')}\\end{align}`;
}

/**
 * A stored formula of several lines (`gathered`) with its lines lined up at
 * their `=` signs, for showing (`aligned`) or for editing (`align`, which
 * looks the same but which the formula editor takes as the formula's own
 * lines); null if it is not one.
 */
export function gatheredAsAligned(latex: string, environment: 'aligned' | 'align' = 'aligned'): string | null {
  const body = environmentBody(latex, 'gathered');
  if (body === null) return null;
  const lines = tableRows(body).map((cells) => alignLine(joinCells(cells)));
  return `\\begin{${environment}}${lines.join('\\\\')}\\end{${environment}}`;
}

/** Back from lined up (`aligned` or `align`) to how it is stored (`gathered`). */
export function alignedAsGathered(latex: string): string {
  const body = environmentBody(latex, 'aligned') ?? environmentBody(latex, 'align');
  if (body === null) return latex;
  const lines = tableRows(body).map(joinCells);
  return `\\begin{gathered}${lines.join('\\\\')}\\end{gathered}`;
}

/**
 * A stored formula of several lines (`gathered`), in a form the formula
 * editor works with line by line: lined up at `=` if `align`, otherwise as
 * it builds them itself (`\displaylines`).
 */
export function toEditorLatex(latex: string, align = false): string {
  if (align) {
    const aligned = gatheredAsAligned(latex, 'align');
    if (aligned) return aligned;
  }
  const body = environmentBody(latex, 'gathered');
  return body === null ? latex : `\\displaylines{${body}}`;
}

/**
 * Fractions (and binomials) drawn full size wherever they are: `\\frac`
 * becomes `\\dfrac`, which is never made smaller in text or inside another
 * fraction.
 */
export function fullSizeFractions(latex: string): string {
  return latex.replace(/\\(frac|binom)(?![a-zA-Z])/g, '\\d$1');
}

/**
 * The lines of a formula as the formula editor holds it: several lines as
 * `\\displaylines{...}`, lined up (`align`) or `gathered`, each line without
 * the `&` it is lined up at; anything else is one line.
 */
export function formulaLines(latex: string): string[] {
  const text = latex.trim();
  const lines = /^\\displaylines\s*/.exec(text);
  const group = lines && readGroup(text, lines[0].length);
  if (group && group.end === text.length) return tableRows(group.content).map(joinCells);
  for (const name of ['align', 'aligned', 'gathered']) {
    const body = environmentBody(text, name);
    if (body !== null) return tableRows(body).map(joinCells);
  }
  return [text];
}

/** Lines of a formula put together again, as `formulaLines` takes them apart. */
export function linesAsFormula(lines: string[], lineUp: boolean): string {
  if (lines.length <= 1) return lines[0] ?? '';
  return toEditorLatex(`\\begin{gathered}${lines.join('\\\\')}\\end{gathered}`, lineUp);
}

/** Lines of a formula as the note keeps them: one line as it is, several as `gathered`. */
export function linesAsStored(lines: string[]): string {
  return lines.length === 1 ? lines[0] : `\\begin{gathered}${lines.join('\\\\')}\\end{gathered}`;
}

/**
 * The LaTeX of a formula copied from a note, as `$...$` or `$$...$$`; other
 * text is taken as LaTeX as it is.
 */
export function formulaFromNote(text: string): string {
  const trimmed = text.trim();
  const formula = /^\$\$([\s\S]*)\$\$$/.exec(trimmed) ?? /^\$([^$]*)\$$/.exec(trimmed);
  return (formula ? formula[1] : trimmed).trim();
}

/** Back from full-size fractions to how they are stored: `\\frac`. */
export function standardFractions(latex: string): string {
  return latex.replace(/\\d(frac|binom)(?![a-zA-Z])/g, '\\$1');
}

/** Inline formulas must stay on one line of the note. */
export function formatInlineLatex(latex: string): string {
  return tidyLatex(latex).replace(/\s*\n\s*/g, ' ');
}

// An environment opening with its arguments, its end, a row break, or any
// other command (consumed whole so `\\` inside it is never misread).
const TOKEN =
  /\\begin\{[^}]*\}(?:\{[^{}]*\}|\[[^\]]*\])*|\\end\{[^}]*\}|\\\\|\\[a-zA-Z]+|\\./g;

/**
 * Lays out a display formula over several lines: each environment opens and
 * closes on its own line, and each of its rows sits on its own indented line.
 *
 *     A=\begin{pmatrix}
 *       1&2\\
 *       3&4
 *     \end{pmatrix}
 */
export function formatDisplayLatex(latex: string): string {
  const src = linesAsGathered(tidyLatex(latex)).replace(/\s*\n\s*/g, ' ');
  const lines: string[] = [];
  let depth = 0;
  let lineDepth = 0;
  let current = '';

  const flush = () => {
    const text = current.trim();
    if (text) lines.push('  '.repeat(lineDepth) + text);
    current = '';
    lineDepth = depth;
  };

  let last = 0;
  for (const match of src.matchAll(TOKEN)) {
    const token = match[0];
    current += src.slice(last, match.index);
    last = match.index + token.length;

    if (token.startsWith('\\begin{')) {
      current += token;
      depth += 1;
      flush();
    } else if (token.startsWith('\\end{')) {
      flush();
      depth = Math.max(0, depth - 1);
      lineDepth = depth;
      current = token;
    } else if (token === '\\\\') {
      current += token;
      flush();
    } else {
      current += token;
    }
  }
  current += src.slice(last);
  flush();
  return lines.join('\n');
}
