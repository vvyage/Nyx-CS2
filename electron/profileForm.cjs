// Pure helpers for the Steam profile editor (Personalize). No Electron imports, so they can be
// unit-tested. profileEditor.cjs does the Steam requests and uses these helpers.

const crypto = require("node:crypto");

// Steam's limits for the editable fields. Steam enforces them too; these fail earlier.
const LIMITS = { personaName: 64, realName: 32, summary: 750 };
const LABELS = { personaName: "Nickname", realName: "Real name", summary: "Summary" };
// The picture the user picks can be large; the renderer crops it to a small square first.
const AVATAR_SOURCE_MAX_BYTES = 25 * 1024 * 1024;
// The cropped picture sent to Steam. The renderer exports a 512 px JPEG, far below this.
const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

// Trims the user's input and checks it. Returns { personaName, realName, summary }.
function cleanProfileInput(input) {
  const source = input && typeof input === "object" ? input : {};
  const values = {};
  for (const key of Object.keys(LIMITS)) {
    const raw = source[key];
    if (raw !== undefined && typeof raw !== "string") throw new Error(`${LABELS[key]} must be text.`);
    const normalised = (raw ?? "").replace(/\r\n?/g, "\n").trim();
    values[key] = normalised;
  }
  if (!values.personaName) throw new Error("Nickname cannot be empty.");
  for (const key of Object.keys(LIMITS)) {
    if (values[key].length > LIMITS[key]) {
      throw new Error(`${LABELS[key]} must be ${LIMITS[key]} characters or fewer.`);
    }
  }
  return values;
}

// Form field names Steam uses for the editable values.
const FORM_NAMES = { personaName: "personaName", realName: "real_name", summary: "summary" };

// The profile form is posted whole, so every field read from the page is sent back. Only the
// editable fields given in values, the session ID, and the form type are replaced. A field
// missing from values (undefined) keeps the value Steam has. Fields not on the page are
// appended. pairs is an array of [name, value].
function mergeProfileFields(pairs, values, sessionId) {
  const overrides = new Map();
  for (const key of Object.keys(FORM_NAMES)) {
    if (values[key] !== undefined) overrides.set(FORM_NAMES[key], values[key]);
  }
  overrides.set("sessionID", sessionId);
  overrides.set("type", "profileSave");
  overrides.set("json", "1");
  const out = [];
  const written = new Set();
  for (const [name, value] of pairs) {
    if (overrides.has(name)) {
      if (!written.has(name)) {
        out.push([name, overrides.get(name)]);
        written.add(name);
      }
      continue;
    }
    out.push([name, value]);
  }
  for (const [name, value] of overrides) {
    if (!written.has(name)) out.push([name, value]);
  }
  return out;
}

function formBody(pairs) {
  return new URLSearchParams(pairs).toString();
}

