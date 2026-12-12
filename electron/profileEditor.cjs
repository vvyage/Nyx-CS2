// Steam profile editor (Personalize): reads the current profile form and saves changes to it.
// Runs in the account's own session (cooldownFetcher.sessionFor), so the saved login's cookies
// are used. Nothing here is written to disk, and the sessionid cookie is never logged.
//
// Steam endpoints used here were not confirmed against a live account when this was written.
// Each one is named in a constant below so it can be corrected in one place.

const { BrowserWindow } = require("electron");
const cooldownFetcher = require("./cooldownFetcher.cjs");
const profileForm = require("./profileForm.cjs");

const COMMUNITY = "https://steamcommunity.com";
const REQUEST_TIMEOUT_MS = 30_000;
const PAGE_TIMEOUT_MS = 30_000;
// Steam's avatar upload endpoint and the form type it expects for a profile picture.
const AVATAR_UPLOAD_URL = `${COMMUNITY}/actions/FileUploader`;
const AVATAR_TYPE = "player_avatar_image";
const CLEAR_NAME_HISTORY_PATH = "ajaxclearaliashistory/";

// Reads every named control of the profile form, the way a browser would submit it. Waits up to
// about 10 s for Steam's scripts to render the form. Returns { pairs: [[name, value], ...] }, or
// { pairs: null } plus what the page looked like, so a failure can say what Steam returned.
const READ_FORM_JS = `(async () => {
  const findForm = () =>
    document.querySelector('#profile_edit_form') ||
    Array.from(document.forms).find((f) => f.querySelector('[name="personaName"]')) ||
    null;
  let form = findForm();
  for (let i = 0; i < 20 && !form; i++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    form = findForm();
  }
  if (!form || !form.querySelector('[name="personaName"]')) {
    return {
      pairs: null,
      title: document.title,
      signedIn: !!document.querySelector('#account_pulldown, .user_avatar, a[href*="/logout"]'),
      loginForm: !!document.querySelector('input[name="username"], input[name="password"]'),
      forms: Array.from(document.forms).map((f) => f.id || f.name || "(unnamed)").slice(0, 10),
    };
  }
  const pairs = [];
  for (const el of Array.from(form.elements)) {
    if (!el.name || el.disabled) continue;
    const type = (el.type || "").toLowerCase();
    if (["submit", "button", "reset", "image", "file"].includes(type)) continue;
    if ((type === "checkbox" || type === "radio") && !el.checked) continue;
    if (el.tagName === "SELECT") {
      for (const option of Array.from(el.selectedOptions)) pairs.push([el.name, option.value]);
      continue;
    }
    pairs.push([el.name, el.value]);
  }
  return { pairs };
})()`;

