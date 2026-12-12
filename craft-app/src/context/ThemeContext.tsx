import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

type Theme = 'light' | 'dark';
export type Palette =
  | 'teddy-bear'
  | 'blurple'
  | 'lucky-stars'
  | 'pink'
  | 'tuxedo' 
  | 'storm-clouds'
  | 'misty-meadow';

export interface PaletteOption {
  id: Palette;
  label: string;
}

export const PALETTES: PaletteOption[] = [
  { id: 'teddy-bear', label: 'Teddy Bear'},
  { id: 'blurple', label: 'Blurple'},
  { id: 'lucky-stars', label: 'Lucky Stars'},
  { id: 'pink', label: 'Pastel Goth'},
  { id: 'tuxedo', label: 'Tuxedo'},
  { id: 'storm-clouds', label: 'Storm'},
  { id: 'misty-meadow', label: 'Misty Meadow'},
];

interface ThemeContextValue {
  theme: Theme;
  toggleTheme: () => void;
  palette: Palette;
  setPalette: (palette: Palette) => void;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

const STORAGE_KEY = 'polly-theme';
const PALETTE_STORAGE_KEY = 'polly-palette';

function isPalette(value: string | null): value is Palette {
 return (
  value === 'teddy-bear' ||
  value === 'blurple' ||
  value === 'lucky-stars' ||
  value === 'pink' ||
  value === 'tuxedo' ||
  value === 'storm-clouds' ||
  value === 'misty-meadow'
);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(() => {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'light' || stored === 'dark') return stored;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });

  const [palette, setPaletteState] = useState<Palette>(() => {
    const stored = localStorage.getItem(PALETTE_STORAGE_KEY);
    return isPalette(stored) ? stored : 'teddy-bear';
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(STORAGE_KEY, theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute('data-palette', palette);
    localStorage.setItem(PALETTE_STORAGE_KEY, palette);
  }, [palette]);

  const toggleTheme = () => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  const setPalette = (next: Palette) => setPaletteState(next);

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme, palette, setPalette }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within a ThemeProvider');
  return ctx;
}