// A short, readable excerpt of a non-JSON answer, for diagnostics: scripts and tags removed,
// whitespace collapsed, capped at 160 characters.
function bodyExcerpt(text) {
  const plain = String(text || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > 160 ? `${plain.slice(0, 160)}...` : plain;
}

// Steam's image uploader answers with an HTML page that carries its result inside a script.
// Steam's avatar uploader answers with a page that sets the profile page's avatar image to the new
// picture: getElementById('avatar_icon_img').src = 'https://avatars...'. That assignment is the success
// signal. Returns the new avatar URL, or null when the page has no such assignment.
function avatarPageUrl(text) {
  const match = /getElementById\(\s*['"]avatar_icon_img['"]\s*\)[\s\S]{0,300}?\.src\s*=\s*['"](https:\/\/[^'"\s]+)['"]/.exec(
    String(text || ""),
  );
  return match ? match[1] : null;
}

// Reads the result from the page's script text. Accepts JSON-style ("success":1) and JavaScript-style
// (success: true, 'errmsg': 'x') keys, so it does not depend on the object being strict JSON.
// Returns { success, errmsg } or null when no success assignment is found.
function embeddedResult(text) {
  const source = String(text || "");
  const success = /["']?success["']?\s*[:=]\s*(-?\d+|true|false|"[^"]*"|'[^']*')/i.exec(source);
  if (!success) return null;
  const raw = success[1].replace(/^["']|["']$/g, "").toLowerCase();
  const error = /["']?errmsg["']?\s*[:=]\s*["']([^"']*)["']/i.exec(source);
  return {
    success: raw === "true" || raw === "1" ? 1 : Number(raw) || 0,
    errmsg: error ? error[1] : undefined,
  };
}

// The script text of an HTML page, with anything that looks like a session id removed, for diagnostics.
function scriptExcerpt(text) {
  const scripts = [...String(text || "").matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  const plain = scripts
    .join(" ")
    .replace(/sessionid["'\s:=]+[^\s"',;)}]+/gi, "sessionid=[removed]")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > 160 ? `${plain.slice(0, 160)}...` : plain;
}

// Reads Steam's JSON answer. Steam signals success with success: 1 (or true) and may give an
// errmsg. Anything else is a failure, so an unexpected answer is never reported as saved.
// When the answer is not JSON, the script result is tried first; otherwise the message shows the
// status, content type, and short excerpts of the body and scripts.
function readJsonResult(status, text, what, contentType) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    const embedded = embeddedResult(text);
    if (embedded) return readParsed(embedded, what);
    const type = contentType ? `, ${String(contentType).split(";")[0].trim()}` : "";
    const excerpt = bodyExcerpt(text);
    const scripts = scriptExcerpt(text);
    const shown = [
      excerpt ? ` Body${type}: "${excerpt}"` : type ? ` Content${type}.` : "",
      scripts ? ` Script: "${scripts}"` : "",
    ].join("");
    return {
      ok: false,
      message: `${what} Steam returned an unexpected response (HTTP ${status}).${shown}`,
    };
  }
  return readParsed(data, what);
}

function readParsed(data, what) {
  if (data && (data.success === 1 || data.success === true)) return { ok: true, message: null };
  const detail = data && typeof data.errmsg === "string" && data.errmsg.trim() ? data.errmsg.trim() : null;
  return { ok: false, message: detail ? `${what} ${detail}` : `${what} Steam did not confirm the change.` };
}

// Detects PNG, JPEG, or GIF from the file's first bytes. Returns the MIME type, or null.
function imageMime(buffer) {
  if (buffer.length >= 4 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return "image/png";
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString("latin1") === "GIF8") return "image/gif";
  return null;
}

const EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif" };

function checkImage(buffer) {
  const mime = imageMime(buffer);
  if (!mime) throw new Error("The profile picture must be a PNG, JPG, or GIF image.");
  return { buffer, mime, fileName: `avatar.${EXTENSIONS[mime]}` };
}

// Checks a picture file the user picked, before it is cropped. Returns { buffer, mime, fileName }.
// The type comes from the bytes, not the name.
function prepareSource(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error("The picture file is empty.");
  if (buffer.length > AVATAR_SOURCE_MAX_BYTES) throw new Error("That picture is too large. Choose a smaller file.");
  return checkImage(buffer);
}

// Checks the cropped picture right before it is uploaded to Steam.
function prepareAvatar(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error("The picture file is empty.");
  if (buffer.length > AVATAR_MAX_BYTES) throw new Error("The cropped picture is too large.");
  return checkImage(buffer);
}

// Reads a data: URL from the renderer (the chosen picture) and checks it like a file.
function avatarFromDataUrl(dataUrl) {
  if (typeof dataUrl !== "string") throw new Error("Choose a profile picture first.");
  const match = /^data:[a-z/+.-]+;base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl);
  if (!match) throw new Error("The profile picture could not be read.");
  return prepareAvatar(Buffer.from(match[1], "base64"));
}

// multipart/form-data body with text fields and one file. Returns { body, contentType }.
function multipartBody(fields, file) {
  const boundary = `----NyxBoundary${crypto.randomBytes(12).toString("hex")}`;
  const chunks = [];
  for (const [name, value] of fields) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.fileName}"\r\nContent-Type: ${file.mime}\r\n\r\n`,
    ),
    file.buffer,
    Buffer.from("\r\n"),
    Buffer.from(`--${boundary}--\r\n`),
  );
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

module.exports = {
  LIMITS,
  AVATAR_SOURCE_MAX_BYTES,
  AVATAR_MAX_BYTES,
  cleanProfileInput,
  mergeProfileFields,
  formBody,
  readJsonResult,
  avatarPageUrl,
  imageMime,
  prepareSource,
  prepareAvatar,
  avatarFromDataUrl,
  multipartBody,
};
