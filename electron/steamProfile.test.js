const test = require("node:test");
const assert = require("node:assert/strict");
const { parseProfileXml, fetchSummariesViaWebApi } = require("./steamProfile.cjs");

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

test("Web API summaries map persona name and an allowed avatar, and skip other hosts", async () => {
  const seen = [];
  const fakeFetch = async (url) => {
    seen.push(url);
    return jsonResponse({
      response: {
        players: [
          { steamid: "76561198000000001", personaname: "alpha", avatarfull: "https://avatars.akamai.steamstatic.com/a.jpg" },
          { steamid: "76561198000000002", personaname: "beta", avatarfull: "http://evil.example/b.jpg" },
        ],
      },
    });
  };
  const found = await fetchSummariesViaWebApi(["76561198000000001", "76561198000000002"], "KEY123", fakeFetch);
  assert.equal(seen.length, 1);
  assert.match(seen[0], /GetPlayerSummaries\/v2\/\?key=KEY123&steamids=76561198000000001,76561198000000002$/);
  assert.deepEqual(found.get("76561198000000001"), {
    profileName: "alpha",
    avatarUrl: "https://avatars.akamai.steamstatic.com/a.jpg",
  });
  assert.deepEqual(found.get("76561198000000002"), { profileName: "beta", avatarUrl: null });
});

test("Web API splits more than 100 SteamIDs into batches", async () => {
  const ids = Array.from({ length: 205 }, (_, i) => String(76561198000000000n + BigInt(i)));
  let calls = 0;
  const fakeFetch = async () => {
    calls += 1;
    return jsonResponse({ response: { players: [] } });
  };
  await fetchSummariesViaWebApi(ids, "K", fakeFetch);
  assert.equal(calls, 3);
});

test("Web API HTTP errors throw without the key in the message", async () => {
  const fakeFetch = async () => jsonResponse({}, 403);
  await assert.rejects(fetchSummariesViaWebApi(["76561198000000001"], "SECRETKEY", fakeFetch), (error) => {
    assert.equal(error.message, "Steam Web API returned HTTP 403");
    assert.ok(!error.message.includes("SECRETKEY"));
    return true;
  });
});

test("parses persona name and avatar from profile XML", () => {
  const xml = `<?xml version="1.0"?><profile><steamID><![CDATA[Ginger &amp; Co]]></steamID>
<avatarFull><![CDATA[https://avatars.steamstatic.com/abc_full.jpg]]></avatarFull></profile>`;
  assert.deepEqual(parseProfileXml(xml), {
    profileName: "Ginger & Co",
    avatarUrl: "https://avatars.steamstatic.com/abc_full.jpg",
  });
});

test("accepts Steam's akamai avatar host returned by the public XML", () => {
  const akamai = `<profile><steamID><![CDATA[gingerbottom]]></steamID><avatarFull><![CDATA[https://avatars.akamai.steamstatic.com/3cf_full.jpg]]></avatarFull></profile>`;
  assert.deepEqual(parseProfileXml(akamai), {
    profileName: "gingerbottom",
    avatarUrl: "https://avatars.akamai.steamstatic.com/3cf_full.jpg",
  });
});

test("accepts Steam's fastly avatar host and drops other hosts and plain http", () => {
  const fastly = `<profile><steamID>x</steamID><avatarFull><![CDATA[https://avatars.fastly.steamstatic.com/a_full.jpg]]></avatarFull></profile>`;
  assert.equal(parseProfileXml(fastly).avatarUrl, "https://avatars.fastly.steamstatic.com/a_full.jpg");
  const foreign = `<profile><steamID>x</steamID><avatarFull>https://evil.example/a.jpg</avatarFull></profile>`;
  assert.deepEqual(parseProfileXml(foreign), { profileName: "x", avatarUrl: null });
  const insecure = `<profile><steamID>x</steamID><avatarFull>http://avatars.steamstatic.com/a.jpg</avatarFull></profile>`;
  assert.equal(parseProfileXml(insecure).avatarUrl, null);
  assert.equal(parseProfileXml("<response><error>The specified profile could not be found.</error></response>"), null);
});
