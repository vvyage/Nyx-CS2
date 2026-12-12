const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, Notification, nativeImage, powerMonitor, screen, session, shell } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { execFile, execFileSync } = require("node:child_process");
const steamClient = require("./steamClient.cjs");
const cooldownFetcher = require("./cooldownFetcher.cjs");
const profileEditor = require("./profileEditor.cjs");
const profileForm = require("./profileForm.cjs");
const steamAuth = require("./steamAuth.cjs");
const signupHelper = require("./signupHelper.cjs");
const signupUtils = require("./signupUtils.cjs");
const cs2Config = require("./cs2Config.cjs");
const launchOptions = require("./launchOptions.cjs");
const pendingLaunch = require("./pendingLaunch.cjs");
const settingsStore = require("./settings.cjs");
const { writeFileAtomic } = require("./atomicFile.cjs");
const SteamUser = require("steam-user");
const { createFreeLicenseRequester } = require("./freeLicense.cjs");
const { findEndedCooldowns } = require("./notifyRules.cjs");
const { createTokenVault } = require("./tokenVault.cjs");
const windowsHello = require("./windowsHello.cjs");
const { fetchProfileSummary, fetchSummariesViaWebApi } = require("./steamProfile.cjs");
const { autoUpdater } = require("electron-updater");
const { createUpdater } = require("./updater.cjs");

// Keep the data folder the same in dev and packaged builds. Packaged builds would
// otherwise use productName ("Nyx") and miss existing accounts and vault.
const DEFAULT_DATA_DIR = path.join(app.getPath("appData"), "steam-account-helper");
// A small pointer file in the default folder says where the data lives after a move. It is read
// here, before userData is set, and is never moved itself.
const DATA_LOCATION_FILE = path.join(DEFAULT_DATA_DIR, "data-location.json");

// Returns the folder saved by moveDataFolder, or null to use the default. A missing folder (for
// example a drive that is not connected) falls back to the default; the pointer file is kept.
function savedDataFolder() {
  let dir;
  try {
    dir = JSON.parse(fs.readFileSync(DATA_LOCATION_FILE, "utf8")).dir;
  } catch {
    return null;
  }
  if (typeof dir !== "string" || !path.isAbsolute(dir)) return null;
  if (!fs.existsSync(dir)) {
    console.error("[data] the saved data folder is missing; using the default folder until it is back");
    return null;
  }
  return dir;
}
app.setPath("userData", savedDataFolder() ?? DEFAULT_DATA_DIR);

// Files copied when the data folder moves. The old copies are left in place as a backup.
const DATA_FILES = ["vault.json", "accounts.json", "settings.json", "pending-launch-options.json"];

// Copies Nyx's data to target, saves target as the data folder, and restarts. Every step is
// synchronous, so no timer can write to the old folder in the middle of the copy. Refuses a target
// that already holds Nyx data, so an existing vault is never overwritten.
function moveDataFolder(target) {
  const from = path.resolve(app.getPath("userData"));
  const to = path.resolve(target);
  if (!path.isAbsolute(to)) throw new Error("Choose a full folder path.");
  if (to === from) throw new Error("That is already the data folder.");
  const inside = path.relative(from, to);
  if (inside && !inside.startsWith("..") && !path.isAbsolute(inside)) {
    throw new Error("Choose a folder outside the current data folder.");
  }
  fs.mkdirSync(to, { recursive: true });
  if (DATA_FILES.some((name) => fs.existsSync(path.join(to, name))) || fs.existsSync(path.join(to, "cs2-configs"))) {
    throw new Error("That folder already holds Nyx data. Choose an empty folder.");
  }
  // Probe the folder before copying anything: a read-only folder fails here, not halfway through.
  const probe = path.join(to, `.nyx-write-test-${process.pid}`);
  fs.writeFileSync(probe, "");
  fs.rmSync(probe, { force: true });

  for (const name of DATA_FILES) {
    const source = path.join(from, name);
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(to, name));
  }
  const configs = path.join(from, "cs2-configs");
  if (fs.existsSync(configs)) fs.cpSync(configs, path.join(to, "cs2-configs"), { recursive: true });

  writeFileAtomic(DATA_LOCATION_FILE, JSON.stringify({ dir: to }, null, 2));
  app.relaunch();
  app.exit(0);
}

// Only one Nyx runs at a time. The lock is scoped to userData, so it must be taken after the
// line above. A second launch (for example from a shortcut) exits at once and brings the first
// window forward instead of opening another one.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
}
app.on("second-instance", () => focusMainWindow());

// Hardening for every window and session Nyx creates.
// Pages may use only Steam's own sites; no browser permission (camera, notifications, etc.)
// is granted; pop-ups are never opened.
const STEAM_HOSTS = ["steampowered.com", "steamcommunity.com"];
function isAllowedNavigation(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === "file:") return true;
  if (parsed.protocol !== "https:") return false;
  return STEAM_HOSTS.some((host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`));
}
function denyPermissions(ses) {
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
}
app.on("session-created", denyPermissions);
app.on("web-contents-created", (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, url) => {
    if (!isAllowedNavigation(url)) event.preventDefault();
  });
});

// The vault path depends on userData, which is only known once Electron is ready.
let tokenVaultInstance = null;
function tokenVault() {
  if (!tokenVaultInstance) {
    tokenVaultInstance = createTokenVault(path.join(app.getPath("userData"), "vault.json"), {
      available: windowsHello.available,
      enroll: windowsHello.enroll,
      sign: windowsHello.sign,
      remove: windowsHello.remove,
    });
  }
  return tokenVaultInstance;
}

const iconPath = path.join(__dirname, "..", "src", "assets", "logo.png");
// Windows taskbar icons come from a real .ico; a PNG is not reliably used and Electron's logo shows instead.
const windowIconPath = path.join(__dirname, "..", "src", "assets", "logo.ico");
const AUTO_REFRESH_MS = 30 * 60 * 1000;
const AUTO_REFRESH_FIRST_MS = 5 * 1000;
const ACTIVE_POLL_MS = 10 * 1000;
const COOLDOWN_CHECK_MS = 60 * 1000;
// Checked often so a queued save is written soon after Steam closes. Each check is one cheap
// tasklist call, and the check returns early when nothing is queued.
const LAUNCH_FLUSH_MS = 5 * 1000;

// Only parsed results are stored: no HTML, passwords, cookies, or tokens.
const storePath = () => path.join(app.getPath("userData"), "accounts.json");
const cs2StorePath = () => path.join(app.getPath("userData"), "cs2-configs");
const settingsPath = () => path.join(app.getPath("userData"), "settings.json");
const pendingLaunchPath = () => path.join(app.getPath("userData"), "pending-launch-options.json");

// Cooldown endings are announced only if they happen after this moment.
const sessionStartMs = Date.now();
// Keys ("accountId|expiresAt") of cooldown endings already handled this session.
const announcedEndings = new Set();

// Shows a Windows notification. Clicking it brings the main window forward.
function notify(title, body) {
  if (!Notification.isSupported()) return;
  // Without an explicit icon, Windows shows Electron's default logo in dev builds.
  const note = new Notification({ title, body, icon: iconPath });
  note.on("click", focusMainWindow);
  note.show();
}

// Brings the main window forward. Used by notification clicks and by a second launch of the app.
function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// Finds cooldowns that ended since the last check. The endings are tracked even when the
// setting is off, so enabling it later does not announce old endings.
function checkCooldownEndings() {
  const ended = findEndedCooldowns(loadAccounts(), {
    sessionStartMs,
    nowMs: Date.now(),
    announced: announcedEndings,
  });
  if (!settingsStore.loadSettings(settingsPath()).notifyCooldownEnd) return;
  for (const account of ended) {
    notify("Cooldown ended", `${account.name || account.steamId64} can queue for matchmaking again.`);
  }
}

// Reason last announced per account id. A failure is announced once; it is announced again
// only after a successful read or when the reason changes.
const announcedFailures = new Map();

// Announces a failed read, when the user has asked for that. The reason never contains secrets.
function reportCheckFailure(accountId, label, reason) {
  const text = String(reason).slice(0, 160);
  if (announcedFailures.get(accountId) === text) return;
  announcedFailures.set(accountId, text);
  if (!settingsStore.loadSettings(settingsPath()).notifyCheckFailed) return;
  notify("Cooldown check failed", `${label}: ${text}`);
}

// Whether Steam has CS2 settings for the account on this PC, plus the stored backups.
async function cs2Summary(account) {
  const steamRoot = await steamClient.steamDir().catch(() => null);
  const available = Boolean(steamRoot) && fs.existsSync(cs2Config.sourceDirFor(steamRoot, account.steamId64));
  return { available, snapshots: cs2Config.listSnapshots(cs2StorePath(), account.steamId64) };
}

// Copies an unreadable accounts.json aside. The copy is made before the next save can replace
// the file with an empty list, so the account data is never lost silently.
function backupCorruptAccounts() {
  try {
    fs.copyFileSync(storePath(), `${storePath()}.corrupt`);
    console.error("[accounts] accounts.json could not be read; a copy was kept as accounts.json.corrupt");
  } catch {
    // No file to copy (first run) or the copy failed; nothing else to do here.
  }
}

function loadAccounts() {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(storePath(), "utf8"));
  } catch (error) {
    // A missing file is a first run; anything else is unreadable.
    if (error.code !== "ENOENT") backupCorruptAccounts();
    return [];
  }
  if (!Array.isArray(parsed)) {
    backupCorruptAccounts();
    return [];
  }
  // Accounts saved before notes existed have no field; give them an empty one.
  for (const account of parsed) {
    if (typeof account.notes !== "string") account.notes = "";
    // Competitive is Unlocked or Locked; accounts with no flag yet default to Locked.
    account.competitiveUnlocked = account.competitiveUnlocked === true;
    if (!account.competitiveMatch || typeof account.competitiveMatch !== "object") {
      account.competitiveMatch = null;
    }
  }
  return parsed;
}

function saveAccounts(accounts) {
  writeFileAtomic(storePath(), JSON.stringify(accounts, null, 2));
}

// Accounts the user hid ({ steamId64, name }). Sync from Steam skips them until the user adds them again.
function hiddenSteamIds() {
  return settingsStore.loadSettings(settingsPath()).hiddenSteamIds;
}

// Takes an account off the hidden list, if it is there. Used when the user adds it on purpose.
function showSteamId(steamId64) {
  const hidden = hiddenSteamIds();
  if (!hidden.some((item) => item.steamId64 === steamId64)) return;
  settingsStore.saveSettings(settingsPath(), {
    hiddenSteamIds: hidden.filter((item) => item.steamId64 !== steamId64),
  });
}

// Removes one account with its saved login, CS2 backups, and cookie session. Returns the remaining accounts.
// An account with a saved token can only be removed while the vault is open, so its encrypted
// refresh token is dropped with it and never left orphaned in the vault.
async function dropAccount(id) {
  const accounts = loadAccounts();
  const removed = accounts.find((item) => item.id === id);
  if (removed && removed.tokenSaved) {
    if (!tokenVault().isUnlocked()) {
      throw new Error("Unlock the vault before removing an account with a saved login.");
    }
    tokenVault().removeToken(removed.steamId64);
  }
  if (removed) {
    cs2Config.removeStore(cs2StorePath(), removed.steamId64);
    // Drops the account's Steam cookies from the app's session storage.
    await cooldownFetcher.forgetSession(removed.steamId64).catch(() => {});
  }
  const remaining = accounts.filter((item) => item.id !== id);
  saveAccounts(remaining);
  return remaining;
}

// Adds Steam's local view (persona name, login name, remembered flag) to each account.
// Steam data is read fresh each time; it is not stored.
async function viewAccounts(accounts) {
  let remembered = [];
  let activeId = null;
  try {
    remembered = await steamClient.listRememberedAccounts();
  } catch {
    remembered = [];
  }
  try {
    activeId = await steamClient.activeSteamId64();
  } catch {
    activeId = null;
  }
  // One vault read for the whole list (empty when locked).
  const vaultInfo = tokenVault().accountSummaries();
  return Promise.all(
    accounts.map(async (account) => {
      const steam = remembered.find((user) => user.steamId64 === account.steamId64) || null;
      const info = vaultInfo.get(account.steamId64) || null;
      return {
        ...account,
        // True when Steam is running and currently signed in as this account.
        steamSignedIn: activeId === account.steamId64,
        displayName: (steam && steam.personaName) || account.name || account.steamId64,
        steam: steam
          ? {
              accountName: steam.accountName,
              personaName: steam.personaName,
              rememberPassword: steam.rememberPassword,
            }
          : null,
        // True when a refresh token for this account is stored in the vault.
        loginSaved: account.tokenSaved === true,
        // The Steam login name saved with the login. Used when Steam does not list the account here.
        loginName: info ? info.accountName : null,
        // True when a password is stored in the vault. Accounts saved before passwords were
        // kept have none until Save login runs again.
        passwordSaved: info ? info.hasPassword : false,
      };
    }),
  );
}

async function respond(accounts) {
  return viewAccounts(accounts);
}

// PowerShell script that puts text on the clipboard with the Windows flags that keep it out of
// clipboard history (Win+V) and cloud clipboard sync. The text comes in on stdin, so it never
// touches the command line.
const SECURE_CLIPBOARD_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
$text = [Console]::In.ReadToEnd()
$data = New-Object System.Windows.Forms.DataObject
$data.SetText($text, [System.Windows.Forms.TextDataFormat]::UnicodeText)
$flags = @{ 'ExcludeClipboardContentFromMonitorProcessing' = [byte[]]@(0); 'CanIncludeInClipboardHistory' = [byte[]]@(0,0,0,0); 'CanUploadToCloudClipboard' = [byte[]]@(0,0,0,0) }
foreach ($name in $flags.Keys) { $data.SetData($name, (New-Object System.IO.MemoryStream (,[byte[]]$flags[$name]))) }
[System.Windows.Forms.Clipboard]::SetDataObject($data, $true, 10, 100)
`;

function writeSecureClipboard(text) {
  if (process.platform !== "win32") {
    clipboard.writeText(text);
    return Promise.resolve();
  }
  const encoded = Buffer.from(SECURE_CLIPBOARD_SCRIPT, "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    const child = execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", encoded],
      { windowsHide: true, timeout: 10000 },
      (error) => (error ? reject(new Error("Could not copy to the clipboard.")) : resolve()),
    );
    child.stdin.end(text, "utf8");
  });
}

