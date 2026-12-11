// Assisted Steam signup. The app generates a username and password, opens Steam's join page,
// and watches the user's mailbox (INBOX and spam) for Steam's confirmation email. When the
// email arrives, the app opens its confirmation link. The user fills the form, solves the
// CAPTCHA, clicks Steam's buttons, and chooses "create new account" on Steam's page.
//
// Two modes:
//   - "browser": the join page and the confirmation link open in the user's default browser.
//   - "embedded": both open in an app window. hCaptcha has rejected this window in the past.
//     The app fills the email and account name on the join page, best effort. The password is
//     copied and pasted by the user.
//
// The app never solves CAPTCHAs or calls Steam's signup endpoints. Credentials live in memory
// only and are cleared when the signup is completed, cancelled, or times out. The credentials
// the user confirms (which may be edited) are used for the sign-in.

const crypto = require("node:crypto");
const { BrowserWindow, app, clipboard, shell, session: electronSession } = require("electron");
const { ImapFlow } = require("imapflow");
const steamAuth = require("./steamAuth.cjs");
const utils = require("./signupUtils.cjs");

const JOIN_URL = "https://store.steampowered.com/join/";
const FORM_POLL_MS = 2000;
// Mailbox checks run every 2 s over one connection per wait (see mailboxSession).
const MAIL_POLL_MS = 2000;
const MAIL_WAIT_MS = 10 * 60 * 1000;
// Mail sent just before the signup opened still counts.
const MAIL_LOOKBACK_MS = 60 * 1000;
const SIGNUP_TIMEOUT_MS = 30 * 60 * 1000;
// Steam Guard email codes: how long to wait for the email, and how often to check the mailbox.
const STEAM_CODE_WAIT_MS = 90 * 1000;
const STEAM_CODE_POLL_MS = 2000;
// Sign-ins may send mail a little before the sign-in call returns.
const STEAM_CODE_LOOKBACK_MS = 5 * 1000;

// Selectors for Steam's join page, used only in embedded mode. Not verified against the
// live site: if Steam changes a field, update it here.
const FIELDS = {
  email: ["#email"],
  emailConfirm: ["#reenter_email"],
  accountName: ["#accountname"],
  password: ["#password"],
  passwordConfirm: ["#reenter_password"],
};

let active = null;

function presenceScript() {
  return `(() => {
    const fields = ${JSON.stringify(FIELDS)};
    const present = {};
    for (const [key, selectors] of Object.entries(fields)) {
      const el = selectors.map((s) => document.querySelector(s)).find(Boolean);
      if (el) present[key] = el.value === "";
    }
    return present;
  })()`;
}

// Focuses one field if it is still empty. Returns false when it is missing or already filled.
function focusScript(key) {
  return `(() => {
    const selectors = ${JSON.stringify(FIELDS)}[${JSON.stringify(key)}] || [];
    const el = selectors.map((s) => document.querySelector(s)).find(Boolean);
    if (!el || el.value !== "") return false;
    el.focus();
    return true;
  })()`;
}

// Leaves a field after its text is entered, so the page runs its validation the way it does
// when a user tabs away. Steam's form rejects a value set without these events.
function blurScript(key) {
  return `(() => {
    const selectors = ${JSON.stringify(FIELDS)}[${JSON.stringify(key)}] || [];
    const el = selectors.map((s) => document.querySelector(s)).find(Boolean);
    if (el) el.blur();
    return true;
  })()`;
}

// Order matters: the confirm field repeats the value above it. Passwords are not filled: the
// user copies them from the signup window and pastes them into Steam's form (auto-filling the
// password was unreliable, and Steam's form rejected it).
const FILL_ORDER = ["email", "emailConfirm", "accountName"];

function valuesFor(session) {
  return {
    email: session.email,
    emailConfirm: session.email,
    accountName: session.username,
  };
}

