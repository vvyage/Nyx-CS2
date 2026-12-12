// Reads each account's "Personal Game Data" CS2 matchmaking page through a
// per-account Electron session. Before each read, main.cjs applies the account's saved
// login cookies to that session (applySteamCookies). Nothing secret is written to
// accounts.json or logged.
//
// The sessions are in-memory only (no "persist:" prefix), so Steam cookies are never left
// on disk between runs. The saved login is re-applied from the vault before every read.

const { BrowserWindow, app, session } = require("electron");
const { parseCompetitiveCooldown, parseCompetitiveMatches } = require("./steam-gcpd.cjs");

const COMMUNITY = "https://steamcommunity.com";
const PAGE_TIMEOUT_MS = 30_000;
const RETRY_DELAY_MS = 3_000;
// The parser only reads the HTML, so these requests are cancelled to make page loads faster.
const BLOCKED_RESOURCE_TYPES = new Set(["image", "font", "media"]);

function partitionFor(steamId64) {
  return `acct-${steamId64}`;
}

// Partition name used before sessions were kept in memory. Cleared once at startup.
function legacyPartitionFor(steamId64) {
  return `persist:acct-${steamId64}`;
}

// Steam moved the cooldown table between tabs for some accounts, so the tab is a parameter.
function gcpdUrl(steamId64, tab = "matchmaking") {
  return `${COMMUNITY}/profiles/${steamId64}/gcpd/730/?tab=${tab}`;
}

const configuredPartitions = new Set();

// Returns the account's session with a plain Chrome user agent, since the default Electron
// agent can be refused by Steam's login page. The first call also cancels heavy resources.
function sessionFor(steamId64) {
  const name = partitionFor(steamId64);
  const ses = session.fromPartition(name);
  if (!configuredPartitions.has(name)) {
    configuredPartitions.add(name);
    ses.setUserAgent(app.userAgentFallback.replace(/\s*Electron\/\S+/, ""));
    ses.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: BLOCKED_RESOURCE_TYPES.has(details.resourceType) });
    });
  }
  return ses;
}

// Removes every cookie with this name for steamcommunity.com, host-only or domain-wide.
// Without this, an older cookie can be sent first and shadow the new one.
async function removeCookiesNamed(ses, name) {
  const existing = await ses.cookies.get({ url: COMMUNITY, name });
  for (const cookie of existing) {
    const host = cookie.domain.replace(/^\./, "");
    await ses.cookies.remove(`https://${host}${cookie.path}`, cookie.name);
  }
  return existing.length;
}

// Stores cookies obtained from a saved Steam login in this account's session, replacing
// any earlier ones. Only names are logged.
async function applySteamCookies(steamId64, cookies) {
  const ses = sessionFor(steamId64);
  for (const cookie of cookies) {
    await removeCookiesNamed(ses, cookie.name);
    await ses.cookies.set({
      url: COMMUNITY,
      name: cookie.name,
      value: cookie.value,
      domain: "steamcommunity.com",
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "no_restriction",
    });
  }
  console.info(`[cooldowns] saved login applied for ${steamId64}: set ${cookies.map((c) => c.name).join(", ")}`);
}

// Clears everything stored for an account's session. Called when the account is removed.
async function forgetSession(steamId64) {
  await sessionFor(steamId64).clearStorageData();
  await session.fromPartition(legacyPartitionFor(steamId64)).clearStorageData();
}

