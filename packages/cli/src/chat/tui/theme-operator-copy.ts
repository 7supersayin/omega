/**
 * Operator-facing /theme glosses shown by App.tsx (configurator + slash receipts).
 * Pixels live in theme.ts. These sentences must not advertise aurora / teal / sky /
 * violet / green cyberpunk — those palettes are gone.
 *
 * `auto` is what a chat opens with: Omega's own look, dark or light by the background of the terminal, with a ground of its own in
 * the full-screen chat. `terminal` is the same look without that ground. The copper description did not disappear — it moved to
 * `forge`, the theme that is actually copper.
 */
export const TUI_THEME_OPERATOR_GLOSSES: Readonly<Record<string, string>> = {
  "future-agi": "First Light × Cutlight ink — neutral surfaces and periwinkle accent",
  "midnight-obsidian": "minimal monochrome high-contrast obsidian",
  "tokyo-night": "classic developer IDE indigo and cyan on midnight",
  "catppuccin-mocha": "warm pastel dark mocha — lavender and sapphire",
  "nord-frost": "cool Nordic arctic slate — frost blue and polar snow",
  "solarized-light": "crisp daylight warm light — solar blue on parchment",
  "paper-light": "clean high-contrast editorial light — ink on warm paper",
  color: "Omega's own look, always the night one",
  dark: "the night one too (same as color)",
  forge: "forge copper — warm dark on stone (the former default)",
  auto: "Omega's own look, dark or light like your terminal (usual)",
  terminal: "Omega's look on your terminal's own background",
  light: "Omega's own look, always the light one",
  plain: "monochrome — no accent hues",
  nebula: "dusk ember — dusty rose on coal",
  matrix: "ember on coal",
  ice: "parchment / warm silver"
};

export const TUI_SKIN_OPERATOR_GLOSSES: Readonly<Record<string, string>> = {
  default: "the accent of the active theme"
};

const LYING_HUE = /\baurora\b|\bteal\b|sky-?blue|\bviolet\b|\bfuchsia\b|\bcyberpunk\b|\bgreen\b/i;

export function themeGlossIsHonest(text: string): boolean {
  return !LYING_HUE.test(text);
}
