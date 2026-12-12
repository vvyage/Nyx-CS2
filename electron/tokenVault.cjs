// Encrypted store for Steam refresh tokens, built on vault.cjs. Pure Node, no Electron
// imports, so it can be tested directly. The data key exists in memory only while
// unlocked. Refresh tokens are never written to accounts.json or logged.

const fs = require("node:fs");
const crypto = require("node:crypto");
const vault = require("./vault.cjs");
const { writeFileAtomic } = require("./atomicFile.cjs");

// hello: { enroll(challenge), sign(challenge), remove() } returning Buffers, or null when Windows Hello
// is not wired up (tests, other platforms). Defaults to the Windows helper in windowsHello.cjs.
function createTokenVault(filePath, hello = null) {
  let session = null;
  // Set when the vault was opened with the recovery code. The user must choose a new master
  // password (and receive a new recovery code) before the vault is used.
  let resetRequired = false;

  const exists = () => fs.existsSync(filePath);

  function readFile() {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  }

  // Written atomically, so a crash never leaves a half-written vault.
  function writeFile(file) {
    writeFileAtomic(filePath, JSON.stringify(file, null, 2));
  }

  function requireUnlocked() {
    if (!session) throw new Error("Vault is locked.");
  }

  function records() {
    requireUnlocked();
    return session.readRecords();
  }

  function storeRecords(list) {
    requireUnlocked();
    writeFile(session.writeRecords(list));
  }

  return {
    status() {
      const status = { exists: exists(), unlocked: session !== null };
      if (session !== null && resetRequired) status.resetRequired = true;
      if (exists() && readFile().wrapped?.hello) status.helloEnabled = true;
      return status;
    },

    // Adds a Windows Hello unlock. Needs the vault unlocked. Replaces any earlier Hello wrap.
    async enableHello() {
      requireUnlocked();
      if (!hello) throw new Error("Windows Hello is not available.");
      const salt = crypto.randomBytes(32);
      let signature;
      try {
        signature = await hello.enroll(salt);
      } catch (e) {
        // Enrolling replaces the Windows key before the sign prompt, so an earlier wrap may no
        // longer match any key. Drop it so the status never claims Hello works when it does not.
        if (readFile().wrapped?.hello) {
          writeFile(session.removeHelloWrap());
          throw new Error(`${e.message} Windows Hello is now off. Set it up again.`);
        }
        throw e;
      }
      writeFile(session.addHelloWrap(vault.deriveHelloKek(signature, salt), salt));
    },

    // Lock-screen setup: unlocks with the master password, then adds Hello. When Hello fails and this
    // call did the unlock, the vault is locked again so the screen matches the backend.
    async enableHelloWithPassword(masterPassword) {
      if (session !== null) return this.enableHello();
      await this.unlock(masterPassword);
      try {
        await this.enableHello();
      } catch (e) {
        this.lock();
        throw e;
      }
    },

    // Removes the Hello wrap and deletes the Windows key. The master password still unlocks.
    // If the key cannot be deleted, Hello is already off; the error says so.
    async disableHello() {
      requireUnlocked();
      writeFile(session.removeHelloWrap());
      if (!hello) return;
      try {
        await hello.remove();
      } catch (e) {
        throw new Error(`Windows Hello is off, but its Windows key could not be deleted. ${e.message}`);
      }
    },

    // Opens the vault with Windows Hello. Fails when the Hello wrap is missing or the prompt is cancelled.
    async unlockWithHello() {
      if (!exists()) throw new Error("No vault yet. Set one up first.");
      if (!hello) throw new Error("Windows Hello is not available.");
      const file = readFile();
      if (!file.wrapped?.hello) throw new Error("Windows Hello is not set up for this vault.");
      const signature = await hello.sign(Buffer.from(file.kdf.salt_hello, "base64"));
      session = vault.unlockWithHello(file, vault.deriveHelloKek(signature, Buffer.from(file.kdf.salt_hello, "base64")));
    },

    isUnlocked() {
      return session !== null;
    },

    // True when Windows Hello can be used on this PC. False when the adapter is missing or cannot check.
    async helloAvailable() {
      if (!hello || typeof hello.available !== "function") return false;
      return (await hello.available()) === true;
    },

    // Creates the vault and unlocks it. Returns the recovery code, which the caller
    // must show once and never store in plaintext.
    async setup(masterPassword) {
      if (exists()) throw new Error("A vault already exists.");
      const { file, recoveryCode } = await vault.createVault(masterPassword, "[]");
      writeFile(file);
      session = await vault.unlockWithPassword(file, masterPassword);
      return { recoveryCode };
    },

    async unlock(masterPassword) {
      if (!exists()) throw new Error("No vault yet. Set one up first.");
      session = await vault.unlockWithPassword(readFile(), masterPassword);
    },

    async unlockWithRecovery(recoveryCode) {
      if (!exists()) throw new Error("No vault yet. Set one up first.");
      session = await vault.unlockWithRecoveryCode(readFile(), recoveryCode);
      resetRequired = true;
    },

    // Sets a new master password after a recovery-code unlock. Issues and returns a new
    // recovery code, which replaces the old one.
    async resetMasterPassword(newPassword) {
      requireUnlocked();
      const { file, recoveryCode } = await session.changeMasterPassword(newPassword);
      writeFile(file);
      resetRequired = false;
      return { recoveryCode };
    },

    lock() {
      if (session) session.lock();
      session = null;
      resetRequired = false;
    },

    getToken(steamId64) {
      const record = records().find((item) => item.steamId64 === steamId64);
      return record ? record.refreshToken : null;
    },

    // Saves the refresh token. A password and the Steam login name, when given, are saved with it.
    // Without them, the values already stored for the account are kept.
    saveToken(steamId64, refreshToken, password, accountName) {
      const all = records();
      const previous = all.find((item) => item.steamId64 === steamId64);
      const list = all.filter((item) => item.steamId64 !== steamId64);
      const kept = typeof password === "string" ? password : previous ? previous.password : undefined;
      const keptName =
        typeof accountName === "string" && accountName ? accountName : previous ? previous.accountName : undefined;
      list.push({
        steamId64,
        refreshToken,
        ...(kept !== undefined ? { password: kept } : {}),
        ...(keptName !== undefined ? { accountName: keptName } : {}),
        savedAt: new Date().toISOString(),
      });
      storeRecords(list);
    },

    // Per-account facts the dashboard shows, read with a single decrypt of the vault.
    // Returns a Map from SteamID64 to { accountName, hasPassword }; empty when locked.
    accountSummaries() {
      const summaries = new Map();
      if (!session) return summaries;
      for (const item of records()) {
        if (!item.steamId64) continue;
        summaries.set(item.steamId64, {
          accountName: typeof item.accountName === "string" && item.accountName ? item.accountName : null,
          hasPassword: typeof item.password === "string",
        });
      }
      return summaries;
    },

    getPassword(steamId64) {
      const record = records().find((item) => item.steamId64 === steamId64);
      return record && typeof record.password === "string" ? record.password : null;
    },

    // The Steam login name saved with the account's login, or null.
    getAccountName(steamId64) {
      const record = records().find((item) => item.steamId64 === steamId64);
      return record && typeof record.accountName === "string" && record.accountName ? record.accountName : null;
    },

    removeToken(steamId64) {
      storeRecords(records().filter((item) => item.steamId64 !== steamId64));
    },

    // Mailbox settings for the signup watcher (email, IMAP host, port, login, and password).
    // Stored encrypted with the tokens, as a record without a steamId64.
    getMailSettings() {
      const record = records().find((item) => item.kind === "mail");
      if (!record) return null;
      return { email: record.email, host: record.host, port: record.port, user: record.user, password: record.password };
    },

    saveMailSettings({ email, host, port, user, password }) {
      const list = records().filter((item) => item.kind !== "mail");
      list.push({ kind: "mail", email, host, port, user, password, savedAt: new Date().toISOString() });
      storeRecords(list);
    },

    removeMailSettings() {
      storeRecords(records().filter((item) => item.kind !== "mail"));
    },

    // Steam Web API key used to read profile names and avatars. Stored encrypted, as a record
    // without a steamId64. Null when none is saved.
    getSteamApiKey() {
      const record = records().find((item) => item.kind === "steamApiKey");
      return record && typeof record.apiKey === "string" && record.apiKey ? record.apiKey : null;
    },

    saveSteamApiKey(apiKey) {
      const list = records().filter((item) => item.kind !== "steamApiKey");
      list.push({ kind: "steamApiKey", apiKey, savedAt: new Date().toISOString() });
      storeRecords(list);
    },

    removeSteamApiKey() {
      storeRecords(records().filter((item) => item.kind !== "steamApiKey"));
    },
  };
}

module.exports = { createTokenVault };
