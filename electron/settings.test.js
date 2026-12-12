const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const settings = require("./settings.cjs");
const { findEndedCooldowns } = require("./notifyRules.cjs");

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nyx-settings-"));
  return { dir, file: path.join(dir, "settings.json") };
}

const APPEARANCE_DEFAULTS = {
  streamproof: false,
  uiScale: 1,
  accentColor: "#a78bfa",
  backgroundColor: "#0b0d13",
  windowBounds: null,
  hiddenSteamIds: [],
};

test("hidden accounts keep unique 17-digit SteamIDs with trimmed names", () => {
  const good = "76561198000000001";
  assert.deepEqual(
    settings.normalizeHiddenAccounts([
      { steamId64: good, name: "  Main  " },
      { steamId64: good, name: "duplicate" },
      { steamId64: "abc", name: "bad id" },
      { steamId64: 76561198000000002, name: "number" },
      "123",
      "",
    ]),
    [{ steamId64: good, name: "Main", avatarUrl: null }],
  );
  assert.deepEqual(settings.normalizeHiddenAccounts("not a list"), []);
});

test("a bare SteamID saved before names existed is kept with an empty name", () => {
  const good = "76561198000000001";
  assert.deepEqual(settings.normalizeSettings({ hiddenSteamIds: [good, "bad"] }).hiddenSteamIds, [{ steamId64: good, name: "", avatarUrl: null }]);
  const pic = "https://avatars.akamai.steamstatic.com/a_full.jpg";
  assert.deepEqual(settings.normalizeSettings({ hiddenSteamIds: [{ steamId64: good, name: "x", avatarUrl: pic }] }).hiddenSteamIds, [{ steamId64: good, name: "x", avatarUrl: pic }]);
  assert.equal(settings.normalizeSettings({ hiddenSteamIds: [{ steamId64: good, avatarUrl: "http://evil.example/a.jpg" }] }).hiddenSteamIds[0].avatarUrl, null);
  assert.deepEqual(settings.normalizeHiddenAccounts([{ steamId64: good, name: "x".repeat(200) }])[0].name.length, 80);
});

test("defaults are off", () => {
  assert.deepEqual(settings.normalizeSettings(null), {
    notifyCooldownEnd: false,
    notifyCheckFailed: false,
    autoLaunchOptions: false,
    launchOptionsText: "",
    ...APPEARANCE_DEFAULTS,
  });
});

test("normalize drops unknown keys and non-boolean values", () => {
  const result = settings.normalizeSettings({ notifyCooldownEnd: "yes", notifyCheckFailed: true, other: 1 });
  assert.deepEqual(result, {
    notifyCooldownEnd: false,
    notifyCheckFailed: true,
    autoLaunchOptions: false,
    launchOptionsText: "",
    ...APPEARANCE_DEFAULTS,
  });
});

test("interface size is clamped to 0.8 to 1.5 in 0.05 steps", () => {
  assert.equal(settings.normalizeUiScale(1.23), 1.25);
  assert.equal(settings.normalizeUiScale(0.1), 0.8);
  assert.equal(settings.normalizeUiScale(9), 1.5);
  assert.equal(settings.normalizeUiScale("big"), 1);
  assert.equal(settings.normalizeSettings({ uiScale: 1.4 }).uiScale, 1.4);
});

test("accent color must be #rrggbb and is stored lower-case", () => {
  assert.equal(settings.normalizeSettings({ accentColor: "#60A5FA" }).accentColor, "#60a5fa");
  assert.equal(settings.normalizeSettings({ accentColor: "red" }).accentColor, "#a78bfa");
  assert.equal(settings.normalizeSettings({ accentColor: "#fff" }).accentColor, "#a78bfa");
});

test("background color must be #rrggbb and is stored lower-case", () => {
  assert.equal(settings.normalizeSettings({ backgroundColor: "#1E2A44" }).backgroundColor, "#1e2a44");
  assert.equal(settings.normalizeSettings({ backgroundColor: "navy" }).backgroundColor, "#0b0d13");
  assert.equal(settings.normalizeSettings({ backgroundColor: "#fff" }).backgroundColor, "#0b0d13");
});