function requireString(value, name, max = 200) {
  if (typeof value !== "string" || value.trim() === "" || value.length > max) {
    throw new Error(`${name} is required (max ${max} characters).`);
  }
  return value.trim();
}

function requireAccount(accounts, id) {
  const account = accounts.find((item) => item.id === id);
  if (!account) {
    throw new Error("Account not found.");
  }
  return account;
}

function validSteamId(steamId64) {
  if (!/^\d{17}$/.test(steamId64)) {
    throw new Error("SteamID64 must be 17 digits.");
  }
  return steamId64;
}

const NOTES_MAX = 1000;

function newAccount(steamId64, profile) {
  return {
    id: crypto.randomUUID(),
    name: (profile && profile.profileName) || steamId64,
    steamId64,
    avatarUrl: (profile && profile.avatarUrl) || null,
    // null means never checked: rendered as unknown, never as clear.
    cooldown: null,
    notes: "",
    // true (unlocked), false (locked), or null (not set). Set by hand, or to true when a
    // competitive match is found in the match history (competitiveMatch).
    competitiveUnlocked: false,
    competitiveMatch: null,
  };
}

const PROFILE_ATTEMPTS = 4;
const PROFILE_RETRY_MS = 1500;
// HTTP 429 means Steam wants a longer pause before the next request. The waits grow with
// each retry, and a Retry-After header from Steam takes precedence when it is longer.
const PROFILE_RATE_LIMIT_RETRY_MS = [5000, 15000, 30000];
// Pause between accounts, so a long sync does not send a burst of requests.
const PROFILE_SPACING_MS = 1500;

