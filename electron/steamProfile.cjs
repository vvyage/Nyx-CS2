// Parses user input into a SteamID64 and reads public profile info.
// Only the persona name and avatar URL are returned; nothing is stored here.

// Steam serves avatars from these hosts; they must match the renderer CSP img-src.
// The public XML currently returns avatars.akamai.steamstatic.com; the others are also served.
const AVATAR_HOSTS = new Set([
  "avatars.steamstatic.com",
  "avatars.fastly.steamstatic.com",
  "avatars.akamai.steamstatic.com",
]);

function isSteamAvatarUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && AVATAR_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

function decodeEntities(text) {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function readTag(xml, tag) {
  const match = xml.match(new RegExp(`<${tag}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`));
  return match ? decodeEntities(match[1]).trim() : null;
}

// Parses the public profile XML (?xml=1). Returns null when Steam reports an error.
function parseProfileXml(xml) {
  if (/<error>/.test(xml)) {
    return null;
  }
  const profileName = readTag(xml, "steamID") || null;
  const avatar = readTag(xml, "avatarFull");
  return {
    profileName,
    // Only Steam's avatar host is accepted, matching the renderer CSP.
    avatarUrl: avatar && isSteamAvatarUrl(avatar) ? avatar : null,
  };
}

// A browser-like User-Agent, so Steam does not treat the request as a bot.
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

// Throws on HTTP errors and network failures, so the caller can retry and log the reason.
async function fetchProfileSummary(steamId64, fetchImpl = fetch) {
  const response = await fetchImpl(`https://steamcommunity.com/profiles/${steamId64}/?xml=1`, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    const error = new Error(`Steam profile returned HTTP ${response.status}`);
    // Retry-After in seconds, when Steam sends it. Used by the caller to wait as Steam asks.
    const retryAfter = Number(response.headers.get("retry-after"));
    if (Number.isFinite(retryAfter) && retryAfter > 0) error.retryAfterMs = retryAfter * 1000;
    throw error;
  }
  return parseProfileXml(await response.text());
}

// Steam's Web API accepts up to 100 SteamIDs per GetPlayerSummaries call.
const SUMMARY_BATCH_SIZE = 100;

// Reads persona names and avatars for many accounts through the official Web API, which has a
// separate and much higher limit than the public profile pages. Returns a Map from SteamID64 to
// { profileName, avatarUrl }. Throws on HTTP errors. The key is never put in an error message.
async function fetchSummariesViaWebApi(steamIds, apiKey, fetchImpl = fetch) {
  const found = new Map();
  for (let start = 0; start < steamIds.length; start += SUMMARY_BATCH_SIZE) {
    const batch = steamIds.slice(start, start + SUMMARY_BATCH_SIZE);
    const url =
      "https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/" +
      `?key=${encodeURIComponent(apiKey)}&steamids=${batch.join(",")}`;
    const response = await fetchImpl(url, {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Steam Web API returned HTTP ${response.status}`);
    const data = await response.json();
    const players = (data && data.response && Array.isArray(data.response.players) && data.response.players) || [];
    for (const player of players) {
      const name = typeof player.personaname === "string" && player.personaname ? player.personaname : null;
      const avatar = typeof player.avatarfull === "string" && isSteamAvatarUrl(player.avatarfull) ? player.avatarfull : null;
      found.set(String(player.steamid), { profileName: name, avatarUrl: avatar });
    }
  }
  return found;
}

module.exports = { parseProfileXml, fetchProfileSummary, fetchSummariesViaWebApi };
