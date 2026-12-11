"use strict";

// Small request helper. Node's global fetch is used throughout; this adds a
// timeout and returns text for every status so callers can inspect refusals.
// With SLB_DEBUG=1 every request logs method, URL, status, and duration.

const debug = require("./debug");

async function httpText(url, options = {}) {
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 20000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const method = String(options.method || "GET").toUpperCase();
  const safe = debug.safeUrl(url);
  const started = Date.now();
  debug.log("http", `-> ${method} ${safe}`);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    const text = await response.text();
    debug.log("http", `<- ${response.status} ${method} ${safe}`, {
      ms: Date.now() - started,
      bytes: text.length,
      auth: options.headers && options.headers.Authorization
        ? debug.fingerprint(options.headers.Authorization)
        : undefined,
    });
    return { status: response.status, text, headers: response.headers, url: response.url };
  } catch (error) {
    const aborted = error && (error.name === "AbortError" || error.code === "ABORT_ERR");
    debug.log("http", `xx ${method} ${safe}`, `${Date.now() - started}ms ${aborted ? "timeout" : error.message}`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function httpJson(url, options = {}) {
  const res = await httpText(url, options);
  let json = null;
  try {
    json = JSON.parse(res.text);
  } catch {
    // Leave json null; callers surface res.text.
  }
  return { ...res, json };
}

module.exports = { httpText, httpJson };
