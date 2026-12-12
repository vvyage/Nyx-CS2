const fs = require("node:fs");
const { writeFileAtomic } = require("./atomicFile.cjs");

// Longest launch options text Nyx will keep. Matches the CS2 launch options limit.
const LAUNCH_OPTIONS_MAX = 500;

// Interface scale limits. Applied on top of the display scaling (Electron zoom factor).
const UI_SCALE_MIN = 0.8;
const UI_SCALE_MAX = 1.5;
const UI_SCALE_STEP = 0.05;

const ACCENT_PATTERN = /^#[0-9a-fA-F]{6}$/;

// User preferences. Every notification and automatic change is off until the user turns it on.
const DEFAULTS = Object.freeze({
  notifyCooldownEnd: false,
  notifyCheckFailed: false,
  // When on, Nyx keeps every account's CS2 launch options set to launchOptionsText while Steam is closed.
  autoLaunchOptions: false,
  launchOptionsText: "",
  // Interface size multiplier (1 = default).
  uiScale: 1,
  // When on, Nyx windows are excluded from screen capture and screen sharing (Windows content protection).
  streamproof: false,
  // Accent and window background colors as #rrggbb.
  accentColor: "#a78bfa",
  backgroundColor: "#0b0d13",
  // Last dashboard position and size as { x, y, width, height }, or null. Written by the main process only.
  windowBounds: null,
  // Accounts the user hid, as { steamId64, name }. Sync from Steam skips them. Written by the main process only.
  hiddenSteamIds: [],
});

// Keeps hidden accounts with a valid 17-digit SteamID64, one entry per account, in the order saved.
// A bare SteamID64 string (saved before names were kept) gets an empty name and no picture.
// The picture is kept only when it is an https link, so the renderer never loads anything else.
function normalizeHiddenAccounts(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Map();
  for (const item of value) {
    const steamId64 = typeof item === "string" ? item : item && item.steamId64;
    if (typeof steamId64 !== "string" || !/^\d{17}$/.test(steamId64) || seen.has(steamId64)) continue;
    const name = item && typeof item.name === "string" ? item.name.trim().slice(0, 80) : "";
    const avatar = item && typeof item.avatarUrl === "string" ? item.avatarUrl : "";
    const avatarUrl = avatar.startsWith("https://") && avatar.length <= 300 ? avatar : null;
    seen.set(steamId64, { steamId64, name, avatarUrl });
  }
  return [...seen.values()];
}

// Keeps a saved window rectangle as whole pixels, or returns null when it is not usable.
function normalizeBounds(value) {
  if (!value || typeof value !== "object") return null;
  const { x, y, width, height } = value;
  if (![x, y, width, height].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  if (width <= 0 || height <= 0) return null;
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

// Rounds to the slider step and keeps the value inside the limits.
function normalizeUiScale(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULTS.uiScale;
  const stepped = Math.round(value / UI_SCALE_STEP) * UI_SCALE_STEP;
  return Math.min(UI_SCALE_MAX, Math.max(UI_SCALE_MIN, Number(stepped.toFixed(2))));
}

// Keeps only known keys with the right type; anything else falls back to the default.
function normalizeSettings(input) {
  const settings = { ...DEFAULTS };
  if (input && typeof input === "object") {
    for (const key of Object.keys(DEFAULTS)) {
      if (key === "launchOptionsText") {
        if (isLaunchOptionsText(input[key])) settings[key] = input[key];
      } else if (key === "uiScale") {
        settings[key] = normalizeUiScale(input[key]);
      } else if (key === "accentColor" || key === "backgroundColor") {
        if (typeof input[key] === "string" && ACCENT_PATTERN.test(input[key])) settings[key] = input[key].toLowerCase();
      } else if (key === "windowBounds") {
        settings[key] = normalizeBounds(input[key]);
      } else if (key === "hiddenSteamIds") {
        settings[key] = normalizeHiddenAccounts(input[key]);
      } else if (typeof input[key] === "boolean") {
        settings[key] = input[key];
      }
    }
  }
  return settings;
}

// True for one-line text no longer than LAUNCH_OPTIONS_MAX.
function isLaunchOptionsText(value) {
  return typeof value === "string" && value.length <= LAUNCH_OPTIONS_MAX && !/[\r\n\0]/.test(value);
}

function loadSettings(filePath) {
  try {
    return normalizeSettings(JSON.parse(fs.readFileSync(filePath, "utf8")));
  } catch {
    return normalizeSettings(null);
  }
}

// Applies a partial change and writes the full settings. Returns the saved settings.
function saveSettings(filePath, change) {
  const next = normalizeSettings({ ...loadSettings(filePath), ...(change || {}) });
  writeFileAtomic(filePath, JSON.stringify(next, null, 2));
  return next;
}

module.exports = {
  DEFAULTS,
  LAUNCH_OPTIONS_MAX,
  UI_SCALE_MIN,
  UI_SCALE_MAX,
  UI_SCALE_STEP,
  isLaunchOptionsText,
  normalizeUiScale,
  normalizeSettings,
  normalizeHiddenAccounts,
  loadSettings,
  saveSettings,
};