// Reads the public profile, retrying on transient failures. Each failed attempt is
// logged with its reason (SteamID only). A failed lookup keeps the previous name and avatar.
// report(text) receives a short note for the progress panel before each retry.
// status.reason is set to the last failure, so the caller can log why a lookup failed.
async function lookupProfile(steamId64, report = () => {}, status = {}) {
  for (let attempt = 1; attempt <= PROFILE_ATTEMPTS; attempt += 1) {
    let delayMs = PROFILE_RETRY_MS;
    let reason = "";
    try {
      const profile = await fetchProfileSummary(steamId64);
      if (profile) return profile;
      reason = "no profile data";
      status.rateLimited = false;
      console.warn(`[profile] ${steamId64}: attempt ${attempt} returned no profile data`);
    } catch (error) {
      console.warn(`[profile] ${steamId64}: attempt ${attempt} failed: ${error.message}`);
      const rateLimited = error.message.includes("HTTP 429");
      reason = rateLimited ? "Steam rate limit" : "request failed";
      status.reason = error.message;
      status.rateLimited = rateLimited;
      if (rateLimited) {
        const step = PROFILE_RATE_LIMIT_RETRY_MS[Math.min(attempt - 1, PROFILE_RATE_LIMIT_RETRY_MS.length - 1)];
        delayMs = Math.max(step, error.retryAfterMs || 0);
      }
    }
    if (attempt < PROFILE_ATTEMPTS) {
      report(`${reason}, retrying in ${delayMs / 1000} s (attempt ${attempt + 1} of ${PROFILE_ATTEMPTS})`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return null;
}

// Fetches the public profile of each account, one at a time, reporting each step to the
// progress panel. Returns how many accounts had their name or avatar updated.
// When Steam still rate-limits after an account's retries, the remaining accounts are not
// queried in this run: more requests only extend the limit. They keep their names and avatars.
async function refreshProfiles(accounts) {
  // With a Steam Web API key (needs the vault unlocked), one request covers every account.
  // If that fails, the public profile pages are used below.
  const apiKey = tokenVault().isUnlocked() ? tokenVault().getSteamApiKey() : null;
  if (apiKey && accounts.length > 0) {
    try {
      setRefreshProgress({ done: 0, currentName: null, phase: "Fetching profiles from the Steam Web API" });
      const found = await fetchSummariesViaWebApi(accounts.map((account) => account.steamId64), apiKey);
      let updatedByApi = 0;
      for (const account of accounts) {
        const label = account.name || account.steamId64;
        const profile = found.get(account.steamId64);
        if (profile && (profile.profileName || profile.avatarUrl)) {
          if (profile.profileName) account.name = profile.profileName;
          if (profile.avatarUrl) account.avatarUrl = profile.avatarUrl;
          updatedByApi += 1;
          addProgressLog(`${label}: profile updated`);
        } else {
          addProgressLog(`${label}: no profile data (Steam Web API), kept previous name and avatar`);
        }
      }
      setRefreshProgress({ done: accounts.length });
      console.info(`[profile] Web API refreshed ${updatedByApi} of ${accounts.length} accounts`);
      return updatedByApi;
    } catch (error) {
      console.warn(`[profile] Steam Web API failed: ${error.message}`);
      addProgressLog(`Steam Web API failed (${error.message}), using the public profile pages`);
    }
  }
  let updated = 0;
  for (const [index, account] of accounts.entries()) {
    const label = account.name || account.steamId64;
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, PROFILE_SPACING_MS));
    setRefreshProgress({ done: index, currentName: label, phase: `Fetching profile ${index + 1} of ${accounts.length}` });
    const status = {};
    const profile = await lookupProfile(account.steamId64, (note) => setProgressPhase(`${label}: ${note}`), status);
    // Count only profiles that supplied data; an empty profile does not update the account.
    if (profile && (profile.profileName || profile.avatarUrl)) {
      if (profile.profileName) account.name = profile.profileName;
      if (profile.avatarUrl) account.avatarUrl = profile.avatarUrl;
      updated += 1;
      addProgressLog(`${label}: profile updated`);
    } else {
      const why = status.reason ? ` (${status.reason})` : "";
      addProgressLog(`${label}: no profile data${why}, kept previous name and avatar`);
    }
    if (status.rateLimited) {
      const rest = accounts.length - index - 1;
      if (rest > 0) {
        addProgressLog(`Steam is rate limiting: skipped ${rest} more profile${rest === 1 ? "" : "s"} this run. Sync again later.`);
        setRefreshProgress({ done: accounts.length });
      }
      break;
    }
    setRefreshProgress({ done: index + 1 });
  }
  console.info(`[profile] refreshed ${updated} of ${accounts.length} accounts`);
  return updated;
}

// After a save on Steam, store the new name on the account and refresh the list at once.
// avatarUrl is the new picture from Steam's upload answer, or null when the picture did not change.
// No extra profile read is made: a read right after an upload is rate-limited by Steam.
function recordSavedProfile(id, personaName, avatarUrl) {
  updateAccount(id, (account) => {
    account.name = personaName;
    if (avatarUrl) account.avatarUrl = avatarUrl;
  });
  notifyRenderer();
}

// Loads, changes, and saves one account, so long fetches do not overwrite other edits.
function updateAccount(id, change) {
  const accounts = loadAccounts();
  change(requireAccount(accounts, id));
  saveAccounts(accounts);
}

// Records the parser result for an account. Missing data is stored as unknown.
function storePageResult(id, result) {
  updateAccount(id, (account) => {
    account.cooldown = {
      source: "steam-page",
      expiresAt: result.expiresAt,
      parsedStatus: result.status,
      reason: result.reason,
      checkedAt: new Date().toISOString(),
    };
  });
}

// Looks for a competitive match in the account's match history. The first match found sets
// competitiveUnlocked to true. Once it is true the check is skipped, so the extra page reads
// stop. Runs after a cooldown read, with the saved login already applied to the session.
async function checkCompetitiveMatches(account, label) {
  if (account.competitiveUnlocked === true) return;
  const found = await cooldownFetcher.readCompetitiveMatches(account.steamId64);
  if (!found.found) {
    if (found.reason) console.info(`[matches] ${account.steamId64}: ${found.reason}`);
    return;
  }
  updateAccount(account.id, (item) => {
    item.competitiveUnlocked = true;
    item.competitiveMatch = { checkedAt: new Date().toISOString(), tab: found.tab, count: found.count };
  });
  addProgressLog(`${label}: competitive match found on ${found.tab}, marked unlocked`);
}

// Puts a saved-login session into the account's partition. Returns null on success, or
// the reason it could not be used. Accounts without a saved login are left alone.
async function prepareSavedLogin(account) {
  if (!account.tokenSaved) return null;
  if (!tokenVault().isUnlocked()) return "Vault is locked. Unlock it to read this account.";
  const token = tokenVault().getToken(account.steamId64);
  if (!token) return "No saved login for this account. Save the login again.";
  try {
    const cookies = await steamAuth.webCookiesFor(token);
    await cooldownFetcher.applySteamCookies(account.steamId64, cookies);
    return null;
  } catch (error) {
    return `Saved login was rejected (${error instanceof Error ? error.message : String(error)}). Save the login again.`;
  }
}

// Profile edits need the saved login's web session. Throws the reason when it is not usable.
async function requireProfileLogin(account) {
  if (!account.tokenSaved) throw new Error("Save the login first. Profile edits use it.");
  const failure = await prepareSavedLogin(account);
  if (failure) throw new Error(failure);
}

// Reads one account: applies its saved login, then reads the matchmaking page. Accounts
// without a saved login cannot be read. Returns null when an automatic run should skip the
// account quietly (vault locked); a manual run gets the reason.
// step(text) reports each stage to the progress panel.
async function readAccountCooldown(account, manual, step = () => {}) {
  if (!account.tokenSaved) {
    return manual ? { status: "unknown", expiresAt: null, reason: "No saved login. Save the login first." } : null;
  }
  step("applying the saved login");
  const failure = await prepareSavedLogin(account);
  if (failure) {
    return manual ? { status: "unknown", expiresAt: null, reason: failure } : null;
  }
  step("reading the matchmaking page");
  return cooldownFetcher.readCooldownPage(account.steamId64);
}

// One-line summary of a read for the progress log.
// Text and expiry time (ms, or null) of a read for the progress log. The renderer formats the time.
function describeResult(result) {
  if (result.status === "unknown") return { text: `unknown: ${result.reason}`.slice(0, 160), until: null };
  const until = result.expiresAt ? new Date(result.expiresAt).getTime() : NaN;
  return { text: result.status, until: Number.isFinite(until) ? until : null };
}

// Steam syncs and cooldown checks run one at a time, in the order they were requested.
let operationTail = Promise.resolve();
// The full cooldown check that is waiting or running, so extra clicks share it instead of queuing more.
let pendingRefreshAll = null;
const PROGRESS_LOG_LIMIT = 200;

function queueOperation(task) {
  const run = operationTail.then(task);
  operationTail = run.catch(() => {});
  return run;
}
// Progress of the running refresh or sync, shown in the dashboard. running=false when idle.
// phase is the current step; log holds the most recent step results.
let refreshProgress = { kind: "idle", running: false, done: 0, total: 0, currentName: null, phase: null, log: [] };

function setRefreshProgress(change) {
  refreshProgress = { ...refreshProgress, ...change };
  sendToWindows("cooldowns:progress", refreshProgress);
}

function setProgressPhase(phase) {
  setRefreshProgress({ phase });
}

// Adds a step result to the progress log, stamped with the time it happened. until is an optional expiry (ms).
function addProgressLog(text, until = null) {
  setRefreshProgress({ log: [...refreshProgress.log, { at: Date.now(), text, until }].slice(-PROGRESS_LOG_LIMIT) });
}

// Queues a cooldown check behind any Steam sync or check already running. Each run starts after the
// previous one finishes, so the auto timer, a manual click, and a sync never overlap.
function refreshCooldowns(onlyId = null) {
  if (!onlyId && pendingRefreshAll) return pendingRefreshAll;
  const run = queueOperation(() => runCooldownCheck(onlyId));
  if (!onlyId) {
    pendingRefreshAll = run;
    const clear = () => {
      if (pendingRefreshAll === run) pendingRefreshAll = null;
    };
    run.then(clear, clear);
  }
  return run;
}

// Reads the matchmaking page for every account with a saved login, one at a time.
async function runCooldownCheck(onlyId) {
  try {
    // Decide the work list first so the progress total is known up front.
    const targets = [];
    for (const account of loadAccounts()) {
      if (onlyId && account.id !== onlyId) continue;
      // Automatic runs skip accounts without a saved login; a manual check reports why.
      if (!account.tokenSaved && !onlyId) continue;
      targets.push(account);
    }
    setRefreshProgress({
      kind: "refresh",
      running: true,
      done: 0,
      total: targets.length,
      currentName: null,
      phase: targets.length ? "Starting" : "No accounts have a saved login",
      log: [],
    });

    for (const target of targets) {
      const account = loadAccounts().find((item) => item.id === target.id);
      if (!account) continue;
      const label = account.name || account.steamId64;
      setRefreshProgress({ currentName: label, phase: `Starting ${label}` });
      try {
        const result = await readAccountCooldown(account, Boolean(onlyId), (step) =>
          setProgressPhase(`${label}: ${step}`),
        );
        if (result) {
          storePageResult(account.id, result);
          const described = describeResult(result);
          addProgressLog(`${label}: ${described.text}`, described.until);
          if (result.status === "unknown") reportCheckFailure(account.id, label, result.reason);
          else announcedFailures.delete(account.id);
          try {
            await checkCompetitiveMatches(account, label);
          } catch (error) {
            console.info(`[matches] ${account.steamId64}: check failed: ${error instanceof Error ? error.message : error}`);
          }
        } else {
          addProgressLog(`${label}: skipped, vault is locked`);
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        storePageResult(account.id, {
          status: "unknown",
          expiresAt: null,
          reason: `Page read failed: ${reason}`,
        });
        addProgressLog(`${label}: read failed`);
        reportCheckFailure(account.id, label, `Page read failed: ${reason}`);
      }
      setRefreshProgress({ done: refreshProgress.done + 1 });
      notifyRenderer();
    }
  } finally {
    setRefreshProgress({ kind: "idle", running: false, currentName: null, phase: null });
    notifyRenderer();
  }
}

// Locks the vault: drops the key, cancels pending sign-ins and signups, closes the panel and
// CS2 window, and tells the renderer to show the unlock screen. Safe to call when already locked.
function lockVault(reason) {
  const wasUnlocked = tokenVault().isUnlocked();
  steamAuth.cancelAllPending();
  signupHelper.cancel();
  closeCs2();
  tokenVault().lock();
  loginDrafts.clear();
  pendingSignupLogin = null;
  pendingLogins.clear();
  clearIdleTimer();
  if (wasUnlocked) {
    console.info(`[vault] locked (${reason})`);
    sendToWindows("vault:locked", reason);
  }
  return tokenVault().status();
}

// Idle auto-lock. Any reported user input restarts the countdown; when it runs out, the
// vault locks. The timer only runs while the vault is unlocked.
const IDLE_LOCK_MS = 15 * 60 * 1000;
let idleTimer = null;

function clearIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
}

function noteActivity() {
  if (!tokenVault().isUnlocked()) return;
  clearIdleTimer();
  idleTimer = setTimeout(() => lockVault("idle"), IDLE_LOCK_MS);
}

function notifyRenderer() {
  respond(loadAccounts())
    .then((accounts) => sendToWindows("accounts:changed", accounts))
    .catch((error) => console.warn(`[notify] ${error.message}`));
}

// Sends a message to every open window (main and account panel). A window that is closing
// can still be listed while its web contents are already destroyed, so those are skipped.
function sendToWindows(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
    try {
      win.webContents.send(channel, payload);
    } catch (error) {
      console.warn(`[window] send ${channel} failed: ${error.message}`);
    }
  }
}

