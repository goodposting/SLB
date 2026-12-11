"use strict";

// Does the Spicy API gate on the client version header?
const { getToken } = require("../src/spotify");

const cfgVersion = require("../src/config").config().spicy_version;
const UA = require("../src/config").config().ua;

async function probe(version) {
  const token = await getToken();
  const r = await fetch("https://api.spicylyrics.org/query", {
    method: "POST",
    headers: {
      "User-Agent": UA,
      Accept: "*/*",
      Origin: "https://xpui.app.spotify.com",
      Referer: "https://xpui.app.spotify.com/",
      "X-mode": "2",
      "Content-Type": "application/json",
      "SpicyLyrics-Version": version,
      Authorization: token,
      "SpicyLyrics-WebAuth": `Bearer ${token}`,
    },
    body: JSON.stringify({
      queries: [{ operation: "lyrics", variables: { id: "1dXz9LsYZM1hXpHz6X3UYc", auth: "SpicyLyrics-WebAuth" } }],
      client: { version },
    }),
  });
  const text = await r.text();
  let status = null;
  try { status = JSON.parse(text).queries?.[0]?.result?.httpStatus; } catch {}
  return { version, http: r.status, resultStatus: status, head: text.slice(0, 120).replace(/\s+/g, " ") };
}

(async () => {
  for (const version of [cfgVersion, "6.0.0", "5.0.0", "1.0.0"]) {
    console.log(JSON.stringify(await probe(version)));
  }
})().catch((e) => console.error(e.message));