function setMessage(session, message) {
  if (active === session) session.message = message;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Opens the signup. Returns the generated credentials for the user to review and edit.
async function open(input) {
  if (active) throw new Error("A signup is already open. Finish or cancel it first.");
  const mode = input && input.mode === "browser" ? "browser" : "embedded";
  const email = utils.validEmail(input && input.email);
  const mail = utils.normalizeMailConfig(input && input.mail);

  const session = {
    mode,
    email,
    mail,
    username: utils.generateUsername(),
    password: utils.generatePassword(),
    message: null,
    since: Date.now() - MAIL_LOOKBACK_MS,
    watching: false,
    win: null,
    fillTimer: null,
    expires: null,
  };
  active = session;
  session.expires = setTimeout(() => {
    if (active === session) reset();
  }, SIGNUP_TIMEOUT_MS);

  const credentials = { username: session.username, password: session.password, mode };
  try {
    if (mode === "embedded") {
      openEmbedded(session);
    } else {
      await shell.openExternal(JOIN_URL);
    }
  } catch (error) {
    reset();
    throw new Error(`Could not open Steam's signup page: ${error.message}`);
  }
  watchForConfirmation(session);
  return credentials;
}

function openEmbedded(session) {
  // No "persist:" prefix: the session lives in memory and is dropped with the window.
  const partition = `signup-${crypto.randomUUID()}`;
  // Electron's default user agent carries an "Electron/x.y" token. Use the plain Chrome
  // agent instead. This only matches a normal browser; it does not solve anything.
  electronSession
    .fromPartition(partition)
    .setUserAgent(app.userAgentFallback.replace(/\s*Electron\/\S+/, ""));

  const win = new BrowserWindow({
    width: 1000,
    height: 820,
    autoHideMenuBar: true,
    title: "Steam account signup",
    webPreferences: { partition, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  session.win = win;
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith("https://")) event.preventDefault();
  });
  win.on("closed", () => {
    // Closing the window does not end the signup; the confirmation still opens in the browser.
    if (session.win === win) session.win = null;
    clearInterval(session.fillTimer);
  });
  session.fillTimer = setInterval(() => fillForm(session), FORM_POLL_MS);
  win.loadURL(JOIN_URL).catch((error) => setMessage(session, `Could not load Steam: ${error.message}`));
}

// Types each empty field with insertText, which sends real input events like a paste does.
// Setting .value directly left Steam's form thinking the password was empty.
async function fillForm(session) {
  if (session.checking || active !== session || !session.win || session.win.isDestroyed()) return;
  session.checking = true;
  try {
    const wc = session.win.webContents;
    const present = await wc.executeJavaScript(presenceScript(), true);
    const wanted = valuesFor(session);
    for (const key of FILL_ORDER) {
      if (!present[key] || !(key in wanted)) continue;
      wc.focus();
      const focused = await wc.executeJavaScript(focusScript(key), true);
      if (!focused) continue;
      await pasteValue(wc, wanted[key]);
      await wc.executeJavaScript(blurScript(key), true);
    }
  } catch {
    // The page may be navigating; the next tick tries again.
  } finally {
    session.checking = false;
  }
}

// Pastes the value into the focused field, the same way a manual Ctrl+V does. Steam's form
// rejects the password when it is typed with insertText, but accepts it when pasted. The
// clipboard's previous text is put back afterwards.
async function pasteValue(wc, value) {
  const previous = clipboard.readText();
  clipboard.writeText(value);
  try {
    wc.paste();
    await sleep(250);
  } finally {
    clipboard.writeText(previous);
  }
}

// Watches the mailbox for Steam's confirmation email, then opens its link.
async function watchForConfirmation(session) {
  if (session.watching) return;
  session.watching = true;
  const deadline = Date.now() + MAIL_WAIT_MS;
  const box = mailboxSession(session.mail);
  try {
    while (active === session && Date.now() < deadline) {
      const link = await box.check((client) =>
        newestAcrossFolders(client, session.mail, session.since, utils.extractConfirmationLink),
      );
      if (active !== session) return;
      if (link) {
        await box.close();
        await openLink(session, link);
        // Success needs no message: the window shows only problems.
        setMessage(session, null);
        return;
      }
      await sleep(MAIL_POLL_MS);
    }
    if (active !== session) return;
    await box.close();
    const report = await mailboxReport(session.mail, session.since);
    setMessage(session, `No Steam confirmation email found after ${MAIL_WAIT_MS / 60000} min. ${report} Check your mailbox, or cancel the signup.`);
  } catch (error) {
    setMessage(session, `Mailbox check failed: ${mailErrorText(error)}. Open Steam's confirmation link yourself.`);
  } finally {
    await box.close();
    session.watching = false;
  }
}

// imapflow reports most server rejections as "Command failed" and keeps the server's reply in
// responseText. Show that reply, so a bad password or a missing app password is visible.
function mailErrorText(error) {
  const server = typeof error?.responseText === "string" ? error.responseText.trim() : "";
  if (error?.authenticationFailed) {
    return `the mail server rejected the login (${server || error.message}). For Gmail, use a 16-character app password, not your normal password`;
  }
  return server ? `${error.message} (server said: ${server})` : error?.message || "unknown error";
}

async function openLink(session, link) {
  if (session.mode === "embedded") {
    openLinkWindow(link);
  } else {
    await shell.openExternal(link);
  }
}

// Opens the confirmation link in its own window. Loading it in the join window would replace
// the signup form, and Steam's page expects the form window to still be open. The link window
// closes itself once Steam shows that the email is verified.
function openLinkWindow(link) {
  const partition = `signup-link-${crypto.randomUUID()}`;
  const win = new BrowserWindow({
    width: 1000,
    height: 760,
    autoHideMenuBar: true,
    title: "Steam email verification",
    webPreferences: { partition, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith("https://")) event.preventDefault();
  });
  win.webContents.on("did-finish-load", async () => {
    try {
      const text = await win.webContents.executeJavaScript("document.body ? document.body.innerText : ''", true);
      if (/email\s+(is\s+)?verified/i.test(text) && !win.isDestroyed()) win.close();
    } catch {
      // The page may still be navigating; the window stays open for the user.
    }
  });
  win.loadURL(link).catch(() => {
    if (!win.isDestroyed()) win.close();
  });
}

async function connectMailbox(mail) {
  const client = new ImapFlow({
    host: mail.host,
    port: mail.port,
    // Always TLS (implicit). Plain IMAP is refused when the settings are saved.
    secure: true,
    auth: { user: mail.user, pass: mail.password },
    logger: false,
  });
  await client.connect();
  return client;
}

async function closeMailbox(client) {
  if (!client) return;
  await client.logout().catch(() => {
    try {
      client.close();
    } catch {
      // Already closed.
    }
  });
}

// Connects to the mailbox, runs work(client), and logs out.
async function withMailbox(mail, work) {
  const client = await connectMailbox(mail);
  try {
    return await work(client);
  } finally {
    await closeMailbox(client);
  }
}

// One mailbox connection shared by a polling loop. Connecting costs a TLS handshake and a login,
// so the loop reuses the connection. A failed check drops it and the next check reconnects.
// Call close() when the loop ends.
function mailboxSession(mail) {
  let client = null;
  return {
    async check(work) {
      try {
        if (!client) client = await connectMailbox(mail);
        return await work(client);
      } catch (error) {
        const broken = client;
        client = null;
        await closeMailbox(broken);
        throw error;
      }
    },
    async close() {
      const current = client;
      client = null;
      await closeMailbox(current);
    },
  };
}

// Searches INBOX and the spam folder for the newest Steam email that `pick` finds a value in.
// Returns that value, or null.
async function newestAcrossFolders(client, mail, since, pick) {
  let best = null;
  for (const folder of ["INBOX", utils.spamFolderFor(mail.host)]) {
    const found = await newestMatchInFolder(client, folder, since, pick).catch(() => null);
    if (found && (!best || found.date > best.date)) best = found;
  }
  return best ? best.value : null;
}

// The newest message in one folder, from Steam and received since `since`, for which pick()
// returns a value. Returns { date, value } or null.
async function newestMatchInFolder(client, folder, since, pick) {
  const lock = await client.getMailboxLock(folder);
  try {
    const uids = (await client.search({ from: "steampowered.com", since: new Date(since) }, { uid: true })) || [];
    for (const uid of uids.slice(-5).reverse()) {
      const message = await client.fetchOne(uid, { source: true, internalDate: true }, { uid: true });
      if (!message || !message.source) continue;
      const date = message.internalDate ? new Date(message.internalDate).getTime() : 0;
      if (date < since) continue;
      const value = pick(utils.mailText(message.source.toString("utf8")));
      if (value) return { date, value };
    }
    return null;
  } finally {
    lock.release();
  }
}

// A short, secret-free summary of what the mailbox holds since `since`, for a timeout message:
// how many Steam emails each folder has and when the newest arrived. Message bodies and
// addresses are never included. Never throws.
async function mailboxReport(mail, since) {
  try {
    return await withMailbox(mail, async (client) => {
      const parts = [];
      for (const folder of ["INBOX", utils.spamFolderFor(mail.host)]) {
        try {
          const lock = await client.getMailboxLock(folder);
          try {
            const uids = (await client.search({ from: "steampowered.com", since: new Date(since) }, { uid: true })) || [];
            let newest = "";
            if (uids.length) {
              const last = await client.fetchOne(uids[uids.length - 1], { internalDate: true }, { uid: true });
              if (last?.internalDate) newest = `, newest at ${new Date(last.internalDate).toLocaleTimeString()}`;
            }
            parts.push(`${folder}: ${uids.length} Steam email${uids.length === 1 ? "" : "s"}${newest}`);
          } finally {
            lock.release();
          }
        } catch {
          parts.push(`${folder}: not readable`);
        }
      }
      return `Checked ${parts.join("; ")}.`;
    });
  } catch (error) {
    return `The mailbox could not be checked (${mailErrorText(error)}).`;
  }
}

// Waits for Steam's Steam Guard email and submits its code to a pending sign-in. Resolves with
// { submitted: true } or { submitted: false, note } where note says why the user must type the
// code. Only emails received since `since` are used, so an older code is never submitted.
async function submitEmailCode(pendingId, mail, since) {
  const deadline = Date.now() + STEAM_CODE_WAIT_MS;
  const box = mailboxSession(mail);
  try {
    while (Date.now() < deadline) {
      let code;
      try {
        code = await box.check((client) => newestAcrossFolders(client, mail, since, utils.extractSteamGuardCode));
      } catch (error) {
        return { submitted: false, note: `Could not read the mailbox: ${mailErrorText(error)}.` };
      }
      if (code) {
        try {
          await steamAuth.submitCode(pendingId, code);
          return { submitted: true };
        } catch (error) {
          return { submitted: false, note: `The code from the email was not accepted: ${error.message}` };
        }
      }
      await sleep(STEAM_CODE_POLL_MS);
    }
  } finally {
    await box.close();
  }
  const report = await mailboxReport(mail, since);
  return { submitted: false, note: `No Steam Guard email reached the mailbox in time. ${report}` };
}

// Waits for a Steam Guard email received since `since` and returns its code, without submitting
// it anywhere. Used by a separate Steam login (the CS2 license request). Throws when the mailbox
// cannot be read or no code arrives in time.
async function waitForMailCode(mail, since) {
  const deadline = Date.now() + STEAM_CODE_WAIT_MS;
  const box = mailboxSession(mail);
  try {
    while (Date.now() < deadline) {
      const code = await box.check((client) => newestAcrossFolders(client, mail, since, utils.extractSteamGuardCode));
      if (code) return code;
      await sleep(STEAM_CODE_POLL_MS);
    }
  } finally {
    await box.close();
  }
  throw new Error("No Steam Guard email reached the mailbox in time.");
}

// The newest Steam Guard code in the mailbox from the last `windowMs`, or null. A single check,
// no waiting. The code may belong to any account the mailbox receives, so the caller shows it
// for the user to match against the sign-in.
async function latestGuardCode(mail, windowMs) {
  const since = Date.now() - windowMs;
  return withMailbox(mail, (client) => newestAcrossFolders(client, mail, since, utils.extractSteamGuardCode));
}

// Upper bound on Steam emails read per folder for the code list, so a busy mailbox stays quick.
const RECENT_CODE_MAX_MESSAGES = 25;

// Every Steam Guard code in the mailbox received in the last `windowMs`, newest first, across
// INBOX and the spam folder. Each entry is { code, receivedAt, folder }, where receivedAt is the
// time the mail server recorded (ms since epoch). Nothing is stored. Throws when the mailbox
// cannot be reached; an unreadable folder is skipped.
async function recentGuardCodes(mail, windowMs) {
  const since = Date.now() - windowMs;
  return withMailbox(mail, async (client) => {
    const found = [];
    for (const folder of ["INBOX", utils.spamFolderFor(mail.host)]) {
      try {
        const lock = await client.getMailboxLock(folder);
        try {
          const uids = (await client.search({ from: "steampowered.com", since: new Date(since) }, { uid: true })) || [];
          const recent = uids.slice(-RECENT_CODE_MAX_MESSAGES);
          // One FETCH for all the messages, not one round trip per message.
          if (recent.length) {
            for await (const message of client.fetch(recent.join(","), { source: true, internalDate: true }, { uid: true })) {
              if (!message || !message.source) continue;
              const receivedAt = message.internalDate ? new Date(message.internalDate).getTime() : 0;
              if (!receivedAt || receivedAt < since) continue;
              const code = utils.extractSteamGuardCode(utils.mailText(message.source.toString("utf8")));
              if (code) found.push({ code, receivedAt, folder });
            }
          }
        } finally {
          lock.release();
        }
      } catch {
        // A folder that cannot be read (for example no spam folder) is skipped.
      }
    }
    return found.sort((a, b) => b.receivedAt - a.receivedAt);
  });
}

// Fills in the Steam Guard email code when Steam asks for one and a mailbox is available.
// Returns { codeFromMail, mailNote } for the renderer. Without a mailbox, nothing happens.
async function submitEmailCodeIfNeeded(start, mail, since) {
  if (!mail || !start.guards.includes("EmailCode")) return { codeFromMail: false, mailNote: null };
  const outcome = await submitEmailCode(start.pendingId, mail, since);
  return { codeFromMail: outcome.submitted, mailNote: outcome.submitted ? null : outcome.note };
}

function status() {
  if (!active) return { open: false, message: null };
  return { open: true, message: active.message };
}

// Called after the user has created the account on Steam's page. Starts the sign-in with the
// credentials the user confirmed (edited values included). When Steam asks for an email code,
// the signup's mailbox is read for it. Otherwise the caller collects the code as usual.
async function complete(input) {
  if (!active) throw new Error("No signup is open.");
  const session = active;
  const { username, password } = utils.validSignupCredentials(input);
  const since = Date.now() - STEAM_CODE_LOOKBACK_MS;
  let result;
  try {
    result = await steamAuth.startLogin(username, password);
  } catch (error) {
    throw new Error(
      `${error.message} If the account is not finished yet, finish the signup on Steam's page and try again.`,
    );
  }
  const mail = session.mail;
  if (active === session) reset();
  const fromMail = await submitEmailCodeIfNeeded(result, mail, since);
  return { ...result, ...fromMail };
}

function cancel() {
  reset();
}

function reset() {
  const session = active;
  active = null;
  if (!session) return;
  clearTimeout(session.expires);
  clearInterval(session.fillTimer);
  session.password = "";
  session.email = "";
  session.username = "";
  session.mail = null;
  if (session.win && !session.win.isDestroyed()) session.win.destroy();
  session.win = null;
}

module.exports = {
  open,
  status,
  complete,
  cancel,
  submitEmailCodeIfNeeded,
  waitForMailCode,
  latestGuardCode,
  recentGuardCodes,
  STEAM_CODE_LOOKBACK_MS,
  FIELDS,
};