function registerIpc() {
  ipcMain.handle("accounts:list", async () => respond(loadAccounts()));
  // Lets a dashboard that mounts mid-refresh show the current progress.
  ipcMain.handle("cooldowns:progressState", async () => refreshProgress);

  // Accepts a SteamID64 or a steamcommunity.com/profiles/ link.

  // Adds every account Steam remembers on this machine that is not tracked yet,
  // then refreshes names and avatars for all accounts.
  // Waits in the queue behind a running cooldown check, if there is one.
  ipcMain.handle("accounts:importRemembered", async () =>
    queueOperation(async () => {
      setRefreshProgress({
        kind: "sync",
        running: true,
        done: 0,
        total: 0,
        currentName: null,
        phase: "Reading the accounts Steam remembers on this machine",
        log: [],
      });
      try {
        const accounts = loadAccounts();
        const remembered = await steamClient.listRememberedAccounts();
        addProgressLog(`Steam remembers ${remembered.length} account${remembered.length === 1 ? "" : "s"} on this machine`);
        const hidden = hiddenSteamIds();
        let skipped = 0;
        let namesFilled = false;
        for (const user of remembered) {
          const entry = hidden.find((item) => item.steamId64 === user.steamId64);
          if (entry) {
            // Hidden accounts hidden before names were kept get the name Steam reports.
            if (!entry.name && user.personaName) {
              entry.name = user.personaName;
              namesFilled = true;
            }
            skipped += 1;
            continue;
          }
          if (!accounts.some((item) => item.steamId64 === user.steamId64)) {
            const added = newAccount(user.steamId64, { profileName: user.personaName || user.accountName });
            accounts.push(added);
            addProgressLog(`Added ${added.name}`);
          }
        }
        if (namesFilled) settingsStore.saveSettings(settingsPath(), { hiddenSteamIds: hidden });
        if (skipped) addProgressLog(`Skipped ${skipped} hidden account${skipped === 1 ? "" : "s"}`);
        setRefreshProgress({ total: accounts.length });
        const updated = await refreshProfiles(accounts);
        setProgressPhase("Saving accounts");
        saveAccounts(accounts);
        addProgressLog(`Sync complete: ${updated} of ${accounts.length} profiles updated`);
        return respond(accounts);
      } finally {
        setRefreshProgress({ kind: "idle", running: false, done: 0, total: 0, currentName: null, phase: null });
        notifyRenderer();
      }
    }),
  );

  ipcMain.handle("accounts:remove", async (_event, id) => {
    const remaining = await dropAccount(id);
    // The removal may come from the panel window; the main window must drop the card too.
    notifyRenderer();
    return respond(remaining);
  });

  // Removes the account like Remove, and remembers its SteamID so sync from Steam does not add it back.
  ipcMain.handle("accounts:hide", async (_event, id) => {
    const account = requireAccount(loadAccounts(), requireString(id, "Account"));
    const remaining = await dropAccount(account.id);
    settingsStore.saveSettings(settingsPath(), {
      hiddenSteamIds: [
        ...hiddenSteamIds().filter((item) => item.steamId64 !== account.steamId64),
        { steamId64: account.steamId64, name: account.name || "", avatarUrl: account.avatarUrl || null },
      ],
    });
    notifyRenderer();
    return respond(remaining);
  });

  // Lets a hidden account be added by sync again. Returns the saved settings.
  ipcMain.handle("accounts:unhide", (_event, steamId64) => {
    const id = requireString(steamId64, "SteamID64", 20);
    if (!/^\d{17}$/.test(id)) throw new Error("Hidden accounts are identified by a 17-digit SteamID64.");
    return settingsStore.saveSettings(settingsPath(), {
      hiddenSteamIds: hiddenSteamIds().filter((item) => item.steamId64 !== id),
    });
  });

  // Hidden accounts saved before pictures were kept have no avatarUrl. Fetches their public profile
  // once, one at a time, and saves the picture. Returns the saved settings.
  // A run already in progress is shared, so opening the Accounts tab again does not start a second one.
  let hiddenPictureFill = null;
  async function fillHiddenPictures() {
    const missing = hiddenSteamIds().filter((item) => !item.avatarUrl);
    for (const [index, item] of missing.entries()) {
      if (index > 0) await new Promise((resolve) => setTimeout(resolve, PROFILE_SPACING_MS));
      const status = {};
      const profile = await lookupProfile(item.steamId64, () => {}, status);
      if (!profile || !profile.avatarUrl) {
        // Steam is rate-limiting: stop here, like a sync does, and try again on the next open.
        if (status.rateLimited) break;
        continue;
      }
      // Re-read the list: the account may have been shown again while the lookups ran.
      settingsStore.saveSettings(settingsPath(), {
        hiddenSteamIds: hiddenSteamIds().map((entry) =>
          entry.steamId64 === item.steamId64
            ? { ...entry, name: entry.name || profile.profileName || "", avatarUrl: profile.avatarUrl }
            : entry,
        ),
      });
    }
    return settingsStore.loadSettings(settingsPath());
  }
  ipcMain.handle("accounts:fillHiddenPictures", () => {
    if (!hiddenPictureFill) {
      hiddenPictureFill = fillHiddenPictures().finally(() => {
        hiddenPictureFill = null;
      });
    }
    return hiddenPictureFill;
  });

  // CS2 settings backups. Import copies from Steam's userdata folder into Nyx's own store.
  ipcMain.handle("cs2:list", async (_event, id) => {
    const account = requireAccount(loadAccounts(), requireString(id, "Account"));
    return cs2Summary(account);
  });

  ipcMain.handle("cs2:import", async (_event, id) => {
    const account = requireAccount(loadAccounts(), requireString(id, "Account"));
    const steamRoot = await steamClient.steamDir().catch(() => null);
    cs2Config.createSnapshot({ steamRoot, storeRoot: cs2StorePath(), steamId64: account.steamId64 });
    return cs2Summary(account);
  });

  ipcMain.handle("cs2:view", (_event, id, snapshotId) => {
    const account = requireAccount(loadAccounts(), requireString(id, "Account"));
    return cs2Config.readBindings(cs2StorePath(), account.steamId64, requireString(snapshotId, "Backup", 40));
  });

  // Editable settings (video and convars) of one backup.
  ipcMain.handle("cs2:settings", (_event, id, snapshotId) => {
    const account = requireAccount(loadAccounts(), requireString(id, "Account"));
    return cs2Config.readSettings(cs2StorePath(), account.steamId64, requireString(snapshotId, "Backup", 40));
  });

  // Saves edits as a new backup. Steam's files are not changed. Returns the new backup's ID.
  ipcMain.handle("cs2:saveSettings", async (_event, id, snapshotId, changes) => {
    const account = requireAccount(loadAccounts(), requireString(id, "Account"));
    const meta = cs2Config.saveSettings({
      storeRoot: cs2StorePath(),
      steamId64: account.steamId64,
      snapshotId: requireString(snapshotId, "Backup", 40),
      changes,
    });
    return { state: await cs2Summary(account), snapshotId: meta.id };
  });

  // Writes the edits into Steam's own CS2 files. Refused while Steam runs: a running client
  // can overwrite the files or upload its copy to Steam Cloud. Returns the backup made first.
  ipcMain.handle("cs2:applyToSteam", async (_event, id, changes) => {
    const account = requireAccount(loadAccounts(), requireString(id, "Account"));
    if (await steamClient.isSteamRunning()) {
      throw new Error("Close Steam first. A running Steam can overwrite these files or upload its own copy.");
    }
    const steamRoot = await steamClient.steamDir();
    const result = cs2Config.writeToSteam({
      steamRoot,
      storeRoot: cs2StorePath(),
      steamId64: account.steamId64,
      changes,
    });
    return { state: await cs2Summary(account), backupId: result.backupId, changedCount: result.changedCount };
  });

  // CS2 launch options as Steam stores them for this account. available is false when Steam
  // has no config for the account on this PC.
  ipcMain.handle("cs2:launchOptions", async (_event, id) => {
    const account = requireAccount(loadAccounts(), requireString(id, "Account"));
    const steamRoot = await steamClient.steamDir().catch(() => null);
    if (!steamRoot) return { available: false, value: "", reason: "Steam is not installed on this PC." };
    const file = launchOptions.localConfigPath(steamRoot, account.steamId64);
    const pending = pendingLaunch.pendingValue(pendingLaunch.loadQueue(pendingLaunchPath()), account.steamId64);
    if (!fs.existsSync(file)) {
      return {
        available: false,
        value: "",
        reason: "Steam has no config for this account on this PC. Sign in to it in Steam once.",
        pending,
      };
    }
    return {
      available: true,
      value: launchOptions.readLaunchOptions(fs.readFileSync(file, "utf8")),
      reason: null,
      pending,
    };
  });

  // Saves CS2 launch options into Steam's localconfig.vdf. While Steam runs, a running client
  // rewrites this file, so the save is queued and written once Steam closes (see
  // flushPendingLaunchOptions). Returns queued: true in that case. Otherwise the previous file is
  // copied to the backup folder first and written straight away.
  ipcMain.handle("cs2:setLaunchOptions", async (_event, id, value) => {
    const account = requireAccount(loadAccounts(), requireString(id, "Account"));
    if (typeof value !== "string") throw new Error("Launch options must be text.");
    if (await steamClient.isSteamRunning()) {
      const queue = pendingLaunch.queueSave(pendingLaunch.loadQueue(pendingLaunchPath()), account.steamId64, value);
      pendingLaunch.saveQueue(pendingLaunchPath(), queue);
      return { queued: true, value: pendingLaunch.pendingValue(queue, account.steamId64) };
    }
    const steamRoot = await steamClient.steamDir();
    const result = writeAccountLaunchOptions(account, value, steamRoot);
    if (result.status === "no-config") {
      throw new Error("Steam has no config for this account on this PC. Sign in to it in Steam once.");
    }
    // A direct save supersedes any older queued save for this account.
    const queue = pendingLaunch.loadQueue(pendingLaunchPath());
    if (pendingLaunch.pendingValue(queue, account.steamId64) !== null) {
      pendingLaunch.saveQueue(pendingLaunchPath(), pendingLaunch.dequeueSave(queue, account.steamId64));
    }
    return { queued: false, value: result.value };
  });

  // Drops a queued launch options save for this account, so it is not written when Steam closes.
  ipcMain.handle("cs2:cancelLaunchOptions", async (_event, id) => {
    const account = requireAccount(loadAccounts(), requireString(id, "Account"));
    const queue = pendingLaunch.loadQueue(pendingLaunchPath());
    pendingLaunch.saveQueue(pendingLaunchPath(), pendingLaunch.dequeueSave(queue, account.steamId64));
    return { ok: true };
  });

  ipcMain.handle("vault:status", async () => tokenVault().status());

  // Creates the vault. Returns the recovery code once; the renderer must show it and
  // must not keep it.
  ipcMain.handle("vault:setup", async (_event, password) => {
    const result = await tokenVault().setup(requireString(password, "Master password", 200));
    noteActivity();
    return { recoveryCode: result.recoveryCode, status: tokenVault().status() };
  });

  ipcMain.handle("vault:unlock", async (_event, password) => {
    await tokenVault().unlock(requireString(password, "Master password", 200));
    noteActivity();
    return tokenVault().status();
  });

  ipcMain.handle("vault:unlockRecovery", async (_event, code) => {
    await tokenVault().unlockWithRecovery(requireString(code, "Recovery code", 80));
    noteActivity();
    return tokenVault().status();
  });

  // Sets a new master password after a recovery-code unlock. Returns the new recovery code once.
  ipcMain.handle("vault:resetPassword", async (_event, password) => {
    const result = await tokenVault().resetMasterPassword(requireString(password, "Master password", 200));
    noteActivity();
    return { recoveryCode: result.recoveryCode, status: tokenVault().status() };
  });

  // Windows Hello: enable and disable need the vault unlocked. The unlock signs with the Hello key.
  ipcMain.handle("vault:unlockHello", async () => {
    await tokenVault().unlockWithHello();
    noteActivity();
    return tokenVault().status();
  });

  // Lock-screen setup: the master password unlocks the vault and Hello is added in one step.
  ipcMain.handle("vault:helloSetup", async (_event, password) => {
    await tokenVault().enableHelloWithPassword(requireString(password, "Master password", 200));
    noteActivity();
    return tokenVault().status();
  });

  // Whether this PC supports Windows Hello. Never prompts.
  ipcMain.handle("vault:helloAvailable", async () => tokenVault().helloAvailable());

  ipcMain.handle("vault:helloEnable", async () => {
    await tokenVault().enableHello();
    noteActivity();
    return tokenVault().status();
  });

  ipcMain.handle("vault:helloDisable", async () => {
    await tokenVault().disableHello();
    noteActivity();
    return tokenVault().status();
  });

  ipcMain.handle("vault:lock", async () => lockVault("manual"));

  // Clipboard access goes through the main process. The renderer's navigator.clipboard is
  // blocked by denyPermissions. Copies are kept out of Windows clipboard history (Win+V) and cloud sync.
  ipcMain.handle("clipboard:write", async (_event, text) => {
    if (typeof text !== "string" || text.length > 4096) throw new Error("Clipboard text is invalid.");
    await writeSecureClipboard(text);
  });
  ipcMain.handle("clipboard:clear", () => clipboard.clear());
  ipcMain.handle("clipboard:read", () => clipboard.readText());

  // The renderer reports user input so the idle timer can tell the app is in use.
  ipcMain.handle("vault:activity", () => {
    noteActivity();
    return true;
  });

  // Starts a Steam sign-in for one account. The password is used once and dropped.
  // accountId is optional: without it, the sign-in adds the account it belongs to.
  ipcMain.handle("login:start", async (_event, input) => {
    if (!tokenVault().isUnlocked()) throw new Error("Unlock the vault before saving a login.");
    if (input && input.accountId) requireAccount(loadAccounts(), requireString(input.accountId, "Account"));
    const accountName = requireString(input && input.accountName, "Steam account name", 100);
    const password = requireString(input && input.password, "Password", 200);
    const since = Date.now() - signupHelper.STEAM_CODE_LOOKBACK_MS;
    const start = await steamAuth.startLogin(accountName, password);
    // Kept in memory until login:finish saves it to the vault with the token.
    pendingLogins.set(start.pendingId, { accountName, password });
    // When Steam emails a code and a mailbox is saved, the code is read from it here.
    const fromMail = await signupHelper.submitEmailCodeIfNeeded(start, tokenVault().getMailSettings(), since);
    return { ...start, ...fromMail };
  });

  ipcMain.handle("login:code", async (_event, input) => {
    const code = requireString(input && input.code, "Steam Guard code", 20);
    await steamAuth.submitCode(requireString(input && input.pendingId, "Sign-in"), code);
    return { ok: true };
  });

  // Waits for the sign-in to finish, then saves the refresh token in the vault.
  // With an accountId, the login must belong to that account. Without one, the login's
  // account is added (or, if already tracked, updated) using the SteamID64 Steam returned.
  ipcMain.handle("login:finish", async (_event, input) => {
    const accountId = input && input.accountId ? requireString(input.accountId, "Account") : null;
    if (accountId) requireAccount(loadAccounts(), accountId);
    const pendingId = requireString(input && input.pendingId, "Sign-in");
    const result = await steamAuth.finishLogin(pendingId);
    // The login typed for this sign-in, or the one generated by signup for its sign-in.
    const login = takePendingLogin(pendingId);
    const password = login ? login.password : null;
    const loginName = login ? login.accountName : null;
    if (!tokenVault().isUnlocked()) {
      throw new Error("Vault was locked during sign-in. Unlock it and try again.");
    }
    // Reload after the wait: the store may have changed while Steam Guard was pending.
    const accounts = loadAccounts();
    let message = "Login saved for this account.";
    let targetId = accountId;
    if (accountId) {
      const account = requireAccount(accounts, accountId);
      if (result.steamId64 !== account.steamId64) {
        throw new Error("That login belongs to a different Steam account. Nothing was saved.");
      }
    } else {
      const existing = accounts.find((item) => item.steamId64 === result.steamId64);
      if (existing) {
        targetId = existing.id;
      } else {
        const created = newAccount(result.steamId64, await lookupProfile(result.steamId64));
        // Signing in to a new account on purpose adds it, so it leaves the hidden list.
        showSteamId(result.steamId64);
        accounts.push(created);
        saveAccounts(accounts);
        // Only accounts created by signup get the saved launch options automatically.
        if (pendingSignupLogin && pendingSignupLogin.pendingId === input.pendingId) {
          queueNewAccountLaunchOptions(created.steamId64);
        }
        targetId = created.id;
        message = "Account added and login saved.";
      }
    }
    tokenVault().saveToken(result.steamId64, result.refreshToken, password, loginName);
    // Credentials of the signup this sign-in completes, if it is one.
    const signupLogin =
      !accountId && pendingSignupLogin && pendingSignupLogin.pendingId === input.pendingId ? pendingSignupLogin : null;
    // A manual save from the panel replaces the draft. A sign-in from the signup flow fills
    // the new account's panel with the generated login.
    if (accountId) {
      loginDrafts.delete(accountId);
    } else if (pendingSignupLogin && pendingSignupLogin.pendingId === input.pendingId) {
      loginDrafts.set(targetId, pendingSignupLogin);
      pendingSignupLogin = null;
    }
    updateAccount(targetId, (item) => {
      item.tokenSaved = true;
    });
    // A new signup account gets the free CS2 license so it can play. The request waits for a Steam
    // Guard email (up to 90 s), so it runs in the background. Its outcome is sent as a notice.
    if (signupLogin) {
      requestSignupLicense(signupLogin, result.steamId64)
        .then((note) => sendToWindows("app:notice", note))
        .catch((error) => console.warn(`[license] ${error.message}`));
    }
    // Read the account's cooldown in the background, as "Check now" does. The page read can take
    // a minute or more, so the sign-in does not wait for it. The result arrives through the
    // progress banner and accounts:changed. A read failure is stored on the account by
    // refreshCooldowns and never fails the saved login.
    refreshCooldowns(targetId).catch(() => {});
    return { message, accounts: await respond(loadAccounts()) };
  });

  // Reads the Personal Game Data page for one account (manual check).
  ipcMain.handle("accounts:refreshOne", async (_event, id) => {
    requireAccount(loadAccounts(), id);
    await refreshCooldowns(id);
    return respond(loadAccounts());
  });

  // Reads the page for every account that has a saved login.
  ipcMain.handle("accounts:refreshAll", async () => {
    await refreshCooldowns();
    return respond(loadAccounts());
  });

  // Manual fallback: the renderer sends an absolute UTC ISO string.

  // Free-text notes for one account. Empty text clears them. Stored in accounts.json only.
  ipcMain.handle("accounts:setNotes", async (_event, id, text) => {
    const accounts = loadAccounts();
    const account = requireAccount(accounts, id);
    if (typeof text !== "string" || text.length > NOTES_MAX) {
      throw new Error(`Notes must be ${NOTES_MAX} characters or fewer.`);
    }
    account.notes = text.trim();
    saveAccounts(accounts);
    return respond(accounts);
  });

  // Manual competitive flag: true (unlocked) or false (locked).
  ipcMain.handle("accounts:setCompetitive", async (_event, id, unlocked) => {
    if (unlocked !== true && unlocked !== false) {
      throw new Error("Competitive status must be unlocked or locked.");
    }
    const accounts = loadAccounts();
    const account = requireAccount(accounts, id);
    account.competitiveUnlocked = unlocked;
    saveAccounts(accounts);
    return respond(accounts);
  });

  ipcMain.handle("accounts:clearCooldown", async (_event, id) => {
    const accounts = loadAccounts();
    requireAccount(accounts, id).cooldown = null;
    saveAccounts(accounts);
    return respond(accounts);
  });

  // Steam profile editor (Personalize). Each call applies the account's saved login first.
  ipcMain.handle("profile:get", async (_event, id) => {
    const account = requireAccount(loadAccounts(), requireString(id, "Account"));
    await requireProfileLogin(account);
    return profileEditor.getProfile(account.steamId64);
  });

  // Opens a picture file and returns it as a data URL so the renderer can crop it. The original
  // is not sent to Steam; the cropped square is. Checked before the bytes are read, so a huge
  // file is refused without loading it.
  ipcMain.handle("profile:pickAvatar", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Choose a profile picture",
      properties: ["openFile"],
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif"] }],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    const filePath = result.filePaths[0];
    const size = (await fs.promises.stat(filePath)).size;
    if (size > profileForm.AVATAR_SOURCE_MAX_BYTES) throw new Error("That picture is too large. Choose a smaller file.");
    const picture = profileForm.prepareSource(await fs.promises.readFile(filePath));
    return {
      name: path.basename(filePath),
      dataUrl: `data:${picture.mime};base64,${picture.buffer.toString("base64")}`,
    };
  });

  ipcMain.handle("profile:save", async (_event, id, input) => {
    const account = requireAccount(loadAccounts(), requireString(id, "Account"));
    await requireProfileLogin(account);
    const values = profileForm.cleanProfileInput(input);
    const avatar = input && input.avatarDataUrl ? profileForm.avatarFromDataUrl(input.avatarDataUrl) : null;
    try {
      const saved = await profileEditor.saveProfile(account.steamId64, values, avatar);
      recordSavedProfile(account.id, values.personaName, saved.avatarUrl);
      return { message: saved.message };
    } catch (error) {
      if (error && error.textSaved) recordSavedProfile(account.id, values.personaName, null);
      throw error;
    }
  });

  ipcMain.handle("profile:clearNameHistory", async (_event, id) => {
    const account = requireAccount(loadAccounts(), requireString(id, "Account"));
    await requireProfileLogin(account);
    return profileEditor.clearNameHistory(account.steamId64);
  });

  // Applies a nickname, summary (only when input.summary is a string), and/or picture to several
  // accounts, one after another. Real name is always kept; the summary is kept unless set. Returns
  // one result per account. A failure on one account does not stop the others.
  ipcMain.handle("profile:applyToAccounts", async (_event, ids, input) => {
    if (!Array.isArray(ids) || ids.length === 0) throw new Error("Choose at least one account.");
    if (ids.length > 50) throw new Error("Choose 50 accounts or fewer at a time.");
    const setSummary = Boolean(input) && typeof input.summary === "string";
    const cleaned = profileForm.cleanProfileInput({
      personaName: input && input.personaName,
      realName: "",
      summary: setSummary ? input.summary : "",
    });
    const { personaName } = cleaned;
    const values = setSummary ? { personaName, summary: cleaned.summary } : { personaName };
    const avatar = input && input.avatarDataUrl ? profileForm.avatarFromDataUrl(input.avatarDataUrl) : null;
    const accounts = loadAccounts();
    const results = [];
    const uniqueIds = [...new Set(ids)];
    for (const [index, id] of uniqueIds.entries()) {
      const account = accounts.find((item) => item.id === id);
      if (!account) {
        results.push({ id, name: id, ok: false, message: "Account not found." });
        continue;
      }
      // Pause between accounts, like a sync, so a batch does not send a burst of requests.
      if (index > 0) await new Promise((resolve) => setTimeout(resolve, PROFILE_SPACING_MS));
      try {
        await requireProfileLogin(account);
        const saved = await profileEditor.saveProfile(account.steamId64, values, avatar);
        recordSavedProfile(id, personaName, saved.avatarUrl);
        results.push({ id, name: personaName, ok: true, message: saved.message });
      } catch (error) {
        if (error && error.textSaved) recordSavedProfile(id, personaName, null);
        const message = error instanceof Error ? error.message : String(error);
        results.push({ id, name: account.name, ok: false, message });
        // Steam is rate-limiting: stop, and report the rest as not applied so they can be retried.
        if (message.includes("HTTP 429")) {
          for (const skippedId of uniqueIds.slice(index + 1)) {
            const skipped = accounts.find((item) => item.id === skippedId);
            results.push({
              id: skippedId,
              name: skipped ? skipped.name : skippedId,
              ok: false,
              message: "Not applied: Steam rate limit. Try again later.",
            });
          }
          break;
        }
      }
    }
    return results;
  });

  ipcMain.handle("steam:signIn", async (_event, steamId64) => {
    const message = await steamClient.signInAccount(validSteamId(steamId64));
    return { message };
  });

  // Assisted signup: opens Steam's join page with the user's email and mailbox settings.
  // Returns the generated username and password once, for the user to record.
  ipcMain.handle("signup:open", async (_event, input) => {
    if (!tokenVault().isUnlocked()) throw new Error("Unlock the vault before creating an account.");
    // With no password typed, use the saved mailbox password, but only for the same mailbox.
    const mail = { ...((input && input.mail) || {}) };
    if (!mail.password) {
      const saved = tokenVault().getMailSettings();
      if (saved && saved.host === mail.host && saved.user === mail.user) mail.password = saved.password;
    }
    return signupHelper.open({ ...input, mail });
  });

  // Saved mailbox settings for the signup watcher. The password is never sent to the renderer.
  ipcMain.handle("mail:get", async () => {
    if (!tokenVault().isUnlocked()) return null;
    const saved = tokenVault().getMailSettings();
    return saved ? { email: saved.email, host: saved.host, port: saved.port, user: saved.user } : null;
  });

  ipcMain.handle("mail:save", async (_event, input) => {
    if (!tokenVault().isUnlocked()) throw new Error("Unlock the vault before saving mail settings.");
    const email = signupUtils.validEmail(input && input.email);
    const mail = signupUtils.normalizeMailConfig(input && input.mail);
    tokenVault().saveMailSettings({ email, ...mail });
    return { ok: true };
  });

  ipcMain.handle("mail:clear", async () => {
    if (tokenVault().isUnlocked()) tokenVault().removeMailSettings();
    return { ok: true };
  });

  // Steam Web API key for profile sync. Only whether one is saved is sent to the renderer.
  // Null means the vault is locked, so the state is not known.
  ipcMain.handle("steamKey:status", async () => {
    if (!tokenVault().isUnlocked()) return null;
    return { saved: tokenVault().getSteamApiKey() !== null };
  });

  ipcMain.handle("steamKey:save", async (_event, input) => {
    if (!tokenVault().isUnlocked()) throw new Error("Unlock the vault before saving the Steam Web API key.");
    const key = String(input ?? "").trim();
    if (!/^[0-9a-fA-F]{32}$/.test(key)) {
      throw new Error("A Steam Web API key is 32 letters and digits. Get one at steamcommunity.com/dev/apikey.");
    }
    tokenVault().saveSteamApiKey(key.toUpperCase());
    return { saved: true };
  });

  ipcMain.handle("steamKey:clear", async () => {
    if (tokenVault().isUnlocked()) tokenVault().removeSteamApiKey();
    return { saved: false };
  });

  // Newest Steam Guard code in the saved mailbox, from the last 15 minutes. Read on demand only.
  ipcMain.handle("mail:guardCode", async () => {
    if (!tokenVault().isUnlocked()) throw new Error("Unlock the vault first.");
    const mail = tokenVault().getMailSettings();
    if (!mail) throw new Error("No mailbox saved. Save it in the Add card's Create tab first.");
    const code = await signupHelper.latestGuardCode(mail, 15 * 60 * 1000);
    return code
      ? { code, note: "Newest Steam Guard code from the last 15 minutes. Check it is for the right sign-in." }
      : { code: null, note: "No Steam Guard email from the last 15 minutes." };
  });

  // Every Steam Guard code in the saved mailbox from the last 24 hours, newest first, with the
  // time each email arrived. Read on demand from the mailbox; nothing is kept.
  ipcMain.handle("mail:recentCodes", async () => {
    if (!tokenVault().isUnlocked()) throw new Error("Unlock the vault first.");
    const mail = tokenVault().getMailSettings();
    if (!mail) throw new Error("No mailbox saved. Save it in the Add card's Create tab first.");
    const codes = await signupHelper.recentGuardCodes(mail, 24 * 60 * 60 * 1000);
    return { codes, checkedAt: Date.now() };
  });

  // The stored password for an account, sent only when the user asks to see it.
  ipcMain.handle("accounts:password", async (_event, id) => {
    if (!tokenVault().isUnlocked()) throw new Error("Unlock the vault first.");
    const account = requireAccount(loadAccounts(), requireString(id, "Account"));
    const password = tokenVault().getPassword(account.steamId64);
    if (password === null) throw new Error("No password is stored for this account. Save login with its password.");
    return { password };
  });

  // Login details to fill into an account's Saved login section, or null.
  ipcMain.handle("accounts:loginDraft", async (_event, id) => {
    if (!tokenVault().isUnlocked()) return null;
    const draft = loginDrafts.get(id);
    return draft ? { accountName: draft.accountName, password: draft.password } : null;
  });

  ipcMain.handle("signup:status", async () => signupHelper.status());

  // Starts the sign-in for the account the user created. The generated password is used
  // here in the main process and never sent back to the renderer.
  // The username and password come from the signup card, where the user may have edited them.
  ipcMain.handle("signup:complete", async (_event, input) => {
    if (!tokenVault().isUnlocked()) throw new Error("Unlock the vault before saving a login.");
    const result = await signupHelper.complete(input);
    pendingSignupLogin = {
      pendingId: result.pendingId,
      accountName: String(input.username).trim(),
      password: String(input.password),
    };
    return result;
  });

  ipcMain.handle("signup:cancel", async () => {
    signupHelper.cancel();
    return { ok: true };
  });

  // User preferences (notifications). Only known boolean keys are accepted.
  ipcMain.handle("settings:get", () => settingsStore.loadSettings(settingsPath()));
  ipcMain.handle("settings:save", (_event, change) => {
    const before = settingsStore.loadSettings(settingsPath());
    const safe = {};
    for (const key of Object.keys(settingsStore.DEFAULTS)) {
      if (key === "launchOptionsText") {
        if (change && change[key] !== undefined) {
          if (!settingsStore.isLaunchOptionsText(change[key])) {
            throw new Error(`Launch options must be one line, ${settingsStore.LAUNCH_OPTIONS_MAX} characters or fewer.`);
          }
          safe[key] = change[key];
        }
      } else if (key === "uiScale") {
        if (change && change[key] !== undefined) safe[key] = settingsStore.normalizeUiScale(change[key]);
      } else if (key === "accentColor" || key === "backgroundColor") {
        if (change && change[key] !== undefined) {
          if (typeof change[key] !== "string" || !/^#[0-9a-fA-F]{6}$/.test(change[key])) {
            throw new Error("Color must be a hex value like #a78bfa.");
          }
          safe[key] = change[key].toLowerCase();
        }
      } else if (change && typeof change[key] === "boolean") {
        safe[key] = change[key];
      }
    }
    const saved = settingsStore.saveSettings(settingsPath(), safe);
    if (saved.uiScale !== before.uiScale) applyUiScale(saved.uiScale);
    if (saved.streamproof !== before.streamproof) {
      streamproof = saved.streamproof;
      applyStreamproof(mainWindow);
      applyStreamproof(cs2Window);
    }
    // Confirms when a notification type is switched on, so the user can see it works.
    const notifyKeys = Object.keys(settingsStore.DEFAULTS).filter((key) => key.startsWith("notify"));
    if (notifyKeys.some((key) => safe[key] === true && !before[key])) {
      notify("Notifications are now active", "Nyx will show a Windows notice for the alerts you have turned on.");
    }
    return saved;
  });

  ipcMain.handle("app:version", () => app.getVersion());

  // Data folder: where vault, accounts, settings, and CS2 snapshots live. Moving it restarts Nyx.
  ipcMain.handle("data:get", () => ({ dir: app.getPath("userData"), isDefault: path.resolve(app.getPath("userData")) === path.resolve(DEFAULT_DATA_DIR) }));
  ipcMain.handle("data:choose", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Choose a folder for Nyx data",
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
  });
  ipcMain.handle("data:move", (_event, target) => {
    moveDataFolder(requireString(target, "Folder", 1000));
    return { ok: true };
  });
  ipcMain.handle("data:open", async () => {
    const problem = await shell.openPath(app.getPath("userData"));
    if (problem) throw new Error(problem);
  });
  ipcMain.handle("update:status", async () => updater.getStatus());
  ipcMain.handle("update:download", async () => updater.download());
  ipcMain.handle("update:install", async () => {
    updater.install();
    return { ok: true };
  });
}

