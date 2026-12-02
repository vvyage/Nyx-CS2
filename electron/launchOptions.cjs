// Reads and writes CS2 launch options in Steam's localconfig.vdf. Only the LaunchOptions value
// of Apps > 730 changes; every other byte of the file is kept as Steam wrote it.
const path = require("node:path");
const { accountIdFor } = require("./cs2Config.cjs");

const CS2_APP_ID = "730";
const MAX_LENGTH = 500;

function localConfigPath(steamRoot, steamId64) {
  return path.join(steamRoot, "userdata", accountIdFor(steamId64), "config", "localconfig.vdf");
}

// Splits Valve KeyValues text into quoted strings and braces, keeping offsets for in-place edits.
function lex(text) {
  const tokens = [];
  const re = /"((?:[^"\\]|\\.)*)"|([{}])/g;
  let match;
  while ((match = re.exec(text))) {
    if (match[2]) {
      tokens.push({ type: match[2], start: match.index, end: match.index + 1 });
    } else {
      tokens.push({
        type: "str",
        value: unescapeVdf(match[1]),
        start: match.index,
        end: match.index + match[0].length,
      });
    }
  }
  return tokens;
}

function unescapeVdf(raw) {
  const map = { n: "\n", t: "\t", "\\": "\\", '"': '"' };
  return raw.replace(/\\(.)/g, (_, c) => (c in map ? map[c] : c));
}

function escapeVdf(value) {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

// Builds a tree of { key, keyStart, value? , open?, close?, children? } nodes.
function parseTree(text) {
  const tokens = lex(text);
  let i = 0;
  function block() {
    const children = [];
    while (i < tokens.length) {
      const token = tokens[i];
      if (token.type === "}") return children;
      if (token.type !== "str") {
        i += 1;
        continue;
      }
      const keyToken = token;
      i += 1;
      const next = tokens[i];
      if (!next) break;
      if (next.type === "{") {
        const open = next;
        i += 1;
        const kids = block();
        const close = tokens[i];
        i += 1;
        children.push({ key: keyToken.value, keyStart: keyToken.start, open, close, children: kids });
      } else if (next.type === "str") {
        children.push({ key: keyToken.value, keyStart: keyToken.start, value: next });
        i += 1;
      }
    }
    return children;
  }
  return block();
}

function findChild(children, key) {
  const wanted = key.toLowerCase();
  return (children || []).find((child) => child.key.toLowerCase() === wanted) || null;
}

// Finds UserLocalConfigStore > Software > Valve > Steam > Apps. Key names are matched without case.
function appsNodeOf(tree) {
  let node = { children: tree };
  for (const key of ["UserLocalConfigStore", "Software", "Valve", "Steam", "Apps"]) {
    node = findChild(node.children, key);
    if (!node || !node.open) return null;
  }
  return node;
}

function appNodeOf(apps) {
  const node = findChild(apps.children, CS2_APP_ID);
  return node && node.open ? node : null;
}

function indentOf(text, offset) {
  const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
  const match = text.slice(lineStart, offset).match(/^[ \t]*/);
  return match ? match[0] : "";
}

// Returns the current launch options for CS2, or "" when none are set.
// Throws when the file has no Apps section.
function readLaunchOptions(text) {
  const apps = appsNodeOf(parseTree(text));
  if (!apps) throw new Error("Steam's config has no Apps section for this account.");
  const app = appNodeOf(apps);
  if (!app) return "";
  const option = findChild(app.children, "LaunchOptions");
  return option && option.value ? option.value.value : "";
}

// Returns the file text with CS2's LaunchOptions set to value. Creates the CS2 entry or the
// LaunchOptions line when they are missing. Throws on invalid input or a missing Apps section.
function writeLaunchOptions(text, value) {
  if (typeof value !== "string") throw new Error("Launch options must be text.");
  if (value.length > MAX_LENGTH) throw new Error(`Launch options must be ${MAX_LENGTH} characters or fewer.`);
  if (/[\r\n\0]/.test(value)) throw new Error("Launch options must be one line.");
  const apps = appsNodeOf(parseTree(text));
  if (!apps) throw new Error("Steam's config has no Apps section for this account.");
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const quoted = `"${escapeVdf(value)}"`;
  const app = appNodeOf(apps);

  if (app) {
    const option = findChild(app.children, "LaunchOptions");
    if (option && option.value) {
      const { start, end } = option.value;
      return text.slice(0, start) + quoted + text.slice(end);
    }
    const indent = indentOf(text, app.keyStart) + "\t";
    const line = `${newline}${indent}"LaunchOptions"\t\t${quoted}`;
    return text.slice(0, app.open.end) + line + text.slice(app.open.end);
  }

  const appsIndent = indentOf(text, apps.keyStart);
  const inner = appsIndent + "\t";
  const block = [
    "",
    `${inner}"${CS2_APP_ID}"`,
    `${inner}{`,
    `${inner}\t"LaunchOptions"\t\t${quoted}`,
    `${inner}}`,
  ].join(newline);
  return text.slice(0, apps.open.end) + block + text.slice(apps.open.end);
}

module.exports = {
  localConfigPath,
  readLaunchOptions,
  writeLaunchOptions,
  MAX_LENGTH,
};
