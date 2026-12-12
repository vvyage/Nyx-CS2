const test = require("node:test");
const assert = require("node:assert/strict");
const form = require("./profileForm.cjs");

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]);
const GIF = Buffer.from("GIF89a\x01\x00", "latin1");

test("cleanProfileInput trims values and normalises line endings in the summary", () => {
  const values = form.cleanProfileInput({ personaName: "  Nyx  ", realName: " Alex ", summary: "a\r\nb\rc " });
  assert.deepEqual(values, { personaName: "Nyx", realName: "Alex", summary: "a\nb\nc" });
});

test("cleanProfileInput allows empty real name and summary, but not an empty nickname", () => {
  assert.deepEqual(form.cleanProfileInput({ personaName: "Nyx" }), { personaName: "Nyx", realName: "", summary: "" });
  assert.throws(() => form.cleanProfileInput({ personaName: "   " }), /Nickname cannot be empty/);
});

test("cleanProfileInput enforces the length limits", () => {
  assert.throws(() => form.cleanProfileInput({ personaName: "x".repeat(65) }), /Nickname must be 64/);
  assert.throws(() => form.cleanProfileInput({ personaName: "a", realName: "x".repeat(33) }), /Real name must be 32/);
  assert.throws(() => form.cleanProfileInput({ personaName: "a", summary: "x".repeat(751) }), /Summary must be 750/);
  assert.equal(form.cleanProfileInput({ personaName: "x".repeat(64) }).personaName.length, 64);
});

test("cleanProfileInput rejects non-text values", () => {
  assert.throws(() => form.cleanProfileInput({ personaName: 5 }), /Nickname must be text/);
});

test("mergeProfileFields replaces only the editable fields and keeps the rest of the form", () => {
  const pairs = [
    ["sessionID", "old"],
    ["type", "other"],
    ["personaName", "Old name"],
    ["real_name", "Old real"],
    ["summary", "Old summary"],
    ["country", "GB"],
    ["hide_profile", "0"],
  ];
  const merged = form.mergeProfileFields(pairs, { personaName: "New", realName: "", summary: "Hi" }, "sid123");
  const map = Object.fromEntries(merged);
  assert.equal(map.personaName, "New");
  assert.equal(map.real_name, "");
  assert.equal(map.summary, "Hi");
  assert.equal(map.sessionID, "sid123");
  assert.equal(map.type, "profileSave");
  assert.equal(map.country, "GB");
  assert.equal(map.hide_profile, "0");
});

test("mergeProfileFields keeps repeated fields and adds missing ones once", () => {
  const pairs = [
    ["weblink_1_title", "a"],
    ["weblink_1_title", "b"],
  ];
  const merged = form.mergeProfileFields(pairs, { personaName: "N", realName: "", summary: "" }, "s");
  assert.deepEqual(merged.filter(([name]) => name === "weblink_1_title"), pairs);
  assert.equal(merged.filter(([name]) => name === "personaName").length, 1);
  assert.equal(merged.filter(([name]) => name === "sessionID").length, 1);
});

test("formBody encodes values as application/x-www-form-urlencoded", () => {
  const body = form.formBody([
    ["personaName", "a b&c"],
    ["summary", "line\nnext"],
  ]);
  assert.equal(body, "personaName=a+b%26c&summary=line%0Anext");
});

test("readJsonResult accepts success 1 or true", () => {
  assert.deepEqual(form.readJsonResult(200, '{"success":1}', "Failed."), { ok: true, message: null });
  assert.deepEqual(form.readJsonResult(200, '{"success":true}', "Failed."), { ok: true, message: null });
});

test("readJsonResult reports Steam's error message", () => {
  const result = form.readJsonResult(200, '{"success":2,"errmsg":"Name too long"}', "The profile was not saved.");
  assert.equal(result.ok, false);
  assert.equal(result.message, "The profile was not saved. Name too long");
});

test("readJsonResult never treats an unexpected answer as saved", () => {
  const notJson = form.readJsonResult(302, "<html>login</html>", "The profile was not saved.");
  assert.equal(notJson.ok, false);
  assert.match(notJson.message, /unexpected response \(HTTP 302\)/);
  const noSuccess = form.readJsonResult(200, "{}", "Failed.");
  assert.equal(noSuccess.ok, false);
  assert.match(noSuccess.message, /did not confirm/);
});

test("readJsonResult reads a result embedded in Steam's HTML uploader page", () => {
  const ok = '<html><head><title>Image Uploader</title></head><body><script>parent.done({"success":1});</script></body></html>';
  assert.deepEqual(form.readJsonResult(200, ok, "Failed.", "text/html"), { ok: true, message: null });
  const bad = '<html><title>Image Uploader</title><script>x({"success":2,"errmsg":"Bad image"})</script></html>';
  assert.equal(form.readJsonResult(200, bad, "Failed.", "text/html").message, "Failed. Bad image");
  const none = "<html><title>Image Uploader</title></html>";
  assert.equal(form.readJsonResult(200, none, "Failed.", "text/html").ok, false);
});

test("readJsonResult reads JavaScript-style and nested results in the uploader page", () => {
  const js = "<html><title>Image Uploader</title><script>window.parent.done({success: true, data: {x: 1}});</script></html>";
  assert.deepEqual(form.readJsonResult(200, js, "Failed.", "text/html"), { ok: true, message: null });
  const jsBad = "<script>done({success: false, 'errmsg': 'Bad image'})</script>";
  assert.equal(form.readJsonResult(200, jsBad, "Failed.", "text/html").message, "Failed. Bad image");
});

