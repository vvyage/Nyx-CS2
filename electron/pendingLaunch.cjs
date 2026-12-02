const fs = require("node:fs");
const path = require("node:path");
const { isLaunchOptionsText } = require("./settings.cjs");

// Per-account launch option saves that were made while Steam was running. They are written
// once Steam is closed. Shape: { "<steamid64>": { value, queuedAt } }. Only one pending save per
// account: a newer save replaces the older one.

const STEAM_ID = /^\d{17}$/;

function emptyQueue() {
  return {};
}

// Reads the queue file. A missing or unreadable file is an empty queue; bad entries are dropped.
function loadQueue(file) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return emptyQueue();
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return emptyQueue();
  const queue = emptyQueue();
  for (const [steamId64, entry] of Object.entries(parsed)) {
    if (!STEAM_ID.test(steamId64) || !entry || typeof entry !== "object") continue;
    if (!isLaunchOptionsText(entry.value)) continue;
    queue[steamId64] = { value: entry.value, queuedAt: typeof entry.queuedAt === "string" ? entry.queuedAt : "" };
  }
  return queue;
}

// Writes the queue file atomically (temp file, then rename). An empty queue removes the file.
function saveQueue(file, queue) {
  if (Object.keys(queue).length === 0) {
    fs.rmSync(file, { force: true });
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(queue, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

// Returns a new queue with the save for this account set to value. Throws on bad input.
function queueSave(queue, steamId64, value, now = new Date()) {
  if (!STEAM_ID.test(String(steamId64))) throw new Error("Account ID is not valid.");
  if (!isLaunchOptionsText(value)) throw new Error("Launch options must be one line of up to 500 characters.");
  return { ...queue, [steamId64]: { value, queuedAt: now.toISOString() } };
}

// Returns a new queue without the save for this account.
function dequeueSave(queue, steamId64) {
  const next = { ...queue };
  delete next[steamId64];
  return next;
}

// The queued value for this account, or null when nothing is queued.
function pendingValue(queue, steamId64) {
  return queue[steamId64]?.value ?? null;
}

module.exports = { loadQueue, saveQueue, queueSave, dequeueSave, pendingValue };
