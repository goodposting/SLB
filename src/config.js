"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const CONFIG_DIR = process.env.SLB_CONFIG_DIR ||
  path.join(process.env.APPDATA || path.join(os.homedir(), ".config"), "SLB");
const CONFIG_FILE = path.join(CONFIG_DIR, "config.json");
const CACHE_DIR = path.join(CONFIG_DIR, "cache");

const DEFAULT_CONFIG = {
  // Spotify session cookie. The only credential SLB needs. `slb login --dc`.
  sp_dc: "",
  // Cached web-player token, refreshed with sp_dc when it expires.
  access_token: "",
  token_expires_at: 0,
  // Spotify's web-player UA. The internal API refuses anything else.
  ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.80 Spotify/1.3.13.2972 Safari/537.36",
  // Spicy Lyrics client version header.
  spicy_version: "6.6.10",
  // Partner GraphQL persisted-query hashes (refreshed from the local xpui when possible).
  search_desktop_hash: "dd4baf2c2759133c5422531bda654eadd8363589991778e0496abb8b9d9a40bc",
  search_modal_hash: "9a79751378a306d87d9789fa0c4a8f7c7213891c47a3993a0d0b58ff26514e59",
  // TOTP secret cache.
  totp: null,
};

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function loadConfig() {
  let stored = {};
  try {
    stored = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  } catch {
    // Missing or unreadable config falls back to defaults.
  }
  return { ...DEFAULT_CONFIG, ...stored };
}

let cached = null;
function config() {
  if (!cached) cached = loadConfig();
  return cached;
}

function saveConfig(patch) {
  // Merge against what is on disk, not only this process's cache: a long-running
  // server and a CLI command may both write, and neither should clobber the other.
  cached = { ...loadConfig(), ...patch };
  ensureDir(CONFIG_DIR);
  const tmp = CONFIG_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(cached, null, 2));
  fs.renameSync(tmp, CONFIG_FILE);
  return cached;
}

function cachePath(name) {
  ensureDir(CACHE_DIR);
  return path.join(CACHE_DIR, name.replace(/[^a-zA-Z0-9._-]/g, "_") + ".json");
}

function readCache(name, ttlMs) {
  try {
    const entry = JSON.parse(fs.readFileSync(cachePath(name), "utf8"));
    if (ttlMs && Date.now() - entry.at > ttlMs) return null;
    return entry.value;
  } catch {
    return null;
  }
}

function writeCache(name, value) {
  try {
    fs.writeFileSync(cachePath(name), JSON.stringify({ at: Date.now(), value }));
  } catch {
    // Cache is best-effort.
  }
}

function listCache() {
  let names = [];
  try {
    names = fs.readdirSync(CACHE_DIR);
  } catch {
    return [];
  }
  const entries = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      const stat = fs.statSync(path.join(CACHE_DIR, name));
      entries.push({
        name: name.slice(0, -5),
        bytes: stat.size,
        at: stat.mtimeMs,
      });
    } catch {
      // Entry vanished between readdir and stat.
    }
  }
  return entries.sort((a, b) => b.at - a.at);
}

function clearCache() {
  let removed = 0;
  for (const entry of listCache()) {
    try {
      fs.unlinkSync(path.join(CACHE_DIR, entry.name + ".json"));
      removed++;
    } catch {
      // Leave what cannot be removed.
    }
  }
  return removed;
}

module.exports = {
  CONFIG_DIR,
  CONFIG_FILE,
  CACHE_DIR,
  config,
  saveConfig,
  readCache,
  writeCache,
  listCache,
  clearCache,
};
