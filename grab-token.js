"use strict";

// Token fetcher. Reads the live web-player token from a Spotify client that is
// already running and stores it for SLB. Nothing is launched and nothing is
// configured: the client exposes its own devtools port (8088 with Spicetify),
// SLB only asks the page for the session it already has.
//
//   node grab-token.js          fetch + store
//   node grab-token.js --show   fetch + print, do not store
//
// With an sp_dc cookie on file this is unnecessary — `node slb.js login --dc`
// mints tokens forever. Use this when there is no cookie and Spotify is open.

const { findSpotifyPage, evaluate, DEFAULT_PORTS } = require("./src/cdp");
const { saveConfig } = require("./src/config");

const TOKEN_EXPRESSION = "Spicetify?.Platform?.AuthorizationAPI?.getState?.()?.token || null";

(async () => {
  const show = process.argv.includes("--show");
  const target = await findSpotifyPage();
  if (!target) {
    console.error("No Spotify devtools port. Start the Spotify client (Spicetify exposes 8088), then run again.");
    console.error(`Probed: ${DEFAULT_PORTS.join(", ")} (override with SLB_CDP_PORTS)`);
    process.exit(1);
  }

  const token = await evaluate(TOKEN_EXPRESSION);
  if (!token || typeof token.accessToken !== "string") {
    const hasSpicetify = await evaluate("typeof Spicetify");
    console.error(`Found the player page on port ${target.port}, but no token was readable (Spicetify=${hasSpicetify}).`);
    process.exit(1);
  }

  const expires = Number(token.accessTokenExpirationTimestampMs) || Date.now() + 50 * 60 * 1000;
  if (show) {
    console.log(token.accessToken);
    console.error(`port=${target.port} anonymous=${Boolean(token.isAnonymous)} until=${new Date(expires).toISOString()}`);
    return;
  }
  if (token.isAnonymous) {
    console.error("The local Spotify session is anonymous. Log in to the client first.");
    process.exit(1);
  }

  saveConfig({
    access_token: token.accessToken,
    token_expires_at: expires,
    token_is_anonymous: false,
  });
  const expiry = new Date(expires).toISOString();
  console.log(`token stored (${token.accessToken.length} chars, port ${target.port}, until ${expiry})`);
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