// Writes CS2 launch options for one account into Steam's localconfig.vdf. The caller checks that
// Steam is closed. Returns status "written", "unchanged", or "no-config" (Steam has no file for
// this account yet). Steam's previous file is copied to the backup folder before any write.
function writeAccountLaunchOptions(account, value, steamRoot) {
  const file = launchOptions.localConfigPath(steamRoot, account.steamId64);
  if (!fs.existsSync(file)) return { status: "no-config", value: "" };
  const original = fs.readFileSync(file, "utf8");
  if (launchOptions.readLaunchOptions(original) === value) return { status: "unchanged", value };
  const updated = launchOptions.writeLaunchOptions(original, value);
  const backupDir = path.join(cs2StorePath(), account.steamId64, "launch-backups");
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.writeFileSync(path.join(backupDir, `localconfig-${stamp}.vdf`), original, "utf8");
  const tmp = `${file}.nyx-tmp`;
  fs.writeFileSync(tmp, updated, "utf8");
  fs.renameSync(tmp, file);
  return { status: "written", value: launchOptions.readLaunchOptions(updated) };
}

// Queues the saved launch options for an account created by signup. The queue writes them once
// Steam is closed and Steam has a config for the account, and keeps retrying until then.
function queueNewAccountLaunchOptions(steamId64) {
  const settings = settingsStore.loadSettings(settingsPath());
  if (!settings.autoLaunchOptions || !settings.launchOptionsText) return;
  const queue = pendingLaunch.queueSave(pendingLaunch.loadQueue(pendingLaunchPath()), steamId64, settings.launchOptionsText);
  pendingLaunch.saveQueue(pendingLaunchPath(), queue);
}

