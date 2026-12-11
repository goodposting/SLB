"use strict";

// One-time credential import. Reads an `sp_dc` already present on this machine
// (Chromium-family or Firefox cookie store), decrypting it with Windows DPAPI.
// This never launches or controls a browser, and SLB itself only does HTTP.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");

const home = os.homedir();
const local = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
const roaming = process.env.APPDATA || path.join(home, "AppData", "Roaming");

const CHROMIUM_STORES = [
  { name: "Spotify (Browser profile)", root: path.join(local, "Spotify"), cookies: path.join(local, "Spotify", "Browser", "Network", "Cookies") },
  { name: "Spotify (Default profile)", root: path.join(local, "Spotify"), cookies: path.join(local, "Spotify", "Default", "Network", "Cookies") },
  { name: "Edge", root: path.join(local, "Microsoft", "Edge", "User Data"), cookies: path.join(local, "Microsoft", "Edge", "User Data", "Default", "Network", "Cookies") },
  { name: "Chrome", root: path.join(local, "Google", "Chrome", "User Data"), cookies: path.join(local, "Google", "Chrome", "User Data", "Default", "Network", "Cookies") },
  { name: "Brave", root: path.join(local, "BraveSoftware", "Brave-Browser", "User Data"), cookies: path.join(local, "BraveSoftware", "Brave-Browser", "User Data", "Default", "Network", "Cookies") },
  { name: "Opera", root: path.join(roaming, "Opera Software", "Opera Stable"), cookies: path.join(roaming, "Opera Software", "Opera Stable", "Network", "Cookies") },
];

function dpapiUnprotect(base64) {
  const script = [
    "Add-Type -AssemblyName System.Security;",
    `$b=[Convert]::FromBase64String('${base64.replace(/'/g, "''")}');`,
    "$u=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser');",
    "[Convert]::ToBase64String($u)",
  ].join(" ");
  const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 15000,
  }).trim();
  return Buffer.from(out, "base64");
}

function chromiumKey(root) {
  const statePath = path.join(root, "Local State");
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  const encoded = state && state.os_crypt && state.os_crypt.encrypted_key;
  if (typeof encoded !== "string") throw new Error("no os_crypt key");
  const raw = Buffer.from(encoded, "base64");
  if (raw.subarray(0, 5).toString() === "DPAPI") {
    return dpapiUnprotect(raw.subarray(5).toString("base64"));
  }
  return raw;
}

function decryptChromiumValue(value, key) {
  if (!Buffer.isBuffer(value) || value.length < 15) return null;
  const prefix = value.subarray(0, 3).toString();
  if (prefix === "v20") {
    // App-bound encryption; the key lives in the browser process.
    return null;
  }
  if (prefix !== "v10" && prefix !== "v11") {
    return value.toString("utf8");
  }
  const nonce = value.subarray(3, 15);
  const payload = value.subarray(15);
  if (payload.length < 17) return null;
  const tag = payload.subarray(payload.length - 16);
  const ciphertext = payload.subarray(0, payload.length - 16);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.toString("utf8");
}

function findInChromium(store) {
  if (!fs.existsSync(store.cookies)) return null;
  const tmp = path.join(os.tmpdir(), `slb-cookies-${process.pid}-${Date.now()}.db`);
  try {
    fs.copyFileSync(store.cookies, tmp);
  } catch {
    return null; // Browser holds the DB with an exclusive lock.
  }
  try {
    const db = new DatabaseSync(tmp, { readOnly: true });
    const rows = db.prepare("select host_key, name, value, encrypted_value from cookies where name = 'sp_dc' and host_key like '%spotify.com%'").all();
    db.close();
    if (rows.length === 0) return null;
    const key = chromiumKey(store.root);
    for (const row of rows) {
      if (row.value) return { value: row.value, source: store.name };
      const decrypted = decryptChromiumValue(row.encrypted_value, key);
      if (decrypted) return { value: decrypted, source: store.name };
    }
    return null;
  } catch {
    return null;
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}

function findInFirefox() {
  const profiles = path.join(roaming, "Mozilla", "Firefox", "Profiles");
  if (!fs.existsSync(profiles)) return null;
  for (const entry of fs.readdirSync(profiles)) {
    const dbPath = path.join(profiles, entry, "cookies.sqlite");
    if (!fs.existsSync(dbPath)) continue;
    const tmp = path.join(os.tmpdir(), `slb-ff-${process.pid}-${Date.now()}.sqlite`);
    try {
      fs.copyFileSync(dbPath, tmp);
      const db = new DatabaseSync(tmp, { readOnly: true });
      const rows = db.prepare("select host, name, value from moz_cookies where name = 'sp_dc' and host like '%spotify.com%'").all();
      db.close();
      if (rows.length > 0 && rows[0].value) return { value: rows[0].value, source: "Firefox" };
    } catch {
      // Locked or unreadable profile.
    } finally {
      try { fs.unlinkSync(tmp); } catch {}
    }
  }
  return null;
}

function findSpDc() {
  for (const store of CHROMIUM_STORES) {
    const hit = findInChromium(store);
    if (hit) return hit;
  }
  return findInFirefox();
}

module.exports = { findSpDc, dpapiUnprotect, chromiumKey, decryptChromiumValue };
