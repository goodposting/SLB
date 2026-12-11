"use strict";

// Opt-in tracing. Enabled with SLB_DEBUG=1 (or --debug on the CLI), written to
// stderr so stdout stays machine-readable (JSON, LRC, token output).
//
// Secrets never reach a log line: tokens and cookies are reduced to a
// fingerprint first, so a trace can be pasted into an issue without leaking a
// session. Set NO_COLOR=1 to drop the ANSI prefixes.

let startedAt = Date.now();

function enabled() {
  const value = String(process.env.SLB_DEBUG || "").toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

function useColor() {
  return Boolean(process.stderr.isTTY) && !process.env.NO_COLOR;
}

function paint(code, text) {
  return useColor() ? `\x1b[${code}m${text}\x1b[0m` : text;
}

function elapsed() {
  return `${((Date.now() - startedAt) / 1000).toFixed(3)}s`;
}

// First six and last four characters only. Enough to tell two tokens apart in a
// trace, not enough to use one.
function fingerprint(value) {
  const text = String(value || "");
  if (!text) return "(none)";
  if (text.length <= 14) return `${text.slice(0, 2)}…(${text.length})`;
  return `${text.slice(0, 6)}…${text.slice(-4)} (${text.length})`;
}

const SECRET_KEYS = /^(sp_dc|sp_t|access_token|token|authorization|webauth|cookie|set-cookie|spicylyrics-webauth)$/i;

function redact(value, depth = 0) {
  if (depth > 4) return "[deep]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return value.length > 160 ? `${value.slice(0, 160)}…` : value;
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((entry) => redact(entry, depth + 1));
  const out = {};
  for (const [key, entry] of Object.entries(value)) {
    if (SECRET_KEYS.test(key)) out[key] = fingerprint(entry);
    else out[key] = redact(entry, depth + 1);
  }
  return out;
}

function log(scope, message, data) {
  if (!enabled()) return;
  const head = `${paint("2", elapsed())} ${paint("36", "slb:" + scope)}`;
  let line = `${head} ${message}`;
  if (data !== undefined) {
    const text = typeof data === "string" ? data : JSON.stringify(redact(data));
    line += ` ${paint("2", text)}`;
  }
  process.stderr.write(line + "\n");
}

// Wraps an async step and reports its duration; the result is passed through
// untouched, errors are rethrown after being logged.
async function timed(scope, label, fn) {
  if (!enabled()) return fn();
  const started = process.hrtime.bigint();
  try {
    const result = await fn();
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    log(scope, `${label} ok`, `${ms.toFixed(1)}ms`);
    return result;
  } catch (error) {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    log(scope, `${label} failed`, `${ms.toFixed(1)}ms ${error.message}`);
    throw error;
  }
}

// Strip credentials from a URL before it is printed: the token endpoint carries
// a TOTP in the query string, and query tokens are just as sensitive as headers.
function safeUrl(input) {
  try {
    const url = new URL(String(input));
    for (const key of ["totp", "totpServer", "access_token", "token", "code"]) {
      if (url.searchParams.has(key)) url.searchParams.set(key, "***");
    }
    return `${url.origin}${url.pathname}${url.search}`;
  } catch {
    return String(input);
  }
}

module.exports = {
  enabled,
  log,
  timed,
  fingerprint,
  redact,
  safeUrl,
};