// Writes the launch options queued while Steam was running, once Steam is closed. An entry is
// removed when its file is written or already matches; it stays queued when Steam has no config
// for the account yet, and is dropped when the account has been removed. Returns how many were written.
let launchFlushRunning = false;
async function flushPendingLaunchOptions() {
  if (launchFlushRunning) return 0;
  const queue = pendingLaunch.loadQueue(pendingLaunchPath());
  if (Object.keys(queue).length === 0) return 0;
  launchFlushRunning = true;
  // Entries finished in this pass, with the value that was written for each.
  const done = new Map();
  try {
    if (await steamClient.isSteamRunning().catch(() => true)) return 0;
    const steamRoot = await steamClient.steamDir().catch(() => null);
    if (!steamRoot) return 0;
    const accounts = loadAccounts();
    let written = 0;
    for (const [steamId64, entry] of Object.entries(queue)) {
      // Steam may have been reopened while this pass was running; stop writing if so.
      if (await steamClient.isSteamRunning().catch(() => true)) break;
      const account = accounts.find((item) => item.steamId64 === steamId64);
      if (!account) {
        done.set(steamId64, entry.value);
        continue;
      }
      try {
        const result = writeAccountLaunchOptions(account, entry.value, steamRoot);
        if (result.status === "written" || result.status === "unchanged") {
          done.set(steamId64, entry.value);
          if (result.status === "written") {
            written += 1;
            // Open CS2 windows reload this account's launch options so they show the value Steam has.
            sendToWindows("cs2:launchChanged", account.steamId64);
          }
        }
      } catch (error) {
        console.warn(`[launch] queued save for ${steamId64} failed: ${error.message}`);
      }
    }
    // Re-read before saving, so a save queued during this pass is kept. Only an entry still holding
    // the value that was written is removed.
    let fresh = pendingLaunch.loadQueue(pendingLaunchPath());
    for (const [steamId64, value] of done) {
      if (pendingLaunch.pendingValue(fresh, steamId64) === value) fresh = pendingLaunch.dequeueSave(fresh, steamId64);
    }
    pendingLaunch.saveQueue(pendingLaunchPath(), fresh);
    return written;
  } finally {
    launchFlushRunning = false;
  }
}