test("avatarPageUrl reads the new avatar from Steam's uploader page", () => {
  const page =
    "<html><title>Image Uploader</title><script>var my_parent = window.parent.document; " +
    "thisImg = my_parent.getElementById('avatar_icon_img'); " +
    "thisImg.src = 'https://avatars.akamai.steamstatic.com/4d0eb0306ff.jpg';</script></html>";
  assert.equal(form.avatarPageUrl(page), "https://avatars.akamai.steamstatic.com/4d0eb0306ff.jpg");
  assert.equal(form.avatarPageUrl("<html><title>Image Uploader</title></html>"), null);
});

test("readJsonResult shows redacted script text when no result is found", () => {
  const html = "<html><title>Image Uploader</title><script>var sessionid = 'abc123secret'; init();</script></html>";
  const result = form.readJsonResult(200, html, "The profile picture was not changed.", "text/html");
  assert.equal(result.ok, false);
  assert.match(result.message, /Script: "/);
  assert.match(result.message, /init\(\)/);
  assert.doesNotMatch(result.message, /abc123secret/);
});

test("readJsonResult shows a short, tag-free excerpt of a non-JSON answer", () => {
  const html = "<html><script>var x=1;</script><body><h1>Upload   failed</h1></body></html>";
  const result = form.readJsonResult(200, html, "The profile picture was not changed.", "text/html; charset=utf-8");
  assert.equal(result.ok, false);
  assert.match(result.message, /unexpected response \(HTTP 200\)/);
  assert.match(result.message, /text\/html/);
  assert.match(result.message, /Upload failed/);
  assert.doesNotMatch(result.message, /<script/);
  const long = form.readJsonResult(200, "a".repeat(500), "Failed.");
  assert.ok(long.message.length < 300);
});

test("imageMime detects PNG, JPEG, and GIF from the bytes", () => {
  assert.equal(form.imageMime(PNG), "image/png");
  assert.equal(form.imageMime(JPG), "image/jpeg");
  assert.equal(form.imageMime(GIF), "image/gif");
  assert.equal(form.imageMime(Buffer.from("%PDF-1.4")), null);
});

test("prepareAvatar uses the type from the bytes, not from a name or claim", () => {
  const avatar = form.prepareAvatar(JPG);
  assert.equal(avatar.mime, "image/jpeg");
  assert.equal(avatar.fileName, "avatar.jpg");
});

test("prepareSource accepts a large picture to crop, and refuses empty, oversized, and non-image files", () => {
  const source = form.prepareSource(Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024)]));
  assert.equal(source.mime, "image/png");
  assert.throws(() => form.prepareSource(Buffer.alloc(0)), /empty/);
  assert.throws(() => form.prepareSource(Buffer.from("not an image")), /PNG, JPG, or GIF/);
  const huge = Buffer.concat([PNG, Buffer.alloc(form.AVATAR_SOURCE_MAX_BYTES)]);
  assert.throws(() => form.prepareSource(huge), /too large/);
});

test("prepareAvatar refuses an oversized cropped picture and non-image bytes", () => {
  const big = Buffer.concat([PNG, Buffer.alloc(form.AVATAR_MAX_BYTES)]);
  assert.throws(() => form.prepareAvatar(big), /cropped picture is too large/);
  assert.throws(() => form.prepareAvatar(Buffer.from("not an image")), /PNG, JPG, or GIF/);
});

test("avatarFromDataUrl decodes a checked picture and rejects other input", () => {
  const dataUrl = `data:image/png;base64,${PNG.toString("base64")}`;
  const avatar = form.avatarFromDataUrl(dataUrl);
  assert.equal(avatar.mime, "image/png");
  assert.deepEqual(avatar.buffer, PNG);
  assert.throws(() => form.avatarFromDataUrl(null), /Choose a profile picture/);
  assert.throws(() => form.avatarFromDataUrl("data:text/plain;base64,@@"), /could not be read/);
  assert.throws(
    () => form.avatarFromDataUrl(`data:image/png;base64,${Buffer.from("hello").toString("base64")}`),
    /PNG, JPG, or GIF/,
  );
});

test("multipartBody wraps fields and the file in one boundary with the file bytes intact", () => {
  const multipart = form.multipartBody(
    [["sessionID", "abc"]],
    { field: "avatar", fileName: "avatar.png", mime: "image/png", buffer: PNG },
  );
  const boundary = /boundary=(.+)$/.exec(multipart.contentType)[1];
  const text = multipart.body.toString("latin1");
  assert.ok(text.includes(`--${boundary}\r\nContent-Disposition: form-data; name="sessionID"\r\n\r\nabc\r\n`));
  assert.ok(text.includes('name="avatar"; filename="avatar.png"'));
  assert.ok(text.includes("Content-Type: image/png"));
  assert.ok(multipart.body.includes(PNG));
  assert.ok(text.endsWith(`--${boundary}--\r\n`));
});

test("a field left undefined keeps the value Steam has", () => {
  const pairs = [
    ["personaName", "Old"],
    ["real_name", "Alex"],
    ["summary", "Hello"],
  ];
  const merged = form.mergeProfileFields(pairs, { personaName: "New" }, "sid");
  const map = Object.fromEntries(merged.filter(([name]) => name !== "sessionID" && name !== "type" && name !== "json"));
  assert.equal(map.personaName, "New");
  assert.equal(map.real_name, "Alex");
  assert.equal(map.summary, "Hello");
});
