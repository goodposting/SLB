"use strict";

// What Spicy answers for bad credentials. Same lyrics query, different tokens:
// real, tampered, fabricated, truncated, anonymous, empty, omitted.
const { config } = require("../src/config");
const { httpJson } = require("../src/http");
const { getToken, mintAnonymousToken } = require("../src/spotify");
const { spicyHeaders, API_BASE } = require("../src/spicy");

const TRACK = "1dXz9LsYZM1hXpHz6X3UYc";

function flip(token) {
  const at = Math.floor(token.length / 2);
  return token.slice(0, at) + (token[at] === "A" ? "B" : "A") + token.slice(at + 1);
}

async function ask(label, token, { omitAuth = false } = {}) {
  const cfg = config();
  const headers = spicyHeaders(cfg, token);
  if (omitAuth) {
    delete headers.Authorization;
    delete headers["SpicyLyrics-WebAuth"];
  }
  const started = Date.now();
  const res = await httpJson(`${API_BASE}/query`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      queries: [{ operation: "lyrics", variables: { id: TRACK, auth: "SpicyLyrics-WebAuth" } }],
      client: { version: cfg.spicy_version },
    }),
    timeoutMs: 20000,
  });
  const elapsed = Date.now() - started;
  const jobs = (res.json && res.json.queries) || [];
  const job = jobs.find((entry) => entry && entry.operationId === "0") || null;
  const result = job && job.result ? job.result : null;
  const dataBytes = result && result.data ? JSON.stringify(result.data).length : 0;
  const error = result && result.data && result.data.error ? result.data.error : "-";
  console.log([
    label.padEnd(22),
    `req=${res.status}`,
    `spicy=${result ? result.httpStatus : "none"}`,
    `error=${error}`,
    `data=${dataBytes}B`,
    `${elapsed}ms`,
  ].join("  "));
  if (!result) {
    console.log("  body:", String(res.text || "").replace(/\s+/g, " ").slice(0, 220));
  }
}

(async () => {
  const real = await getToken();
  const anon = await mintAnonymousToken(config());
  console.log("lengths:", { real: real.length, anonymous: anon ? anon.access_token.length : 0 });
  console.log("");
  await ask("real session", real);
  await ask("one char flipped", flip(real));
  await ask("fabricated", "BQ" + "A".repeat(120));
  await ask("truncated", real.slice(0, 20));
  if (anon) await ask("anonymous", anon.access_token);
  await ask("empty string", "");
  await ask("headers omitted", "", { omitAuth: true });
})().catch((error) => console.error("FAIL", error.message));
