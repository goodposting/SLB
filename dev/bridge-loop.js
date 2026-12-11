"use strict";

// Loopback test that stands in for the DDNet client. It serves /want and
// accepts /lyrics on 8787, runs the real bridge once, and validates the
// packed payload the bridge would have posted.

const http = require("node:http");
const { answerWant } = require("../src/bridge");
const { unpackPacked } = require("../src/objpack");

const PORT = 8787;
const TRACK_ID = process.argv[2] || "1dXz9LsYZM1hXpHz6X3UYc";

const want = {
  id: 9001,
  title: "Es wird ein heißer Sommer feat. Nizi19 (Bonus)",
  artist: "Pashanim",
  album: "Bubblegum",
  durationMs: 110769,
};

let received = null;
const server = http.createServer((req, res) => {
  if (req.url === "/want") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(want));
    return;
  }
  if (req.url === "/lyrics" && req.method === "POST") {
    let body = "";
    req.on("data", (chunk) => body += chunk);
    req.on("end", () => {
      received = JSON.parse(body);
      res.writeHead(200);
      res.end("ok");
    });
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(PORT, "127.0.0.1", async () => {
  try {
    await answerWant({ ...want, id: 9001 }, { port: PORT, log: (line) => console.log("bridge: " + line) });
    if (!received) throw new Error("bridge never posted /lyrics");
    if (received.status !== 200) throw new Error("bridge posted status " + received.status);
    const decoded = unpackPacked(received.data);
    if (!Array.isArray(decoded.Content)) throw new Error("payload has no Content");
    const nouns = decoded.Content.reduce((sum, line) => sum + ((line.Lead && line.Lead.Syllables) || []).length, 0);
    console.log(`posted id=${received.id} track=${received.track.id} lines=${decoded.Content.length} syllables=${nouns}`);
    console.log("loopback: ok");
  } catch (error) {
    console.error("loopback: FAIL " + error.message);
    process.exitCode = 1;
  } finally {
    server.close();
  }
});
