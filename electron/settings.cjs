const fs = require("node:fs");
const path = require("node:path");

// Longest launch options text Nyx will keep. Matches the CS2 launch options limit.
const LAUNCH_OPTIONS_MAX = 500;

// User preferences. Every notification and automatic change is off until the user turns it on.
const DEFAULTS = Object.freeze({
  notifyCooldownEnd: false,
  notifyCheckFailed: false,
  // When on, Nyx keeps every account's CS2 launch options set to launchOptionsText while Steam is closed.
  autoLaunchOptions: false,
  launchOptionsText: "",
});

// Keeps only known keys with the right type; anything else falls back to the default.
function normalizeSettings(input) {
  const settings = { ...DEFAULTS };
  if (input && typeof input === "object") {
    for (const key of Object.keys(DEFAULTS)) {
      if (key === "launchOptionsText") {
        if (isLaunchOptionsText(input[key])) settings[key] = input[key];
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
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(next, null, 2), "utf8");
  return next;
}

module.exports = { DEFAULTS, LAUNCH_OPTIONS_MAX, isLaunchOptionsText, normalizeSettings, loadSettings, saveSettings };
