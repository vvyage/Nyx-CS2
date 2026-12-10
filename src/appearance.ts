import type { AppSettings } from "./types";

// Interface size limits. The main process clamps the saved value to the same range (settings.cjs).
export const UI_SCALE_MIN = 0.8;
export const UI_SCALE_MAX = 1.5;
export const UI_SCALE_STEP = 0.05;

// Accent colors offered as swatches. Any other #rrggbb value can be picked with the color input.
export const ACCENT_PRESETS: { label: string; hex: string }[] = [
  { label: "Violet", hex: "#a78bfa" },
  { label: "Blue", hex: "#60a5fa" },
  { label: "Teal", hex: "#2dd4bf" },
  { label: "Green", hex: "#34d399" },
  { label: "Amber", hex: "#f5a524" },
  { label: "Rose", hex: "#fb7185" },
];

export const DEFAULT_ACCENT = "#a78bfa";

// Background swatches use the same hues as the accent presets, mixed 18% into the default background
// so they stay dark enough for text and the accent to read.
export const BACKGROUND_PRESETS: { label: string; hex: string }[] = [
  { label: "Default", hex: "#0b0d13" },
  { label: "Violet", hex: "#27243d" },
  { label: "Blue", hex: "#1a283d" },
  { label: "Teal", hex: "#113132" },
  { label: "Green", hex: "#12312b" },
  { label: "Amber", hex: "#352816" },
  { label: "Rose", hex: "#361f28" },
];

export const DEFAULT_BACKGROUND = "#0b0d13";

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const value = parseInt(hex.slice(1), 16);
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
}

// Moves a color toward the accent by a fraction, to derive the glow at the top of the window.
function glowFor(background: string, accent: string): string {
  const a = hexToRgb(background);
  const b = hexToRgb(accent);
  const t = 0.12;
  const mix = (x: number, y: number) => Math.round(x + (y - x) * t);
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  return `#${hex(mix(a.r, b.r))}${hex(mix(a.g, b.g))}${hex(mix(a.b, b.b))}`;
}

// Dark text on light accents, white on dark accents.
function inkFor({ r, g, b }: { r: number; g: number; b: number }): string {
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.6 ? "#14101f" : "#ffffff";
}

// Sets the color variables on the document root. Inline styles override the defaults in styles.css.
export function applyAppearance(settings: Pick<AppSettings, "accentColor" | "backgroundColor">): void {
  const root = document.documentElement;
  const rgb = hexToRgb(settings.accentColor);
  const background = /^#[0-9a-fA-F]{6}$/.test(settings.backgroundColor) ? settings.backgroundColor : DEFAULT_BACKGROUND;
  root.style.setProperty("--accent", settings.accentColor);
  root.style.setProperty("--accent-rgb", `${rgb.r} ${rgb.g} ${rgb.b}`);
  root.style.setProperty("--accent-ink", inkFor(rgb));
  root.style.setProperty("--bg", background);
  root.style.setProperty("--glow", glowFor(background, settings.accentColor));
}
