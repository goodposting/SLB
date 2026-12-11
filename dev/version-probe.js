"use strict";

// Which extension version is the running client on, what does the API say the
// current version is, and is SLB using the same token the page holds?
const { evaluate } = require("../src/cdp");
const { config } = require("../src/config");
const { getToken } = require("../src/spotify");
const { httpJson } = require("../src/http");
const { spicyHeaders } = require("../src/spicy");

const FP = (v) => (typeof v === "string" && v.length > 16 ? `${v.slice(0, 6)}…${v.slice(-4)} (${v.length})` : String(v));

(async () => {
  const page = await evaluate(`(() => {
    const meta = window._spicy_lyrics_metadata || {};
    const token = Spicetify?.Platform?.AuthorizationAPI?.getState?.()?.token?.accessToken || null;
    return {
      loaded: meta.LoadedVersion || null,
      meta: Object.keys(meta),
      versionStore: (window.__spicyLyricsVersion || null),
      token,
    };
  })()`);
  console.log("page version", page && page.loaded, "keys", page && page.meta);
  const cfg = config();
  const mine = await getToken();
  console.log("token config", FP(mine), "page", FP(page && page.token), "same", page && page.token === mine);

  const res = await httpJson("https://api.spicylyrics.org/query", {
    method: "POST",
    headers: spicyHeaders(cfg, mine),
    body: JSON.stringify({ queries: [{ operation: "ext_version" }], client: { version: cfg.spicy_version } }),
    timeoutMs: 20000,
  });
  console.log("ext_version http", res.status, JSON.stringify(res.json).slice(0, 500));
})().catch((error) => console.error("FAIL", error.message));