// Requests the free CS2 license for an account created by the signup flow. The Steam Guard
// code is read from the saved mailbox, so without one the request is skipped. Returns a short
// note for the sign-in message. Skipped if Steam's client is signed in as this account, since a
// second login could disconnect it.
async function requestSignupLicense(login, steamId64) {
  const activeId = await steamClient.activeSteamId64().catch(() => null);
  if (activeId === steamId64) {
    return "CS2 license not requested: this account is signed in to the Steam client. Sign it out there and try again.";
  }
  const mail = tokenVault().getMailSettings();
  if (!mail) {
    return "CS2 license not requested: save the mailbox login so the Steam Guard code can be read.";
  }
  const since = Date.now() - signupHelper.STEAM_CODE_LOOKBACK_MS;
  const requestCs2License = createFreeLicenseRequester({ SteamUser });
  try {
    const outcome = await requestCs2License({
      accountName: login.accountName,
      password: login.password,
      getGuardCode: () => signupHelper.waitForMailCode(mail, since),
    });
    return outcome.granted
      ? "CS2 license granted."
      : "Steam returned no new CS2 license (the account may already have one).";
  } catch (error) {
    return `CS2 license not granted: ${error.message}`;
  }
}

// Checks GitHub Releases for a newer build (packaged builds only). See updater.cjs.
const updater = createUpdater({
  autoUpdater,
  isPackaged: app.isPackaged,
  send: sendToWindows,
  log: console,
});

// Login details for each account's next Saved login, filled into its panel after a signup.
// Held in memory only: cleared on vault lock and never written to disk.
const loginDrafts = new Map();
// Credentials from the last completed signup, kept until its sign-in finishes (matched by
// pendingId), so the new account's panel can be filled in.
let pendingSignupLogin = null;
// Logins of sign-ins still waiting for Steam Guard, keyed by pendingId: { accountName, password }.
// Cleared on lock.
const pendingLogins = new Map();

// Returns and forgets the login for a sign-in. Signup sign-ins use the generated login.
// Returns { accountName, password } or null.
function takePendingLogin(pendingId) {
  const typed = pendingLogins.get(pendingId);
  pendingLogins.delete(pendingId);
  if (typed !== undefined) return typed;
  if (pendingSignupLogin && pendingSignupLogin.pendingId === pendingId) {
    return { accountName: pendingSignupLogin.accountName, password: pendingSignupLogin.password };
  }
  return null;
}

const indexPath = path.join(__dirname, "..", "dist", "renderer", "index.html");
// Dashboard size at 100% interface scale. Scaled by settings.uiScale (see scaled()).
const MAIN_WIDTH = 1100;
// Preferred height of the main window. Clamped to the primary display's work area (see mainHeight).
const MAIN_HEIGHT = 1000;
// Length of the fade-out when a window closes.
const EXIT_FADE_MS = 150;

// Fixed-size, frameless, opaque windows. The renderer draws its own title bar and
// background, and wipes itself in and out (see Frame in shared.tsx). The window stays
// hidden until the renderer asks for it with window:reveal.
// Opaque: a transparent window made Windows composite every frame against the desktop, which
// kept the GPU busy while the starfield animated. The background matches the app's dark base.
const LOCKED_WINDOW = {
  resizable: false,
  maximizable: false,
  fullscreenable: false,
  frame: false,
  transparent: false,
  backgroundColor: "#0b0d13",
  show: false,
  icon: process.platform === "win32" ? windowIconPath : iconPath,
};

// Sets the taskbar icon explicitly. The constructor's icon option alone left Electron's logo on
// the taskbar in dev runs, so the image is also set with setIcon after the window exists.
// The process-level app ID alone did not group the taskbar button under Nyx: the button kept the
// exe's name and icon ("Electron"). setAppDetails sets the ID and icon on each window itself.
function applyWindowIcon(win) {
  if (process.platform !== "win32" || !win || win.isDestroyed()) return;
  const icon = nativeImage.createFromPath(windowIconPath);
  if (icon.isEmpty()) {
    console.warn(`[window] could not load icon: ${windowIconPath}`);
    return;
  }
  win.setIcon(icon);
  win.setAppDetails({
    appId: APP_USER_MODEL_ID,
    appIconPath: windowIconPath,
    appIconIndex: 0,
    relaunchDisplayName: "Nyx",
  });
}

function webPreferences() {
  return {
    preload: path.join(__dirname, "preload.cjs"),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    // Keeps the wipe animations running when the window loses focus. Throttled animations
    // paused partway, and the exit fallback then closed the window early.
    backgroundThrottling: false,
  };
}

let mainWindow = null;

// Interface scale from settings.uiScale. Window sizes are multiplied by it, and the same factor is
// the Electron zoom factor of each Nyx window, so text and controls scale on top of Windows display scaling.
let uiScale = 1;
function scaled(px) {
  return Math.round(px * uiScale);
}

// Main window height: MAIN_HEIGHT, or the work area height when the screen is shorter.
function mainHeight() {
  return Math.min(scaled(MAIN_HEIGHT), screen.getPrimaryDisplay().workArea.height);
}

// The vault screens are a small window (BOX_WIDTH x BOX_HEIGHT). The main window grows to the
// dashboard size once the vault opens (setMainBoxed). The vault box is fixed; the dashboard can
// be resized by the user down to DASH_MIN_WIDTH x DASH_MIN_HEIGHT.
const BOX_WIDTH = 640;
const BOX_HEIGHT = 440;
const DASH_MIN_WIDTH = 820;
const DASH_MIN_HEIGHT = 480;

// The dashboard's last position and size as { x, y, width, height }. The vault box returns to it
// after unlock, and it is saved to settings (windowBounds) so the next launch restores it.
let dashBounds = null;
// True while the vault box is shown. Moves and resizes made in the box are not saved as the dashboard.
let mainBoxed = false;
let boundsSaveTimer = null;

// Sets the Electron zoom factor of a Nyx window to the interface scale.
function applyZoom(win) {
  if (!win || win.isDestroyed()) return;
  win.webContents.setZoomFactor(uiScale);
}

// Streamproof (settings.streamproof): excludes Nyx windows from screen capture and sharing.
let streamproof = false;
function applyStreamproof(win) {
  if (!win || win.isDestroyed()) return;
  win.setContentProtection(streamproof);
}

// Fits a rectangle inside a display's work area: shrinks it when it is larger, then moves it in.
function fitToArea(rect, area) {
  const width = Math.min(rect.width, area.width);
  const height = Math.min(rect.height, area.height);
  return {
    x: clamp(rect.x, area.x, area.x + area.width - width),
    y: clamp(rect.y, area.y, area.y + area.height - height),
    width,
    height,
  };
}

// The default dashboard placement: centred in the primary display's work area (above the taskbar).
function defaultDashBounds() {
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.min(scaled(MAIN_WIDTH), area.width);
  const height = mainHeight();
  return {
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + Math.round((area.height - height) / 2),
    width,
    height,
  };
}

// Writes the dashboard placement to settings. Called after a short pause so a drag saves once.
function scheduleBoundsSave() {
  clearTimeout(boundsSaveTimer);
  boundsSaveTimer = setTimeout(saveBoundsNow, 400);
}

function saveBoundsNow() {
  clearTimeout(boundsSaveTimer);
  boundsSaveTimer = null;
  if (!dashBounds) return;
  try {
    settingsStore.saveSettings(settingsPath(), { windowBounds: dashBounds });
  } catch (error) {
    console.error("Could not save the window position:", error.message);
  }
}

// Resizes the main window between the vault box and the dashboard. Entering the box keeps the
// dashboard's centre; leaving it puts the window back where the dashboard was.
// Only the main window is resized; the CS2 window is not affected.
function setMainBoxed(boxed) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const current = mainWindow.getBounds();
  // Remember the dashboard placement before the box takes over.
  if (boxed && !mainBoxed) dashBounds = current;
  mainBoxed = boxed;
  // The box is a fixed size, and Windows ignores setBounds while fullscreen, so leave fullscreen first.
  if (boxed && mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
  if (boxed && mainWindow.isMaximized()) mainWindow.unmaximize();
  const dash = dashBounds ?? defaultDashBounds();
  mainWindow.setMinimumSize(
    boxed ? scaled(BOX_WIDTH) : Math.min(scaled(DASH_MIN_WIDTH), screen.getPrimaryDisplay().workArea.width),
    boxed ? scaled(BOX_HEIGHT) : Math.min(scaled(DASH_MIN_HEIGHT), screen.getPrimaryDisplay().workArea.height),
  );
  mainWindow.setResizable(!boxed);
  if (boxed) {
    // The vault box always opens centred on the screen it is on, not on the dashboard's position.
    const area = screen.getDisplayMatching(current).workArea;
    const width = scaled(BOX_WIDTH);
    const height = scaled(BOX_HEIGHT);
    mainWindow.setBounds({
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + (area.height - height) / 2),
      width: Math.min(width, area.width),
      height: Math.min(height, area.height),
    });
  } else {
    mainWindow.setBounds(fitToArea(dash, screen.getDisplayMatching(dash).workArea));
  }
}

// Reads the saved dashboard placement. A saved rectangle is fitted to the display it is on now,
// so a missing monitor or a changed resolution still leaves the window on screen.
function restoredDashBounds(saved) {
  if (!saved) return defaultDashBounds();
  return fitToArea(saved, screen.getDisplayMatching(saved).workArea);
}

function createWindow() {
  const settings = settingsStore.loadSettings(settingsPath());
  uiScale = settings.uiScale;
  streamproof = settings.streamproof;
  dashBounds = restoredDashBounds(settings.windowBounds);
  mainWindow = new BrowserWindow({
    ...LOCKED_WINDOW,
    // The dashboard is resizable; setMainBoxed turns this off for the vault box.
    resizable: true,
    // Maximize (title bar button and double-click) and fullscreen (F11). Off for the vault box.
    maximizable: true,
    fullscreenable: true,
    minWidth: Math.min(scaled(DASH_MIN_WIDTH), screen.getPrimaryDisplay().workArea.width),
    minHeight: Math.min(scaled(DASH_MIN_HEIGHT), screen.getPrimaryDisplay().workArea.height),
    x: dashBounds.x,
    y: dashBounds.y,
    width: dashBounds.width,
    height: dashBounds.height,
    webPreferences: webPreferences(),
  });
  applyWindowIcon(mainWindow);
  applyZoom(mainWindow);
  applyStreamproof(mainWindow);
  // Keeps the renderer's maximize button in step with the window itself (title bar, Win+Up, or the OS).
  const notify = (channel, value) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, value);
  };
  mainWindow.on("maximize", () => notify("window:maximized", true));
  mainWindow.on("unmaximize", () => notify("window:maximized", false));
  mainWindow.webContents.once("did-finish-load", () => applyZoom(mainWindow));
  // Remember the placement when it is the dashboard (not the vault box), so it is restored after a lock and a restart.
  const trackDashboard = () => {
    // A maximized or fullscreen size is not the dashboard's own size, so it is not saved.
    if (mainBoxed || !mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMaximized() || mainWindow.isFullScreen()) return;
    dashBounds = { ...mainWindow.getBounds() };
    scheduleBoundsSave();
  };
  mainWindow.on("resize", trackDashboard);
  mainWindow.on("move", trackDashboard);
  // Closing fades the window out in the main process; the real close follows it.
  let closing = false;
  mainWindow.on("close", (event) => {
    if (closing) return;
    event.preventDefault();
    closing = true;
    saveBoundsNow();
    closeCs2();
    const win = mainWindow;
    fadeOut(win).then(() => {
      if (!win.isDestroyed()) win.close();
    });
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  mainWindow.loadFile(indexPath);
}

// Fades a window out over EXIT_FADE_MS, driven by the main process so it does not depend on
// the renderer presenting frames. Resolves when the fade is complete.
function fadeOut(win) {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) return resolve();
    const started = Date.now();
    const timer = setInterval(() => {
      if (win.isDestroyed()) {
        clearInterval(timer);
        return resolve();
      }
      const progress = Math.min(1, (Date.now() - started) / EXIT_FADE_MS);
      win.setOpacity(1 - progress);
      if (progress >= 1) {
        clearInterval(timer);
        resolve();
      }
    }, 16);
  });
}

