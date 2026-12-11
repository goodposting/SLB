#!/usr/bin/env node
"use strict";

// SLB — request-only word-synced lyrics.
// No browser, no headless automation: one sp_dc cookie, a TOTP token, one POST.

const fs = require("node:fs");
const { config, saveConfig, CONFIG_FILE, listCache, clearCache } = require("./src/config");
const { getToken, refreshToken, readLocalPlayerToken, mintTokenFromDc, searchTracks, resolveTrack, parseTrackId, tokenIsFresh } = require("./src/spotify");
const { toText, toLrc, currentWordAt, timestamp } = require("./src/lyrics");
const { resolveLyrics } = require("./src/library");
const { runServe } = require("./src/serve");
const { runBridge } = require("./src/bridge");
const { runDoctor } = require("./src/doctor");
const debug = require("./src/debug");
const pkg = require("./package.json");

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const name = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[name] = next;
        i++;
      } else {
        flags[name] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

async function cmdStatus() {
  const cfg = config();
  const hashAge = cfg.search_hashes && cfg.search_hashes.at
    ? `${Math.round((Date.now() - cfg.search_hashes.at) / 60000)} min ago`
    : "not mined yet";
  const totp = cfg.totp && Array.isArray(cfg.totp.secrets) && cfg.totp.secrets.length
    ? `v${cfg.totp.secrets[0].version} (${cfg.totp.secrets.length} candidate${cfg.totp.secrets.length === 1 ? "" : "s"})`
    : "will discover on first mint";
  const lines = [
    `config      ${CONFIG_FILE}`,
    `sp_dc       ${cfg.sp_dc ? `set (${cfg.sp_dc.length} chars)` : "missing"}`,
    `token       ${cfg.access_token ? `set (${cfg.access_token.length} chars${cfg.token_is_anonymous ? ", anonymous" : ""})` : "missing"}`,
    `token fresh ${tokenIsFresh(cfg) ? "yes" : "no"}`,
    `expires     ${cfg.token_expires_at ? new Date(cfg.token_expires_at).toISOString() : "-"}`,
    `spicy ver   ${cfg.spicy_version}`,
    `hashes      ${hashAge} (searchDesktop ${cfg.search_desktop_hash.slice(0, 8)}…)`,
    `totp        ${totp}`,
  ];
  console.log(lines.join("\n"));
}

async function cmdLogin(flags) {
  let dc = typeof flags.dc === "string" ? flags.dc.trim() : "";
  if (!dc && flags.import) {
    const { findSpDc } = require("./src/cookies");
    const hit = findSpDc();
    if (!hit) {
      fail("No readable cookie store. Spotify/Chrome/Edge hold the cookie DB locked while running. Pass the cookie with --dc.");
      return;
    }
    dc = hit.value;
    console.log(`imported sp_dc from ${hit.source}`);
  }
  if (!dc && process.env.SLB_SP_DC) dc = process.env.SLB_SP_DC.trim();
  if (!dc) {
    fail("Usage: node slb.js login --dc <sp_dc>   (or --import)");
    return;
  }
  saveConfig({ sp_dc: dc, access_token: "", token_expires_at: 0 });
  const minted = await mintTokenFromDc(dc);
  if (minted.token_is_anonymous) {
    fail("That sp_dc is not logged in: Spotify returned an anonymous token.");
    return;
  }
  saveConfig({
    access_token: minted.access_token,
    token_expires_at: minted.token_expires_at,
    token_is_anonymous: false,
  });
  console.log(`logged in, token valid until ${new Date(minted.token_expires_at).toISOString()}`);
}

async function resolveFromArgs(args, flags) {
  const direct = parseTrackId(args.join(" "));
  if (direct) return { id: direct, track: null };
  const title = typeof flags.title === "string" ? flags.title : args.join(" ");
  if (!title) throw new Error("Give a track id, a Spotify URL, or words to search.");
  const track = await resolveTrack({
    title,
    artist: typeof flags.artist === "string" ? flags.artist : "",
    durationMs: Number(flags.durationMs) || 0,
  });
  if (!track) throw new Error(`No match for "${title}".`);
  return { id: track.id, track };
}

async function cmdSearch(query, flags) {
  if (!query) {
    fail("Usage: node slb.js search <words>");
    return;
  }
  const limit = Number(flags.limit) || 8;
  const tracks = await searchTracks(query, { limit });
  if (tracks.length === 0) {
    console.log("no results");
    return;
  }
  for (const track of tracks) {
    const mins = Math.floor(track.durationMs / 60000);
    const secs = String(Math.floor((track.durationMs % 60000) / 1000)).padStart(2, "0");
    console.log(`${track.id}  ${mins}:${secs}  ${track.name}${track.artists.length ? " — " + track.artists.join(", ") : ""}`);
  }
}

async function cmdLyrics(args, flags) {
  const { id, track } = await resolveFromArgs(args, flags);
  if (track) console.error(`resolved ${id} — ${track.name}${track.artists.length ? " / " + track.artists.join(", ") : ""}`);
  const bundle = await resolveLyrics({
    id,
    title: track ? track.name : (typeof flags.title === "string" ? flags.title : ""),
    artist: track ? track.artists.join(", ") : (typeof flags.artist === "string" ? flags.artist : ""),
    album: track ? track.album : "",
    durationMs: track ? track.durationMs : Number(flags.durationMs) || 0,
    force: Boolean(flags.force),
  });
  const normalized = bundle.normalized;
  if (!flags.json && !flags.lrc && typeof flags.out !== "string") {
    console.error(`provider ${bundle.provider}${bundle.source ? "/" + bundle.source : ""} · ${normalized.lineCount} lines / ${normalized.wordCount} words`);
  }

  if (flags.json) {
    console.log(JSON.stringify(normalized, null, 2));
    return;
  }
  if (flags.lrc) {
    console.log(toLrc(normalized));
    return;
  }
  if (typeof flags.out === "string") {
    fs.writeFileSync(flags.out, JSON.stringify(normalized, null, 2));
    console.log(`wrote ${flags.out} (${normalized.lineCount} lines, ${normalized.wordCount} words, provider ${bundle.provider})`);
    return;
  }
  console.log(toText(normalized, { words: Boolean(flags.words) || true }));
}

function cmdCache(flags) {
  if (flags.clear) {
    const removed = clearCache();
    console.log(`cleared ${removed} cache entr${removed === 1 ? "y" : "ies"}`);
    return;
  }
  const entries = listCache();
  if (entries.length === 0) {
    console.log("cache is empty");
    return;
  }
  for (const entry of entries) {
    const ageMin = Math.round((Date.now() - entry.at) / 60000);
    console.log(`${entry.name.padEnd(38)} ${(entry.bytes / 1024).toFixed(1).padStart(7)} KB  ${ageMin} min old`);
  }
  const bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  console.log(`${entries.length} entries, ${(bytes / 1024).toFixed(1)} KB total`);
}

// Scripted sync check: walk the decoded timings like a client clock and print
// every word activation, plus a fixed-position probe for eyeballing.
async function cmdSync(args, flags) {
  const { id, track } = await resolveFromArgs(args, flags);
  if (track) console.log(`resolved ${id} — ${track.name}`);
  const bundle = await resolveLyrics({
    id,
    title: track ? track.name : (typeof flags.title === "string" ? flags.title : ""),
    artist: track ? track.artists.join(", ") : (typeof flags.artist === "string" ? flags.artist : ""),
    album: track ? track.album : "",
    durationMs: track ? track.durationMs : Number(flags.durationMs) || 0,
    force: Boolean(flags.force),
  });
  const normalized = bundle.normalized;
  console.log(`provider ${bundle.provider}${bundle.source ? "/" + bundle.source : ""}${bundle.clientCache ? " (client cache)" : ""}`);
  const step = Math.max(10, Number(flags.step) || 100);
  const until = normalized.endMs > 0 ? normalized.endMs : normalized.lines[normalized.lines.length - 1].endMs;

  let lastWord = null;
  let lastLine = null;
  let activations = 0;
  const problems = [];

  for (let t = 0; t <= until; t += step) {
    const hit = currentWordAt(normalized, t);
    if (hit && hit.word !== lastWord) {
      if (lastLine !== null && hit.line !== lastLine && hit.line.startMs < lastLine.startMs) {
        problems.push(`line order flips at ${timestamp(t)}`);
      }
      const drift = t - hit.word.startMs;
      if (drift > step) problems.push(`late activation ${hit.word.text} at ${timestamp(t)} (+${drift}ms)`);
      console.log(`${timestamp(t)}  ${hit.line.text}  ->  [${hit.word.text}]`);
      lastWord = hit.word;
      lastLine = hit.line;
      activations++;
    }
  }

  const overlaps = [];
  for (const line of normalized.lines) {
    let prevEnd = -1;
    for (const word of line.words) {
      if (word.endMs <= word.startMs) problems.push(`zero-length word "${word.text}" @ ${timestamp(word.startMs)}`);
      if (word.startMs < prevEnd - 50) overlaps.push(`${line.text}: "${word.text}" starts before previous ends`);
      prevEnd = Math.max(prevEnd, word.endMs);
    }
  }

  console.log("");
  console.log(`lines ${normalized.lineCount}  words ${normalized.wordCount}  activations ${activations}  span ${timestamp(0)}..${timestamp(until)}`);
  console.log(problems.length === 0 ? "timing: clean" : `timing problems (${problems.length}):`);
  for (const problem of problems.slice(0, 20)) console.log("  " + problem);
  if (overlaps.length > 0) {
    console.log(`overlaps (${overlaps.length}):`);
    for (const overlap of overlaps.slice(0, 10)) console.log("  " + overlap);
  }
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  if (flags.debug) process.env.SLB_DEBUG = "1";
  const command = positional.shift() || "status";
  if (flags.version || command === "version") {
    console.log(`${pkg.name} ${pkg.version} (node ${process.version})`);
    return;
  }
  try {
    switch (command) {
      case "status": return await cmdStatus();
      case "login": return await cmdLogin(flags);
      case "search": return await cmdSearch(positional.join(" "), flags);
      case "lyrics": return await cmdLyrics(positional, flags);
      case "sync": return await cmdSync(positional, flags);
      case "doctor": return await runDoctor({ live: Boolean(flags.live), port: Number(flags.port) || 8788 });
      case "cache": return cmdCache(flags);
      case "logout": {
        saveConfig({ sp_dc: "", access_token: "", token_expires_at: 0, token_is_anonymous: false, token_client_id: "" });
        console.log("local credentials cleared (sp_dc and cached token).");
        console.log("To revoke the session itself, log out of open.spotify.com or use 'Log out everywhere' in the account page.");
        return;
      }
      case "serve": return runServe({ port: Number(flags.port) || 8788 });
      case "bridge": return await runBridge({ port: Number(flags.port) || 8787, once: Boolean(flags.once), intervalMs: Number(flags.interval) || 800 });
      case "token": {
        if (flags.client) {
          const live = await readLocalPlayerToken();
          if (!live) {
            fail("No live token: Spotify is not exposing a devtools port. Open the client, or log in with --dc <sp_dc>.");
            return;
          }
          const expires = Number(live.accessTokenExpirationTimestampMs) || Date.now() + 50 * 60 * 1000;
          saveConfig({
            access_token: live.accessToken,
            token_expires_at: expires,
            token_is_anonymous: Boolean(live.isAnonymous),
          });
          console.log(`token stored (${live.accessToken.length} chars, anonymous=${Boolean(live.isAnonymous)}, until ${new Date(expires).toISOString()})`);
          return;
        }
        const token = await getToken({ force: Boolean(flags.force) });
        console.log(token);
        return;
      }
      default:
        console.log("commands: status | doctor | login | logout | search | lyrics | sync | serve | bridge | token | cache | version");
        console.log("every command accepts --debug for a request trace on stderr");
    }
  } catch (error) {
    debug.log("cli", `${command} failed`, error.message);
    fail(error.message);
  }
}

main();
