// The user's settings, kept in the browser's local storage.

export interface Settings {
  /** Size of the note's text in pixels; formulas scale with it. */
  fontSize: number;
  /** Line up the lines of a multi-line formula at their `=` (or `<`, `≤`, …). */
  alignAtEquals: boolean;
  /**
   * Numbers in fractions as big as the rest of the formula, rather than
   * smaller in formulas within text and in fractions within fractions.
   */
  fullSizeFractions: boolean;
  /** Vim's keys for moving and editing, in the text and in formulas. */
  vimMode: boolean;
  /** The list of notes put away, for more room for the note (⌘\). */
  sidebarHidden: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  fontSize: 17,
  alignAtEquals: false,
  fullSizeFractions: false,
  vimMode: false,
  sidebarHidden: false,
};
export const FONT_SIZES = { min: 13, max: 28 };

const KEY = 'vimath/settings';

function load(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>;
    const fontSize = Number(saved.fontSize);
    return {
      fontSize:
        fontSize >= FONT_SIZES.min && fontSize <= FONT_SIZES.max ? fontSize : DEFAULT_SETTINGS.fontSize,
      alignAtEquals: saved.alignAtEquals === true,
      fullSizeFractions: saved.fullSizeFractions === true,
      vimMode: saved.vimMode === true,
      sidebarHidden: saved.sidebarHidden === true,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

let current = load();
const listeners = new Set<(settings: Settings, previous: Settings) => void>();

export function getSettings(): Settings {
  return current;
}

export function updateSettings(change: Partial<Settings>): void {
  const previous = current;
  current = { ...current, ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // not kept for next time; harmless
  }
  for (const listener of listeners) listener(current, previous);
}

export function onSettingsChange(listener: (settings: Settings, previous: Settings) => void): void {
  listeners.add(listener);
}
