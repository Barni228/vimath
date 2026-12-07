import type { MathfieldElement } from 'mathlive';

// The formula editor's (MathLive's) insides, which its public API does not
// give, are reached for in a few places: to probe a formula without drawing
// it at every move (selection.ts), and to make shortcuts work when typed on
// its on-screen keyboard (mathfield.ts). Each use checks that what it needs
// is there and does without it otherwise. After updating MathLive, check
// that they still work: the end-to-end tests cover both.

/** The formula editor behind a `<math-field>` element, once the element is on the page. */
export function internalsOf(mf: MathfieldElement): Record<string, unknown> | undefined {
  return (mf as unknown as { _mathfield?: Record<string, unknown> })._mathfield;
}

/**
 * Puts `value` in place of `object[name]`, until the function returned puts
 * back what was there (usually nothing of the object's own: its class's).
 */
export function override<T extends object, K extends keyof T>(object: T, name: K, value: T[K]): () => void {
  const own = Object.getOwnPropertyDescriptor(object, name);
  object[name] = value;
  return () => {
    if (own) Object.defineProperty(object, name, own);
    else Reflect.deleteProperty(object, name);
  };
}