// The CS2 settings are a separate popup window, centred on the main window and kept inside the
// screen's work area (above the taskbar). It does not follow the main window.
const CS2_WIDTH = 1100;
const CS2_HEIGHT = 640;
let cs2Window = null;
// True while the CS2 window is fading out, so it is not closed twice.
let cs2Closing = false;

const CS2_TABS = ["video", "crosshair", "mouse", "keybinds"];

function openCs2(accountId, tab = "video") {
  if (!mainWindow) return;
  if (cs2Window) {
    cs2Window.webContents.send("cs2:select", accountId);
    cs2Window.webContents.send("cs2:tab", tab);
    if (cs2Window.isMinimized()) cs2Window.restore();
    cs2Window.focus();
    return;
  }
  const bounds = mainWindow.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  const width = Math.min(scaled(CS2_WIDTH), area.width);
  const height = Math.min(scaled(CS2_HEIGHT), area.height);
  // Centred on the main window, then clamped so no edge leaves the work area.
  const x = clamp(bounds.x + Math.round((bounds.width - width) / 2), area.x, area.x + area.width - width);
  const y = clamp(bounds.y + Math.round((bounds.height - height) / 2), area.y, area.y + area.height - height);
  const win = new BrowserWindow({
    ...LOCKED_WINDOW,
    resizable: true,
    maximizable: false,
    minWidth: Math.min(scaled(880), width),
    minHeight: Math.min(scaled(480), height),
    x,
    y,
    width,
    height,
    webPreferences: webPreferences(),
  });
  cs2Window = win;
  applyWindowIcon(win);
  applyZoom(win);
  applyStreamproof(win);
  win.webContents.once("did-finish-load", () => applyZoom(win));
  win.on("closed", () => {
    cs2Window = null;
    cs2Closing = false;
  });
  win.loadFile(indexPath, { query: { cs2: accountId, tab } });
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(value, max));
}

function closeCs2() {
  const win = cs2Window;
  if (!win || win.isDestroyed() || cs2Closing) return;
  cs2Closing = true;
  fadeOut(win).then(() => {
    if (!win.isDestroyed()) win.close();
  });
}

// Changes the interface scale. Each Nyx window gets the new zoom; the main window and the CS2
// window are resized by the same ratio and keep their centre. Only Nyx's own windows are touched:
// the signup browser windows show Steam pages and keep their zoom.
function applyUiScale(next) {
  const previous = uiScale;
  if (next === previous) return;
  const ratio = next / previous;
  uiScale = next;
  if (dashBounds) {
    dashBounds = { ...dashBounds, width: Math.round(dashBounds.width * ratio), height: Math.round(dashBounds.height * ratio) };
    scheduleBoundsSave();
  }
  applyZoom(mainWindow);
  if (mainWindow && !mainWindow.isDestroyed()) setMainBoxed(mainBoxed);
  applyZoom(cs2Window);
  if (cs2Window && !cs2Window.isDestroyed()) {
    const bounds = cs2Window.getBounds();
    const area = screen.getDisplayMatching(bounds).workArea;
    const width = Math.min(Math.round(bounds.width * ratio), area.width);
    const height = Math.min(Math.round(bounds.height * ratio), area.height);
    cs2Window.setMinimumSize(Math.min(scaled(880), width), Math.min(scaled(480), height));
    cs2Window.setBounds({
      x: clamp(bounds.x + Math.round((bounds.width - width) / 2), area.x, area.x + area.width - width),
      y: clamp(bounds.y + Math.round((bounds.height - height) / 2), area.y, area.y + area.height - height),
      width,
      height,
    });
  }
}

// Title bar controls. The sender's window is the one that was clicked.
function registerWindowControls() {
  // Shows the window once its renderer has mounted, so the wipe-in starts on screen.
  ipcMain.handle("window:reveal", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) win.show();
  });
  // Shrinks the main window to the vault box, or grows it to dashboard size once the vault opens.
  ipcMain.handle("window:setMainBoxed", (_event, boxed) => {
    setMainBoxed(boxed === true);
  });
  // Moves the main window by an offset in pixels. Its move event places the attached windows.
  ipcMain.handle("window:moveGroup", (_event, dx, dy) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const bounds = mainWindow.getBounds();
    mainWindow.setPosition(Math.round(bounds.x + dx), Math.round(bounds.y + dy));
  });
  ipcMain.handle("window:minimize", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) win.minimize();
  });
  // Toggles maximize on the dashboard only. Resolves to the requested state.
  ipcMain.handle("window:toggleMaximize", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || win !== mainWindow || mainBoxed || win.isFullScreen()) return false;
    const next = !win.isMaximized();
    if (next) win.maximize();
    else win.unmaximize();
    return next;
  });
  // Toggles fullscreen on the dashboard only. Resolves to the requested state.
  ipcMain.handle("window:toggleFullscreen", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || win !== mainWindow || mainBoxed || !win.isFullScreenable()) return false;
    const next = !win.isFullScreen();
    win.setFullScreen(next);
    return next;
  });
  // Opens the CS2 window across the top for one account, or retargets it when already open.
  // tab is one of CS2_TABS; anything else opens the video tab.
  ipcMain.handle("cs2:open", (_event, id, tab) => {
    const account = requireAccount(loadAccounts(), requireString(id, "Account"));
    openCs2(account.id, CS2_TABS.includes(tab) ? tab : "video");
  });
  ipcMain.handle("window:close", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    // The CS2 window fades out itself; the main window plays its close animation in its close handler.
    if (win === cs2Window) closeCs2();
    else win.close();
  });
}

// Windows groups notifications under this id. It matches the installer's appId so
// notifications from the installed app and from `npm start` are attributed the same way.
const APP_USER_MODEL_ID = "local.steamaccounthelper";
app.setAppUserModelId(APP_USER_MODEL_ID);

// In dev (`npm start`) Windows has no installed shortcut for this AUMID, so toasts show
// "Electron" and its logo. Registering a display name and icon for the AUMID in HKCU fixes
// that. Packaged builds get the name and icon from the installer's Start menu shortcut.
function registerNotificationIdentity() {
  if (process.platform !== "win32" || app.isPackaged) return;
  const key = "HKCU\\Software\\Classes\\AppUserModelId\\local.steamaccounthelper";
  // IconUri must be an .ico; a PNG here is ignored by Windows.
  const icon = path.resolve(windowIconPath);
  try {
    execFileSync("reg", ["add", key, "/v", "DisplayName", "/t", "REG_SZ", "/d", "Nyx", "/f"], { windowsHide: true });
    execFileSync("reg", ["add", key, "/v", "IconUri", "/t", "REG_SZ", "/d", icon, "/f"], { windowsHide: true });
  } catch (error) {
    console.warn(`[notify] could not register notification identity: ${error.message}`);
  }
}
registerNotificationIdentity();

// Dev runs (`npm start`) run the stock electron.exe, so the taskbar shows Electron's logo.
// Windows takes the taskbar icon from a Start menu shortcut whose AUMID matches the app.
// This writes "Nyx (dev).lnk" with that AUMID and the Nyx icon, and removes the stray
// "Electron.lnk" only when it points at this project's dev electron.exe. The installed app's
// "Nyx.lnk" is never touched.
function ensureDevStartShortcuts() {
  if (process.platform !== "win32" || app.isPackaged || !process.env.APPDATA) return;
  const programs = path.join(process.env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs");
  if (!fs.existsSync(programs)) return;
  const devExe = path.resolve(process.execPath);
  const strayShortcut = path.join(programs, "Electron.lnk");
  const devShortcut = path.join(programs, "Nyx (dev).lnk");
  try {
    if (fs.existsSync(strayShortcut)) {
      const target = shell.readShortcutLink(strayShortcut).target;
      if (target && path.resolve(target).toLowerCase() === devExe.toLowerCase()) {
        fs.rmSync(strayShortcut, { force: true });
      }
    }
  } catch (error) {
    console.warn(`[shortcut] could not remove stray Electron.lnk: ${error.message}`);
  }
  try {
    shell.writeShortcutLink(devShortcut, fs.existsSync(devShortcut) ? "replace" : "create", {
      target: devExe,
      args: `"${app.getAppPath()}"`,
      cwd: app.getAppPath(),
      description: "Nyx (development run)",
      icon: path.resolve(windowIconPath),
      iconIndex: 0,
      appUserModelId: APP_USER_MODEL_ID,
    });
  } catch (error) {
    console.warn(`[shortcut] could not write Nyx (dev).lnk: ${error.message}`);
  }
}
ensureDevStartShortcuts();

app.whenReady().then(() => {
  // Removes the File / Edit / View / Window menu bar.
  Menu.setApplicationMenu(null);
  denyPermissions(session.defaultSession);
  registerIpc();
  registerWindowControls();
  createWindow();
  // Lock when the screen locks or the PC sleeps, not only on quit.
  powerMonitor.on("lock-screen", () => lockVault("screen locked"));
  powerMonitor.on("suspend", () => lockVault("suspend"));
  // Clears the Steam cookies that older versions left on disk for each account.
  cooldownFetcher
    .clearLegacySessions(loadAccounts().map((account) => account.steamId64))
    .catch((error) => console.warn(`[cooldowns] legacy session cleanup failed: ${error.message}`));
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
  // Automatic reads: shortly after launch, then every 30 minutes.
  setTimeout(() => refreshCooldowns().catch(() => {}), AUTO_REFRESH_FIRST_MS);
  // Pushes an update when Steam's active account changes (e.g. after Sign in or a manual login).
  let lastActiveId = undefined;
  setInterval(async () => {
    const activeId = await steamClient.activeSteamId64().catch(() => null);
    if (activeId !== lastActiveId) {
      lastActiveId = activeId;
      notifyRenderer();
    }
  }, ACTIVE_POLL_MS);
  setInterval(() => refreshCooldowns().catch(() => {}), AUTO_REFRESH_MS);
  setInterval(checkCooldownEndings, COOLDOWN_CHECK_MS);
  setInterval(() => flushPendingLaunchOptions().catch(() => {}), LAUNCH_FLUSH_MS);
  updater.start();
});

app.on("window-all-closed", () => {
  app.quit();
});

// Wipes the vault key and any unfinished sign-in when the app exits.
app.on("before-quit", () => {
  steamAuth.cancelAllPending();
  if (tokenVaultInstance) tokenVaultInstance.lock();
});
