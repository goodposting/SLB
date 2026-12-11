"use strict";

// Shape of the refusal: what exactly is in Spicy's 200 response for a bad token
// versus a real one, and what does src/spicy.js throw when it sees it?
const { config } = require("../src/config");
const { httpJson } = require("../src/http");
const { getToken } = require("../src/spotify");
const { spicyHeaders, API_BASE, querySpicy } = require("../src/spicy");

const TRACK = "1dXz9LsYZM1hXpHz6X3UYc";

async function raw(label, token) {
  const cfg = config();
  const res = await httpJson(`${API_BASE}/query`, {
    method: "POST",
    headers: spicyHeaders(cfg, token),
    body: JSON.stringify({
      queries: [{ operation: "lyrics", variables: { id: TRACK, auth: "SpicyLyrics-WebAuth" } }],
      client: { version: cfg.spicy_version },
    }),
    timeoutMs: 20000,
  });
  console.log(`\n=== ${label} (http ${res.status}, ${String(res.text).length} chars)`);
  const json = res.json;
  console.log("top keys:", json ? Object.keys(json) : null);
  if (json && Array.isArray(json.queries)) {
    console.log("queries:", json.queries.length);
    json.queries.forEach((job, index) => {
      const summary = { keys: Object.keys(job) };
      if (job.operationId !== undefined) summary.operationId = job.operationId;
      if (job.result) {
        summary.result = {
          keys: Object.keys(job.result),
          httpStatus: job.result.httpStatus,
          format: job.result.format,
          error: job.result.data && job.result.data.error,
        };
      }
      console.log(` [${index}]`, JSON.stringify(summary));
    });
  } else {
    console.log(String(res.text || "").slice(0, 500));
  }
}

(async () => {
  const real = await getToken();
  await raw("real token", real);
  await raw("fabricated token", "BQ" + "A".repeat(120));

  console.log("\n=== querySpicy(bad token) throws:");
  try {
    const result = await querySpicy("BQ" + "A".repeat(120), [
      { operation: "lyrics", variables: { id: TRACK, auth: "SpicyLyrics-WebAuth" } },
    ]);
    console.log("returned:", JSON.stringify({ httpStatus: result.httpStatus, error: result.data && result.data.error }));
  } catch (error) {
    console.log(error.message);
  }
})().catch((error) => console.error("FAIL", error.message));
