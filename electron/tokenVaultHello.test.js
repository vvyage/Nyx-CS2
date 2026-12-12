const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createTokenVault } = require("./tokenVault.cjs");

const PASSWORD = "correct horse battery";
const NEW_PASSWORD = "staple battery horse";

// Stands in for the Windows Hello key. The signature is deterministic for a given key, like RSA PKCS#1 v1.5.
function fakeHello(keyMaterial = "key-1") {
  let key = keyMaterial;
  return {
    async enroll(challenge) {
      return crypto.createHmac("sha256", key).update(challenge).digest();
    },
    async sign(challenge) {
      if (key === null) throw new Error("Windows Hello was cancelled.");
      return crypto.createHmac("sha256", key).update(challenge).digest();
    },
    async remove() {
      key = null;
    },
    replaceKey(next) {
      key = next;
    },
  };
}

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sah-hello-"));
  return { dir, file: path.join(dir, "vault.json") };
}

test("enabling Hello lets the vault unlock without the master password", async () => {
  const { dir, file } = tempFile();
  try {
    const hello = fakeHello();
    const store = createTokenVault(file, hello);
    await store.setup(PASSWORD);
    store.saveToken("76561198000000001", "token-a");
    await store.enableHello();
    assert.equal(store.status().helloEnabled, true);

    store.lock();
    const reopened = createTokenVault(file, hello);
    assert.equal(reopened.status().helloEnabled, true);
    await reopened.unlockWithHello();
    assert.equal(reopened.getToken("76561198000000001"), "token-a");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Hello unlock keeps working after the master password is reset through recovery", async () => {
  const { dir, file } = tempFile();
  try {
    const hello = fakeHello();
    const store = createTokenVault(file, hello);
    const { recoveryCode } = await store.setup(PASSWORD);
    store.saveToken("76561198000000001", "token-a");
    await store.enableHello();
    store.lock();

    await store.unlockWithRecovery(recoveryCode);
    await store.resetMasterPassword(NEW_PASSWORD);
    store.lock();

    const reopened = createTokenVault(file, hello);
    await reopened.unlockWithHello();
    assert.equal(reopened.getToken("76561198000000001"), "token-a");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a different Windows Hello key cannot unlock the vault", async () => {
  const { dir, file } = tempFile();
  try {
    const store = createTokenVault(file, fakeHello("key-1"));
    await store.setup(PASSWORD);
    await store.enableHello();
    store.lock();

    const other = createTokenVault(file, fakeHello("key-2"));
    await assert.rejects(other.unlockWithHello(), /Windows Hello did not unlock the vault/);
    assert.equal(other.status().unlocked, false);
    await other.unlock(PASSWORD);
    assert.equal(other.status().unlocked, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("disabling Hello removes the wrap and the master password still unlocks", async () => {
  const { dir, file } = tempFile();
  try {
    const hello = fakeHello();
    const store = createTokenVault(file, hello);
    await store.setup(PASSWORD);
    await store.enableHello();
    await store.disableHello();
    assert.equal(store.status().helloEnabled, undefined);
    store.lock();

    const reopened = createTokenVault(file, hello);
    await assert.rejects(reopened.unlockWithHello(), /not set up/);
    await reopened.unlock(PASSWORD);
    assert.equal(reopened.status().unlocked, true);
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(raw.wrapped.hello, undefined);
    assert.equal(raw.kdf.salt_hello, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Hello enable needs the vault unlocked and an available Hello adapter", async () => {
  const { dir, file } = tempFile();
  try {
    const store = createTokenVault(file, fakeHello());
    await store.setup(PASSWORD);
    store.lock();
    await assert.rejects(store.enableHello(), /locked/);

    const noHello = createTokenVault(file, null);
    await noHello.unlock(PASSWORD);
    await assert.rejects(noHello.enableHello(), /not available/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("helloAvailable reports the adapter's check, and false without an adapter or check", async () => {
  const { dir, file } = tempFile();
  try {
    const supported = createTokenVault(file, { ...fakeHello(), available: async () => true });
    assert.equal(await supported.helloAvailable(), true);

    const unsupported = createTokenVault(file, { ...fakeHello(), available: async () => false });
    assert.equal(await unsupported.helloAvailable(), false);

    assert.equal(await createTokenVault(file, fakeHello()).helloAvailable(), false);
    assert.equal(await createTokenVault(file, null).helloAvailable(), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