test("missing file loads defaults", () => {
  const { dir, file } = tempFile();
  try {
    assert.deepEqual(settings.loadSettings(file), settings.DEFAULTS);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("save merges a partial change and persists it", () => {
  const { dir, file } = tempFile();
  try {
    settings.saveSettings(file, { notifyCooldownEnd: true });
    const saved = settings.saveSettings(file, { notifyCheckFailed: true });
    assert.deepEqual(saved, {
      notifyCooldownEnd: true,
      notifyCheckFailed: true,
      autoLaunchOptions: false,
    launchOptionsText: "",
    streamproof: false,
    ...APPEARANCE_DEFAULTS,
    });
    assert.deepEqual(settings.loadSettings(file), saved);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("corrupt file loads defaults", () => {
  const { dir, file } = tempFile();
  try {
    fs.writeFileSync(file, "{not json", "utf8");
    assert.deepEqual(settings.loadSettings(file), settings.DEFAULTS);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const SESSION_START = Date.parse("2026-11-15T10:00:00Z");
const NOW = Date.parse("2026-11-15T11:00:00Z");

function account(id, cooldown) {
  return { id, name: id, steamId64: "76561198000000000", cooldown };
}

test("reports a steam-page cooldown that ended during this session, once", () => {
  const announced = new Set();
  const accounts = [
    account("a", { source: "steam-page", expiresAt: "2026-11-15T10:30:00Z" }),
  ];
  const first = findEndedCooldowns(accounts, { sessionStartMs: SESSION_START, nowMs: NOW, announced });
  assert.deepEqual(first.map((item) => item.id), ["a"]);
  const second = findEndedCooldowns(accounts, { sessionStartMs: SESSION_START, nowMs: NOW + 60000, announced });
  assert.deepEqual(second, []);
});

test("ignores expiries from before the session, future expiries, manual entries, and empty cooldowns", () => {
  const announced = new Set();
  const accounts = [
    account("old", { source: "steam-page", expiresAt: "2026-11-15T09:00:00Z" }),
    account("future", { source: "steam-page", expiresAt: "2026-11-15T12:00:00Z" }),
    account("manual", { source: "manual", expiresAt: "2026-11-15T10:30:00Z" }),
    account("none", null),
    account("bad", { source: "steam-page", expiresAt: "not a date" }),
  ];
  assert.deepEqual(
    findEndedCooldowns(accounts, { sessionStartMs: SESSION_START, nowMs: NOW, announced }),
    [],
  );
});

test("a new expiry for the same account is reported again", () => {
  const announced = new Set();
  const first = [account("a", { source: "steam-page", expiresAt: "2026-11-15T10:30:00Z" })];
  findEndedCooldowns(first, { sessionStartMs: SESSION_START, nowMs: NOW, announced });
  const later = [account("a", { source: "steam-page", expiresAt: "2026-11-15T10:45:00Z" })];
  const result = findEndedCooldowns(later, { sessionStartMs: SESSION_START, nowMs: NOW, announced });
  assert.deepEqual(result.map((item) => item.id), ["a"]);
});

test("window bounds are kept as whole pixels and invalid values are dropped", () => {
  const kept = settings.normalizeSettings({ windowBounds: { x: -1203.4, y: 80.6, width: 1100, height: 1000 } });
  assert.deepEqual(kept.windowBounds, { x: -1203, y: 81, width: 1100, height: 1000 });
  assert.equal(settings.normalizeSettings({ windowBounds: { x: 0, y: 0, width: 0, height: 900 } }).windowBounds, null);
  assert.equal(settings.normalizeSettings({ windowBounds: { x: "5", y: 0, width: 900, height: 900 } }).windowBounds, null);
  assert.equal(settings.normalizeSettings({ windowBounds: null }).windowBounds, null);
});

test("launch options text must be one line of at most 500 characters", () => {
  assert.equal(settings.isLaunchOptionsText("+fps_max 144 -novid"), true);
  assert.equal(settings.isLaunchOptionsText(""), true);
  assert.equal(settings.isLaunchOptionsText("a\nb"), false);
  assert.equal(settings.isLaunchOptionsText("a\0b"), false);
  assert.equal(settings.isLaunchOptionsText("x".repeat(501)), false);
  assert.equal(settings.isLaunchOptionsText(42), false);
});

test("normalize keeps valid launch options and drops invalid ones", () => {
  const kept = settings.normalizeSettings({ autoLaunchOptions: true, launchOptionsText: "-novid" });
  assert.deepEqual(kept, {
    notifyCooldownEnd: false,
    notifyCheckFailed: false,
    autoLaunchOptions: true,
    launchOptionsText: "-novid",
    ...APPEARANCE_DEFAULTS,
  });
  const dropped = settings.normalizeSettings({ autoLaunchOptions: "yes", launchOptionsText: "a\nb" });
  assert.equal(dropped.autoLaunchOptions, false);
  assert.equal(dropped.launchOptionsText, "");
});