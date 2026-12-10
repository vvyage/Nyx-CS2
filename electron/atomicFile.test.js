const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { writeFileAtomic } = require("./atomicFile.cjs");

test("writes the file, replaces an existing one, and leaves no temp files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sah-atomic-"));
  try {
    const file = path.join(dir, "nested", "data.json");
    writeFileAtomic(file, '{"a":1}');
    writeFileAtomic(file, '{"a":2}');
    assert.equal(fs.readFileSync(file, "utf8"), '{"a":2}');
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ["data.json"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
