"use strict";

// Cross-check the progress number the player uses against every other clock the
// page exposes: media elements, Player.data, and the state store.
const { evaluate } = require("../src/cdp");

const EXPRESSION = `(() => {
  const p = Spicetify.Player;
  const out = { pageNow: Date.now(), getProgress: p.getProgress(), isPlaying: p.isPlaying() };
  try {
    const media = [...document.querySelectorAll("audio,video")];
    out.media = media.map((m) => ({ tag: m.tagName, currentTime: m.currentTime, paused: m.paused, readyState: m.readyState }));
  } catch (e) { out.media = String(e); }
  try {
    const data = p.data || {};
    out.data = {
      keys: Object.keys(data),
      playback: data.playback || null,
      itemDuration: data.item && data.item.duration,
      itemUri: data.item && data.item.uri
    };
  } catch (e) { out.data = String(e); }
  try {
    out.originKeys = p.origin ? Object.keys(p.origin).slice(0, 40) : null;
    const state = p.origin && p.origin._state;
    if (state) {
      out.stateKeys = Object.keys(state).slice(0, 60);
      const snap = {};
      for (const key of Object.keys(state)) {
        const v = state[key];
        if (typeof v === "number" && /position|progress|time/i.test(key)) snap[key] = v;
      }
      out.stateNumbers = snap;
    }
  } catch (e) { out.state = String(e); }
  return out;
})()`;

(async () => {
  for (let i = 0; i < 4; i++) {
    const before = Date.now();
    const value = await evaluate(EXPRESSION);
    console.log(JSON.stringify({ rtt: Date.now() - before, ...(value || {}) }, null, 1));
    await new Promise((settle) => setTimeout(settle, 2000));
  }
})().catch((error) => console.error("FAIL", error.message));
