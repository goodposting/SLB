"use strict";

// Does the live web-player bundle still yield usable TOTP secrets?
const { currentCode, decodeBundleSecret } = require("../src/totp");
const { config } = require("../src/config");

const UA = config().ua;

(async () => {
  const html = await (await fetch("https://open.spotify.com/", { headers: { "User-Agent": UA } })).text();
  console.log("html", html.length);
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((src) => /web-player/.test(src));
  console.log("bundles", scripts.length);
  let found = 0;
  for (const src of scripts) {
    const url = src.startsWith("http") ? src : "https://open.spotify.com" + src;
    const js = await (await fetch(url, { headers: { "User-Agent": UA } })).text();
    const re = /secret\s*:\s*['"]([^'"]{8,120})['"]\s*,\s*version\s*:\s*(\d+)/g;
    let m;
    while ((m = re.exec(js)) !== null) {
      found++;
      console.log("pattern hit version", m[2], "secret->", decodeBundleSecret(m[1]).slice(0, 12) + "...");
    }
    // Looser pattern: any 'secret' key near 'version'
    const loose = [...js.matchAll(/secret["']?\s*[:=]\s*["'][A-Za-z0-9+/=]{16,}["'][^}]{0,120}version["']?\s*[:=]\s*\d+/g)].slice(0, 3);
    console.log("bundle", url.split("/").pop(), "loose", loose.length);
  }
  console.log("candidates via currentCode:");
  const codes = await currentCode(UA);
  console.log(codes.slice(0, 3).map((c) => `v${c.version} ${c.code}`));
})().catch((e) => console.error("probe failed:", e.message));
