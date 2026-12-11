"use strict";

// Validate each discovered TOTP pair against the token endpoint anonymously.
// 200 + isAnonymous proves the secret/version pair is still accepted.
const { base32Decode, hotp, decodeBundleSecret, STATIC_SECRET, STATIC_VERSION } = require("../src/totp");
const { config } = require("../src/config");

const UA = config().ua;

async function tryPair(secret, version) {
  const code = hotp(base32Decode(secret), Math.floor(Date.now() / 1000 / 30));
  const url = `https://open.spotify.com/api/token?reason=init&productType=web-player&totp=${code}&totpVer=${version}&totpServer=${code}`;
  const r = await fetch(url, {
    headers: {
      "User-Agent": UA,
      "App-Platform": "WebPlayer",
      Accept: "application/json",
      Referer: "https://open.spotify.com/",
    },
  });
  const text = await r.text();
  let anon = null;
  try { anon = JSON.parse(text).isAnonymous; } catch {}
  return { version, status: r.status, anon, text: text.slice(0, 80).replace(/\s+/g, " ") };
}

(async () => {
  const html = await (await fetch("https://open.spotify.com/", { headers: { "User-Agent": UA } })).text();
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]).filter((s) => /web-player/.test(s));
  const pairs = new Map();
  for (const src of scripts) {
    const js = await (await fetch(src.startsWith("http") ? src : "https://open.spotify.com" + src, { headers: { "User-Agent": UA } })).text();
    const re = /secret\s*:\s*['"]([^'"]{8,120})['"]\s*,\s*version\s*:\s*(\d+)/g;
    let m;
    while ((m = re.exec(js)) !== null) pairs.set(m[2] + ":" + m[1], { secret: decodeBundleSecret(m[1]), version: Number(m[2]) });
  }
  pairs.set("static", { secret: STATIC_SECRET, version: STATIC_VERSION });
  for (const [label, pair] of pairs) {
    console.log(label, JSON.stringify(await tryPair(pair.secret, pair.version)));
  }
})().catch((e) => console.error("fail", e.message));
