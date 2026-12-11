"use strict";

const crypto = require("node:crypto");
const { config, saveConfig } = require("./config");
const { httpText } = require("./http");

// Known-good secret/version from the web player bundle (rotates on deploys).
const STATIC_SECRET = "GM3TMMJTGYZTQNZVGM4DINJZHA4TGOBYGMZTCMRTGEYDSMJRHE4TEOBUG4YTCMRUGQ4DQOJUGQYTAMRRGA2TCMJSHE3TCMBY";
const STATIC_VERSION = 61;
const TOTP_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Decode(input) {
  const clean = String(input).replace(/=+$/, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

// The bundle stores an obfuscated secret: XOR each char with (index % 33 + 9),
// join the decimal digits, then base32 those bytes.
function decodeBundleSecret(cipher) {
  const transformed = [];
  for (let i = 0; i < cipher.length; i++) {
    transformed.push(cipher.charCodeAt(i) ^ ((i % 33) + 9));
  }
  const joined = transformed.join("");
  return base32Encode(Buffer.from(joined, "utf8"));
}

function hotp(key, counter, digits = 6) {
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const hmac = crypto.createHmac("sha1", key).update(buf).digest();
  const offset = hmac[19] & 0x0f;
  const code = ((hmac[offset] & 0x7f) << 24 |
    hmac[offset + 1] << 16 |
    hmac[offset + 2] << 8 |
    hmac[offset + 3]) % 10 ** digits;
  return String(code).padStart(digits, "0");
}

function totp(secretBase32, at = Date.now()) {
  return hotp(base32Decode(secretBase32), Math.floor(at / 1000 / 30));
}

// Scrape the current web-player bundle for fresh TOTP secrets. Best-effort:
// the static pair above is used whenever this fails.
async function discoverSecrets(ua, { force = false } = {}) {
  const cached = config().totp;
  if (!force && cached && Array.isArray(cached.secrets) && cached.secrets.length > 0 && Date.now() - cached.at < TOTP_CACHE_TTL_MS) {
    return cached.secrets;
  }

  const secrets = [];
  try {
    const html = await httpText("https://open.spotify.com/", {
      headers: { "User-Agent": ua, Accept: "text/html" },
      timeoutMs: 15000,
    });
    const scripts = [...String(html).matchAll(/<script[^>]+src="([^"]+)"/g)]
      .map((m) => m[1])
      .filter((src) => /web-player/.test(src));
    for (const src of scripts) {
      const url = src.startsWith("http") ? src : "https://open.spotify.com" + src;
      const js = await httpText(url, {
        headers: { "User-Agent": ua, Accept: "*/*" },
        timeoutMs: 20000,
      });
      const re = /secret\s*:\s*['"]([^'"]{8,120})['"]\s*,\s*version\s*:\s*(\d+)/g;
      let m;
      while ((m = re.exec(js)) !== null) {
        try {
          secrets.push({ secret: decodeBundleSecret(m[1]), version: Number(m[2]) });
        } catch {
          // A malformed candidate shouldn't kill discovery.
        }
      }
      if (secrets.length > 0) break;
    }
  } catch {
    // Network or markup change: fall back to the static pair.
  }

  if (secrets.length === 0) secrets.push({ secret: STATIC_SECRET, version: STATIC_VERSION });
  secrets.sort((a, b) => b.version - a.version);
  saveConfig({ totp: { at: Date.now(), secrets } });
  return secrets;
}

// Current code + version. Tries the newest discovered secret first.
async function currentCode(ua, options = {}) {
  const secrets = await discoverSecrets(ua, options);
  const now = Date.now();
  const candidates = [];
  for (const entry of secrets) {
    const code = totp(entry.secret, now);
    candidates.push({ code, version: entry.version, secret: entry.secret });
  }
  // Also include the previous 30s window, in case the server clock is behind.
  for (const entry of secrets.slice(0, 2)) {
    candidates.push({ code: totp(entry.secret, now - 30000), version: entry.version, secret: entry.secret });
  }
  return candidates;
}

module.exports = {
  STATIC_SECRET,
  STATIC_VERSION,
  base32Decode,
  base32Encode,
  decodeBundleSecret,
  hotp,
  totp,
  currentCode,
};
