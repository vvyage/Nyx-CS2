const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const pending = require("./pendingLaunch.cjs");

const ID = "76561198000000001";
const OTHER = "76561198000000002";

test("queueSave stores one save per account and a newer save replaces it", () => {
  const first = pending.queueSave({}, ID, "-novid", new Date("2026-12-02T10:00:00Z"));
  const second = pending.queueSave(first, ID, "+fps_max 144");

  assert.equal(pending.pendingValue(second, ID), "+fps_max 144");
  assert.equal(Object.keys(second).length, 1);
  assert.equal(pending.pendingValue(first, ID), "-novid", "the input queue is not changed");
});

test("queueSave accepts an empty value to clear the options", () => {
  const queue = pending.queueSave({}, ID, "");

  assert.equal(pending.pendingValue(queue, ID), "");
});

test("queueSave rejects a bad account ID or invalid text", () => {
  assert.throws(() => pending.queueSave({}, "voyage", "-novid"), /Account ID/);
  assert.throws(() => pending.queueSave({}, ID, "a\nb"), /one line/);
  assert.throws(() => pending.queueSave({}, ID, "x".repeat(501)), /one line/);
});

test("dequeueSave removes only that account", () => {
  const queue = pending.queueSave(pending.queueSave({}, ID, "-novid"), OTHER, "-high");
  const next = pending.dequeueSave(queue, ID);

  assert.equal(pending.pendingValue(next, ID), null);
  assert.equal(pending.pendingValue(next, OTHER), "-high");
});

test("pendingValue is null for an account with nothing queued", () => {
  assert.equal(pending.pendingValue({}, ID), null);
});

test("saveQueue and loadQueue round-trip, and an empty queue removes the file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nyx-pending-"));
  const file = path.join(dir, "pending-launch-options.json");
  try {
    const queue = pending.queueSave({}, ID, "-novid", new Date("2026-12-02T10:00:00Z"));
    pending.saveQueue(file, queue);
    assert.deepEqual(pending.loadQueue(file), queue);

    pending.saveQueue(file, pending.dequeueSave(queue, ID));
    assert.equal(fs.existsSync(file), false);
    assert.deepEqual(pending.loadQueue(file), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("loadQueue drops bad entries and keeps valid ones", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nyx-pending-"));
  const file = path.join(dir, "pending.json");
  try {
    fs.writeFileSync(
      file,
      JSON.stringify({
        [ID]: { value: "-novid", queuedAt: "2026-12-02T10:00:00.000Z" },
        [OTHER]: { value: 42 },
        "not-an-id": { value: "-novid" },
        "76561198000000003": null,
      }),
    );
    const queue = pending.loadQueue(file);

    assert.deepEqual(Object.keys(queue), [ID]);
    assert.equal(pending.pendingValue(queue, ID), "-novid");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing or corrupt queue file loads as empty", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nyx-pending-"));
  const file = path.join(dir, "pending.json");
  try {
    assert.deepEqual(pending.loadQueue(file), {});
    fs.writeFileSync(file, "{not json");
    assert.deepEqual(pending.loadQueue(file), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
