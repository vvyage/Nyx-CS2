const { test } = require("node:test");
const assert = require("node:assert/strict");
const { failureMessage } = require("./windowsHello.cjs");

test("Hello failure lines map to messages the user can act on", () => {
  assert.equal(failureMessage("ERR:sign:UserCanceled"), "Windows Hello was cancelled.");
  assert.equal(failureMessage("ERR:retrieve:UserCanceled"), "Windows Hello was cancelled.");
  assert.match(failureMessage("ERR:retrieve:NotFound"), /missing/);
  assert.match(failureMessage("ERR:sign:UserPrefersPassword"), /master password/);
  assert.match(failureMessage("ERR:unsupported"), /not available/);
});

test("an unknown Hello status is shown by name rather than hidden", () => {
  assert.equal(failureMessage("ERR:sign:UnknownError"), "Windows Hello could not complete (UnknownError).");
});

test("a failure line with no status falls back to the generic message", () => {
  assert.match(failureMessage("ERR:"), /Try again or use the master password/);
});
