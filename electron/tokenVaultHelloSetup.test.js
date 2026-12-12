const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createTokenVault } = require("./tokenVault.cjs");

const PASSWORD = "correct horse battery";

function fakeHello(keyMaterial = "key-1") {
  let key = keyMaterial;
  return {
    failEnroll: null,
    failRemove: null,
    async enroll(challenge) {
      // Like the real helper, enrolling replaces the key before the sign step can fail.
      key = key + "+new";
      if (this.failEnroll) throw new Error(this.failEnroll);
      return crypto.createHmac("sha256", key).update(challenge).digest();
    },
    async sign(challenge) {
      return crypto.createHmac("sha256", key).update(challenge).digest();
    },
    async remove() {
      if (this.failRemove) throw new Error(this.failRemove);
      key = null;
    },
  };
}

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sah-hello-setup-"));
  return { dir, file: path.join(dir, "vault.json") };
}

test("lock-screen setup unlocks with the password and turns Hello on", async () => {
  const { dir, file } = tempFile();
  try {
    const hello = fakeHello();
    const store = createTokenVault(file, hello);
    await store.setup(PASSWORD);
    store.lock();

    await store.enableHelloWithPassword(PASSWORD);
    assert.equal(store.isUnlocked(), true);
    assert.equal(store.status().helloEnabled, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("lock-screen setup with a wrong password stays locked and enables nothing", async () => {
  const { dir, file } = tempFile();
  try {
    const store = createTokenVault(file, fakeHello());
    await store.setup(PASSWORD);
    store.lock();

    await assert.rejects(store.enableHelloWithPassword("wrong password entirely"), /Wrong master password/);
    assert.equal(store.isUnlocked(), false);
    assert.equal(store.status().helloEnabled, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a cancelled lock-screen setup locks the vault again", async () => {
  const { dir, file } = tempFile();
  try {
    const hello = fakeHello();
    const store = createTokenVault(file, hello);
    await store.setup(PASSWORD);
    store.lock();

    hello.failEnroll = "Windows Hello was cancelled.";
    await assert.rejects(store.enableHelloWithPassword(PASSWORD), /cancelled/);
    assert.equal(store.isUnlocked(), false);
    assert.equal(store.status().helloEnabled, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a cancelled re-enroll turns Hello off instead of leaving a wrap that no key matches", async () => {
  const { dir, file } = tempFile();
  try {
    const hello = fakeHello();
    const store = createTokenVault(file, hello);
    await store.setup(PASSWORD);
    await store.enableHello();
    assert.equal(store.status().helloEnabled, true);

    hello.failEnroll = "Windows Hello was cancelled.";
    await assert.rejects(store.enableHello(), /Windows Hello is now off/);
    assert.equal(store.status().helloEnabled, undefined);

    // The master password still unlocks after Hello was dropped.
    store.lock();
    await store.unlock(PASSWORD);
    assert.equal(store.isUnlocked(), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed Windows key delete is reported, while Hello stays off", async () => {
  const { dir, file } = tempFile();
  try {
    const hello = fakeHello();
    const store = createTokenVault(file, hello);
    await store.setup(PASSWORD);
    await store.enableHello();

    hello.failRemove = "access denied";
    await assert.rejects(store.disableHello(), /could not be deleted.*access denied/);
    assert.equal(store.status().helloEnabled, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
