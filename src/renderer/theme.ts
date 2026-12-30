// Light and dark colors of the window. The colors themselves are in styles.css.

/** What the user picked. "system" follows the computer. */
export type Theme = 'dark' | 'light' | 'system';

export const THEMES: { id: Theme; label: string }[] = [
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
  { id: 'system', label: 'Match system' },
];

export function isTheme(v: unknown): v is Theme {
  return v === 'dark' || v === 'light' || v === 'system';
}

export function themeColors(theme: Theme, systemIsLight: boolean): 'dark' | 'light' {
  if (theme === 'system') return systemIsLight ? 'light' : 'dark';
  return theme;
}

/**
 * Put the picked theme on the page and keep it in step with the system.
 * `onColors` gets the colors now in use, for the parts that CSS does not reach. Returns the way to stop.
 */
export function applyTheme(theme: Theme, onColors: (colors: 'dark' | 'light') => void): () => void {
  const query = window.matchMedia('(prefers-color-scheme: light)');
  const apply = () => {
    const colors = themeColors(theme, query.matches);
    document.documentElement.dataset.theme = colors;
    onColors(colors);
  };
  apply();
  query.addEventListener('change', apply);
  return () => query.removeEventListener('change', apply);
}
