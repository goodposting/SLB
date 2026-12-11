"use strict";

// Read-only Chrome DevTools Protocol access to a Spotify client that is
// already running. SLB never launches Spotify and never changes its settings;
// it borrows the live token and playback state the client exposes locally.

const DEFAULT_PORTS = (process.env.SLB_CDP_PORTS || "8088,9222,9333,9229")
  .split(",")
  .map((value) => Number(value.trim()))
  .filter((value) => Number.isInteger(value) && value > 0);

async function fetchJson(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function findSpotifyPage(ports = DEFAULT_PORTS, timeoutMs = 1200) {
  for (const port of ports) {
    const list = await fetchJson(`http://127.0.0.1:${port}/json/list`, timeoutMs);
    if (!Array.isArray(list)) continue;
    const page = list.find((entry) =>
      entry &&
      entry.type === "page" &&
      typeof entry.url === "string" &&
      entry.url.startsWith("https://xpui.app.spotify.com") &&
      typeof entry.webSocketDebuggerUrl === "string");
    if (page) return { port, page };
  }
  return null;
}

// Evaluate against a page that findSpotifyPage already returned. Keeps callers
// that probe once from paying for a second discovery on every read.
async function evaluateOnPage(page, expression, { timeoutMs = 5000 } = {}) {
  if (!page || typeof page.webSocketDebuggerUrl !== "string") return null;

  return await new Promise((resolve) => {
    let socket;
    try {
      socket = new WebSocket(page.webSocketDebuggerUrl);
    } catch {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // Already closed.
      }
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);

    socket.onopen = () => {
      socket.send(JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression, returnByValue: true, awaitPromise: true },
      }));
    };
    socket.onerror = () => finish(null);
    socket.onmessage = (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.id !== 1) return;
      if (message.error || (message.result && message.result.exceptionDetails)) {
        finish(null);
        return;
      }
      const value = message.result && message.result.result ? message.result.result.value : null;
      finish(value === undefined ? null : value);
    };
  });
}

async function evaluate(expression, { ports = DEFAULT_PORTS, timeoutMs = 5000 } = {}) {
  const target = await findSpotifyPage(ports);
  if (!target) return null;
  return await evaluateOnPage(target.page, expression, { timeoutMs });
}

module.exports = {
  DEFAULT_PORTS,
  findSpotifyPage,
  evaluate,
  evaluateOnPage,
};
