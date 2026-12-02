const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readLaunchOptions, writeLaunchOptions, localConfigPath } = require("./launchOptions.cjs");

const SAMPLE = [
  '"UserLocalConfigStore"',
  "{",
  '\t"Software"',
  "\t{",
  '\t\t"Valve"',
  "\t\t{",
  '\t\t\t"Steam"',
  "\t\t\t{",
  '\t\t\t\t"Apps"',
  "\t\t\t\t{",
  '\t\t\t\t\t"440"',
  "\t\t\t\t\t{",
  '\t\t\t\t\t\t"LaunchOptions"\t\t"+exec w/config.cfg -high"',
  "\t\t\t\t\t}",
  '\t\t\t\t\t"730"',
  "\t\t\t\t\t{",
  '\t\t\t\t\t\t"LastPlayed"\t\t"1791384166"',
  '\t\t\t\t\t\t"LaunchOptions"\t\t"+fps_max 144"',
  "\t\t\t\t\t}",
  "\t\t\t\t}",
  "\t\t\t}",
  "\t\t}",
  "\t}",
  "}",
  "",
].join("\n");

test("reads the CS2 launch options from Apps > 730", () => {
  assert.equal(readLaunchOptions(SAMPLE), "+fps_max 144");
});

test("ignores another app's LaunchOptions", () => {
  const text = SAMPLE.replace('"LaunchOptions"\t\t"+fps_max 144"', '"Other"\t"x"');
  assert.equal(readLaunchOptions(text), "");
});

test("replaces only the CS2 value and keeps the rest of the file", () => {
  const next = writeLaunchOptions(SAMPLE, "-novid -high");
  assert.equal(readLaunchOptions(next), "-novid -high");
  assert.equal(next.replace('"-novid -high"', '"+fps_max 144"'), SAMPLE);
  assert.ok(next.includes('"+exec w/config.cfg -high"'));
});

test("inserts a LaunchOptions line when the CS2 entry has none", () => {
  const text = SAMPLE.replace('\t\t\t\t\t\t"LaunchOptions"\t\t"+fps_max 144"\n', "");
  const next = writeLaunchOptions(text, "-novid");
  assert.equal(readLaunchOptions(next), "-novid");
  assert.ok(next.includes('\t\t\t\t\t\t"LaunchOptions"\t\t"-novid"'));
});

test("creates the CS2 entry when Apps has no 730 block", () => {
  const text = SAMPLE.replace(/\t\t\t\t\t"730"[\s\S]*?\n\t\t\t\t\t}\n/, "");
  assert.equal(readLaunchOptions(text), "");
  const next = writeLaunchOptions(text, "-novid");
  assert.equal(readLaunchOptions(next), "-novid");
});

test("keeps CRLF line endings", () => {
  const crlf = SAMPLE.replace(/\n/g, "\r\n");
  const text = crlf.replace('\t\t\t\t\t\t"LaunchOptions"\t\t"+fps_max 144"\r\n', "");
  const next = writeLaunchOptions(text, "-novid");
  assert.ok(next.includes('\t\t\t\t\t\t"LaunchOptions"\t\t"-novid"\r\n') || next.includes('"LaunchOptions"\t\t"-novid"\r\n'));
  assert.ok(!/[^\r]\n/.test(next));
});

test("escapes quotes and backslashes", () => {
  const next = writeLaunchOptions(SAMPLE, 'a "b" c\\d');
  assert.equal(readLaunchOptions(next), 'a "b" c\\d');
});

test("accepts an empty value to clear the options", () => {
  const next = writeLaunchOptions(SAMPLE, "");
  assert.equal(readLaunchOptions(next), "");
});

test("rejects multi-line, too long, and non-text values", () => {
  assert.throws(() => writeLaunchOptions(SAMPLE, "a\nb"), /one line/);
  assert.throws(() => writeLaunchOptions(SAMPLE, "x".repeat(501)), /500/);
  assert.throws(() => writeLaunchOptions(SAMPLE, null), /text/);
});

test("throws when the file has no Apps section", () => {
  assert.throws(() => readLaunchOptions('"UserLocalConfigStore"\n{\n}\n'), /Apps/);
  assert.throws(() => writeLaunchOptions('"UserLocalConfigStore"\n{\n}\n', "x"), /Apps/);
});

test("builds the localconfig path from the SteamID64", () => {
  const p = localConfigPath("C:\\Steam", "76561198000000001");
  assert.ok(p.endsWith(require("node:path").join("userdata", "39734273", "config", "localconfig.vdf")));
});
