"use strict";

// Throwaway diagnostic: how stale is the CDP sample when it reaches Node, and
// does the page clock agree with the local one?
const { evaluate } = require("../src/cdp");

const EXPRESSION = `(() => {
  const player = Spicetify.Player;
  const item = player.data && player.data.item;
  return {
    pageNow: Date.now(),
    progress: player.getProgress(),
    playing: player.isPlaying(),
    uri: item ? item.uri : null,
    track: item ? item.name : null,
    playbackKeys: player.data && player.data.playback ? Object.keys(player.data.playback) : [],
    playback: player.data && player.data.playback ? player.data.playback : null
  };
})()`;

(async () => {
  for (let i = 0; i < 6; i++) {
    const before = Date.now();
    const value = await evaluate(EXPRESSION);
    const after = Date.now();
    if (!value) {
      console.log("no sample");
    } else {
      console.log(JSON.stringify({
        rtt: after - before,
        pageToRecv: after - value.pageNow,
        pageOffset: value.pageNow - before,
        progress: value.progress,
        playing: value.playing,
        track: value.track,
        uri: value.uri,
      }));
      if (i === 0) console.log("playback:", JSON.stringify(value.playback));
      if (i === 0) console.log("playbackKeys:", value.playbackKeys.join(","));
    }
    await new Promise((settle) => setTimeout(settle, 1500));
  }
})().catch((error) => console.error("FAIL", error.message));