// The error for a page without the form. Shows the path (not the query string), the title,
// and whether Steam treated the session as signed in. Never includes cookies.
function missingFormMessage(finalUrl, page) {
  let path = "unknown page";
  try {
    path = new URL(finalUrl).pathname;
  } catch {
    // Keep the placeholder.
  }
  const details = [
    `Page: ${path}`,
    `Title: ${page && page.title ? page.title : "(none)"}`,
    `Signed in: ${page && page.signedIn ? "yes" : "no"}`,
    `Login form: ${page && page.loginForm ? "yes" : "no"}`,
    `Forms: ${page && page.forms && page.forms.length ? page.forms.join(", ") : "none"}`,
  ].join(". ");
  return `The profile form was not found. Steam may have changed the page, or the saved login was not accepted. ${details}.`;
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function editUrl(steamId64) {
  return `${COMMUNITY}/profiles/${steamId64}/edit/`;
}

// Loads the edit page in a hidden window that shares the account's session, and returns the
// form's [name, value] pairs.
async function readFormPairs(steamId64) {
  const win = new BrowserWindow({
    show: false,
    width: 1000,
    height: 800,
    webPreferences: {
      partition: `acct-${steamId64}`,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  try {
    await withTimeout(win.loadURL(editUrl(steamId64)), PAGE_TIMEOUT_MS, "The profile page timed out.");
    const finalUrl = win.webContents.getURL();
    if (/steamcommunity\.com\/(login|openid)/i.test(finalUrl)) {
      throw new Error("Steam sent the page to its login. Save the login again.");
    }
    const page = await win.webContents.executeJavaScript(READ_FORM_JS, true);
    if (!page || !Array.isArray(page.pairs)) {
      throw new Error(missingFormMessage(finalUrl, page));
    }
    return page.pairs;
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

function pairValue(pairs, name) {
  const found = pairs.find(([key]) => key === name);
  return found ? found[1] : "";
}

// The current values of the editable fields on Steam's profile.
async function getProfile(steamId64) {
  const pairs = await readFormPairs(steamId64);
  return {
    personaName: pairValue(pairs, "personaName"),
    realName: pairValue(pairs, "real_name"),
    summary: pairValue(pairs, "summary"),
  };
}

async function sessionIdFor(ses) {
  const [cookie] = await ses.cookies.get({ url: COMMUNITY, name: "sessionid" });
  if (!cookie || !cookie.value) {
    throw new Error("The saved login has no Steam web session. Save the login again.");
  }
  return cookie.value;
}

async function uploadAvatar(steamId64, ses, sessionId, avatar) {
  // Steam answers "#Error_BadOrMissingSteamID" when the SteamID64 field is missing from this form.
  const multipart = profileForm.multipartBody(
    [
      ["sessionid", sessionId],
      ["sId", steamId64],
      ["type", AVATAR_TYPE],
      ["doSub", "1"],
      ["MAX_FILE_SIZE", String(profileForm.AVATAR_MAX_BYTES)],
    ],
    { field: "avatar", fileName: avatar.fileName, mime: avatar.mime, buffer: avatar.buffer },
  );
  const response = await ses.fetch(AVATAR_UPLOAD_URL, {
    method: "POST",
    headers: { "content-type": multipart.contentType, referer: editUrl(steamId64) },
    body: new Uint8Array(multipart.body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await response.text();
  // Steam's uploader page sets the new avatar on the profile page; that is the confirmation.
  // Its URL is returned so the account can show the new picture without another profile read.
  const avatarUrl = response.ok ? profileForm.avatarPageUrl(text) : null;
  if (avatarUrl) return avatarUrl;
  const result = profileForm.readJsonResult(
    response.status,
    text,
    "The profile picture was not changed.",
    response.headers.get("content-type"),
  );
  if (!result.ok) throw new Error(result.message);
  return null;
}

// Saves the profile fields and, when given, the profile picture. values must already be checked
// by cleanProfileInput. avatar is the result of avatarFromDataUrl, or null.
async function saveProfile(steamId64, values, avatar) {
  const ses = cooldownFetcher.sessionFor(steamId64);
  const sessionId = await sessionIdFor(ses);
  const pairs = await readFormPairs(steamId64);
  const merged = profileForm.mergeProfileFields(pairs, values, sessionId);

  const response = await ses.fetch(editUrl(steamId64), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", referer: editUrl(steamId64) },
    body: profileForm.formBody(merged),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const saved = profileForm.readJsonResult(response.status, await response.text(), "The profile was not saved.");
  if (!saved.ok) throw new Error(saved.message);

  if (!avatar) return { message: "Profile saved to Steam.", avatarUrl: null };
  let avatarUrl;
  try {
    avatarUrl = await uploadAvatar(steamId64, ses, sessionId, avatar);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const failed = new Error(`The profile text was saved, but the picture was not: ${reason}`);
    // Lets the caller update the saved nickname, since the text did change on Steam.
    failed.textSaved = true;
    throw failed;
  }
  return { message: "Profile and picture saved to Steam.", avatarUrl };
}

// Clears the account's Steam name history (the list of past nicknames).
async function clearNameHistory(steamId64) {
  const ses = cooldownFetcher.sessionFor(steamId64);
  const sessionId = await sessionIdFor(ses);
  const response = await ses.fetch(`${COMMUNITY}/profiles/${steamId64}/${CLEAR_NAME_HISTORY_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", referer: editUrl(steamId64) },
    body: profileForm.formBody([["sessionid", sessionId]]),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const result = profileForm.readJsonResult(response.status, await response.text(), "The name history was not cleared.");
  if (!result.ok) throw new Error(result.message);
  return { message: "Name history cleared." };
}

module.exports = { getProfile, saveProfile, clearNameHistory };