// Clears the on-disk sessions written by earlier versions, for the given accounts.
async function clearLegacySessions(steamIds) {
  for (const steamId64 of steamIds) {
    await session.fromPartition(legacyPartitionFor(steamId64)).clearStorageData();
  }
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// One hidden window per read run, reused for every tab the run loads. close() ends it.
function createPageLoader(steamId64) {
  let win = null;

  function ensureWindow() {
    if (win && !win.isDestroyed()) return win;
    win = new BrowserWindow({
      show: false,
      width: 1000,
      height: 800,
      webPreferences: {
        partition: partitionFor(steamId64),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    return win;
  }

  // Loads a personal-data tab and returns its HTML.
  // Returns { ok: false, reason } when Steam sent the page somewhere else.
  async function load(tab) {
    const page = ensureWindow();
    await withTimeout(page.loadURL(gcpdUrl(steamId64, tab)), PAGE_TIMEOUT_MS, "Page load timed out.");
    const finalUrl = page.webContents.getURL();
    if (/steamcommunity\.com\/(login|openid)/i.test(finalUrl)) {
      return {
        ok: false,
        reason: "Steam sent the page to its login. The saved login was not accepted. Save the login again.",
      };
    }
    // Steam serves the profile page instead of the matchmaking page when the login is not
    // accepted for this account's personal data. That is not a parser problem.
    const pathOnly = new URL(finalUrl).pathname;
    if (!/\/gcpd\/730(\/|$)/.test(pathOnly)) {
      return {
        ok: false,
        reason: `Steam showed the profile page (${pathOnly}) instead of the matchmaking page. The saved login was not accepted for this page.`,
      };
    }
    const html = String(await page.webContents.executeJavaScript("document.documentElement.outerHTML", true));
    return { ok: true, html, pathOnly };
  }

  function close() {
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
  }

  return { load, close };
}

const MISSING_TABLE_REASON = "Competitive Cooldown Expiration table not found on the page.";

function isMissingTable(result) {
  return result.status === "unknown" && result.reason.startsWith(MISSING_TABLE_REASON);
}

// Loads one tab and parses the cooldown. Adds the final URL and page title to a
// missing-table reason so the cause is visible without the page itself.
async function loadAndParse(loader, tab) {
  const page = await loader.load(tab);
  if (!page.ok) return { status: "unknown", expiresAt: null, reason: page.reason };
  const result = parseCompetitiveCooldown(page.html);
  if (isMissingTable(result)) {
    const title = (page.html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").replace(/\s+/g, " ").trim();
    return {
      ...result,
      reason: `${MISSING_TABLE_REASON} Page: ${page.pathOnly}, title "${title.slice(0, 80)}".`,
    };
  }
  return result;
}

// Returns the cooldown reading from the matchmaking page.
// Returns a parser result: cooldown / expired / unknown (never "clear" by absence).
// The caller must apply the account's saved login first.
async function readCooldownPage(steamId64) {
  const loader = createPageLoader(steamId64);
  try {
    // One retry when the table is missing: a page can come back as an interstitial or a
    // partial render, and that should not overwrite a readable result on the first try.
    const first = await loadAndParse(loader, "matchmaking");
    if (!isMissingTable(first)) return first;
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    const retry = await loadAndParse(loader, "matchmaking");
    if (!isMissingTable(retry)) return retry;
    // Some accounts now show the cooldown on the Competitive Matches tab instead.
    return await loadAndParse(loader, "matchhistorycompetitive");
  } finally {
    loader.close();
  }
}

// Looks for competitive matches on the Ranked Competitive Matches tab (matchhistorycompetitivepermap;
// the plain "Competitive Matches" tab is empty), then on the Scrimmage tab (Steam labels some
// matches "Competitive <map>" there too). Stops at the first tab that lists one. reason is set when
// a page could not be read, so "no match" is not reported as a fact.
// The caller must apply the account's saved login first.
async function readCompetitiveMatches(steamId64) {
  const tabs = [
    { tab: "matchhistorycompetitivepermap", label: "Ranked Competitive Matches" },
    { tab: "matchhistoryscrimmage", label: "Scrimmage Matches" },
  ];
  const loader = createPageLoader(steamId64);
  try {
    const problems = [];
    for (const { tab, label } of tabs) {
      const page = await loader.load(tab);
      if (!page.ok) {
        problems.push(page.reason);
        continue;
      }
      const { count } = parseCompetitiveMatches(page.html);
      if (count > 0) return { found: true, count, tab: label, reason: null };
    }
    return { found: false, count: 0, tab: null, reason: problems.length ? problems.join(" ") : null };
  } finally {
    loader.close();
  }
}

module.exports = {
  sessionFor,
  applySteamCookies,
  forgetSession,
  clearLegacySessions,
  readCooldownPage,
  readCompetitiveMatches,
};
