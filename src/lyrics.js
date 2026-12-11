"use strict";

const { unpackPacked, packObject } = require("./objpack");

function secondsToMs(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) return -1;
  return Math.round(seconds * 1000);
}

// Matches the client's spacing rules so SLB's text is byte-identical to the
// HUD's rendered line instead of an approximation.
function startsTight(text) {
  return ",.!?;:'\")]}%".includes(text[0]);
}

function startsCjk(text) {
  const code = text.codePointAt(0) || 0;
  return (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff);
}

function resolveWordTimings(words) {
  const firstTimed = words.findIndex((word) => word.startMs >= 0);
  if (firstTimed < 0) return false;

  for (let i = firstTimed - 1; i >= 0; i--) {
    words[i].startMs = Math.max(0, words[i + 1].startMs - 90);
  }
  for (let i = firstTimed + 1; i < words.length; i++) {
    if (words[i].startMs < 0) {
      const prev = words[i - 1];
      words[i].startMs = prev.endMs > prev.startMs ? prev.endMs : prev.startMs + 90;
    }
    words[i].startMs = Math.max(words[i].startMs, words[i - 1].startMs);
  }
  for (let i = 0; i < words.length; i++) {
    if (words[i].endMs <= words[i].startMs) {
      if (i + 1 < words.length && words[i + 1].startMs > words[i].startMs) {
        words[i].endMs = words[i + 1].startMs;
      } else {
        words[i].endMs = words[i].startMs + Math.max(120, words[i].byteLength * 55);
      }
    }
  }
  return true;
}

function cleanText(value) {
  // Spicy line payloads smuggle zero-width spaces between words; they render as
  // nothing but still take a column, so the active glyph can land on one.
  return String(value).replace(/[\u200b\u200c\u200d\ufeff]/g, "");
}

function buildLine(line) {
  const lead = line && line.Lead;
  const syllables = lead && Array.isArray(lead.Syllables) ? lead.Syllables : null;
  let text = "";
  const words = [];

  if (syllables) {
    let hasPrevious = false;
    let previousPartOfWord = false;
    for (const syllable of syllables) {
      if (!syllable || typeof syllable !== "object") continue;
      const piece = typeof syllable.Text === "string" ? cleanText(syllable.Text) : "";
      if (piece.length === 0) continue;

      if (hasPrevious && !previousPartOfWord && !startsTight(piece)) {
        const previousEndsTight = text.endsWith("'") || text.endsWith("-");
        if (!previousEndsTight && !startsCjk(piece)) text += " ";
      }

      const word = {
        text: piece,
        startMs: secondsToMs(syllable.StartTime),
        endMs: secondsToMs(syllable.EndTime),
        partOfWord: Boolean(syllable.IsPartOfWord),
        byteOffset: Buffer.byteLength(text, "utf8"),
        byteLength: Buffer.byteLength(piece, "utf8"),
        charOffset: text.length,
        charLength: piece.length,
      };
      text += piece;
      words.push(word);
      previousPartOfWord = Boolean(syllable.IsPartOfWord);
      hasPrevious = true;
    }
    text = text.replace(/[ \t]+$/, "");
    if (words.length === 0 || text.length === 0) return null;
  } else {
    const plain = typeof line.Text === "string" ? cleanText(line.Text).trimEnd() : "";
    if (plain.length === 0) return null;
    text = plain;
  }

  let lineStartMs = -1;
  for (const word of words) {
    if (word.startMs >= 0 && (lineStartMs < 0 || word.startMs < lineStartMs)) lineStartMs = word.startMs;
  }
  const leadStartMs = lead ? secondsToMs(lead.StartTime) : -1;
  if (leadStartMs >= 0 && (lineStartMs < 0 || leadStartMs < lineStartMs)) lineStartMs = leadStartMs;

  if (syllables) {
    if (lineStartMs < 0) return null;
  } else {
    if (lineStartMs < 0) {
      const lineStart = secondsToMs(line.StartTime);
      if (lineStart < 0) return null;
      lineStartMs = lineStart;
    }
  }

  const wordSynced = resolveWordTimings(words);
  if (wordSynced && words.length > 0) {
    let first = words[0].startMs;
    if (leadStartMs >= 0 && (first < 0 || leadStartMs < first)) first = leadStartMs;
    if (first >= 0) lineStartMs = first;
  }

  let endMs = -1;
  const leadEndMs = lead ? secondsToMs(lead.EndTime) : -1;
  if (leadEndMs >= 0) endMs = leadEndMs;
  for (const word of words) {
    if (word.endMs > endMs) endMs = word.endMs;
  }
  const lineEndMs = secondsToMs(line.EndTime);
  if (lineEndMs > endMs) endMs = lineEndMs;

  const background = [];
  if (line.Background && Array.isArray(line.Background.Syllables)) {
    for (const syllable of line.Background.Syllables) {
      if (!syllable || typeof syllable.Text !== "string" || syllable.Text.length === 0) continue;
      background.push({
        text: syllable.Text,
        startMs: secondsToMs(syllable.StartTime),
        endMs: secondsToMs(syllable.EndTime),
      });
    }
  }

  return {
    type: typeof line.Type === "string" ? line.Type : "Vocal",
    oppositeAligned: Boolean(line.OppositeAligned),
    startMs: lineStartMs,
    endMs: endMs > lineStartMs ? endMs : lineStartMs + 4000,
    text,
    words,
    background,
  };
}

function normalize(decoded, info = {}) {
  if (!decoded || typeof decoded !== "object") throw new Error("Lyrics payload is not an object");
  const content = Array.isArray(decoded.Content) ? decoded.Content
    : Array.isArray(decoded.Lines) ? decoded.Lines
    : null;
  if (!content) throw new Error("Lyrics payload has no Content array");
  if (decoded.Type === "Static") throw new Error("Spicy returned static text only (no timings)");
  if (content.length === 0) throw new Error("Lyrics payload had no lines");

  const lines = [];
  for (const line of content) {
    const built = buildLine(line);
    if (built) lines.push(built);
  }
  if (lines.length === 0) throw new Error("Lyrics payload had no renderable lines");
  lines.sort((a, b) => a.startMs - b.startMs);

  // The HUD fills a line toward the next line's start, so expose that too.
  for (let i = 0; i < lines.length; i++) {
    if (i + 1 < lines.length) {
      lines[i].nextLineStartMs = lines[i + 1].startMs;
      lines[i].fillEndMs = Math.min(lines[i + 1].startMs, lines[i].startMs + 4000);
    } else {
      lines[i].nextLineStartMs = lines[i].endMs;
      lines[i].fillEndMs = lines[i].endMs;
    }
  }

  return {
    trackId: info.trackId || decoded.id || null,
    type: typeof decoded.Type === "string" ? decoded.Type : "Syllable",
    source: typeof decoded.source === "string" ? decoded.source : null,
    songWriters: Array.isArray(decoded.SongWriters) ? decoded.SongWriters : [],
    startMs: secondsToMs(decoded.StartTime),
    endMs: secondsToMs(decoded.EndTime),
    lineCount: lines.length,
    wordCount: lines.reduce((sum, line) => sum + line.words.length, 0),
    lines,
  };
}

function fromPacked(packed, info = {}) {
  return normalize(unpackPacked(packed), info);
}

function timestamp(ms, long = false) {
  const clamped = Math.max(0, Math.round(ms));
  const minutes = Math.floor(clamped / 60000);
  const seconds = Math.floor((clamped % 60000) / 1000);
  const centis = Math.floor((clamped % 1000) / 10);
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}${long ? "." : "."}${String(centis).padStart(2, "0")}`;
}

function toText(normalized, { words = false } = {}) {
  const head = [
    `track: ${normalized.trackId || "?"}`,
    `type: ${normalized.type}  source: ${normalized.source || "?"}  lines: ${normalized.lineCount}  words: ${normalized.wordCount}`,
    "",
  ];
  const body = normalized.lines.map((line) => {
    const prefix = `[${timestamp(line.startMs)} -> ${timestamp(line.endMs)}] `;
    if (!words) return prefix + line.text;
    const parts = line.words.map((word) => `${word.text}<${timestamp(word.startMs, true)}>`);
    return prefix + parts.join(" ");
  });
  return head.concat(body).join("\n");
}

// Enhanced LRC: line timestamp, per-word timestamps inline.
function toLrc(normalized) {
  return normalized.lines.map((line) => {
    let raw = "";
    for (const word of line.words) {
      raw += `<${timestamp(word.startMs, true)}>${word.text}`;
    }
    const body = line.words.length > 0 ? raw : line.text;
    return `[${timestamp(line.startMs)}]${body}`;
  }).join("\n");
}

// Spicy-shaped SLObjPack built from a normalized payload. Line-only entries
// carry Text/StartTime on the line itself, which the client's pack reader
// already supports alongside syllable payloads.
function toPacked(normalized) {
  if (!normalized || !Array.isArray(normalized.lines) || normalized.lines.length === 0) {
    throw new Error("Cannot pack lyrics without lines");
  }
  const firstStart = normalized.startMs >= 0 ? normalized.startMs : normalized.lines[0].startMs;
  const last = normalized.lines[normalized.lines.length - 1];
  const lastEnd = normalized.endMs > 0 ? normalized.endMs : last.endMs;
  const content = normalized.lines.map((line) => ({
    Type: line.type || "Vocal",
    Text: line.text,
    StartTime: line.startMs / 1000,
    EndTime: line.endMs / 1000,
  }));
  return packObject({
    Type: normalized.type || "Line",
    source: normalized.source || "unknown",
    StartTime: firstStart / 1000,
    EndTime: lastEnd / 1000,
    Content: content,
  });
}

function currentWordAt(normalized, positionMs) {
  let best = null;
  for (const line of normalized.lines) {
    if (line.startMs > positionMs) break;
    for (const word of line.words) {
      if (word.startMs <= positionMs && positionMs < word.endMs) best = { line, word };
    }
  }
  return best;
}

module.exports = {
  normalize,
  fromPacked,
  toText,
  toLrc,
  toPacked,
  currentWordAt,
  timestamp,
  startsTight,
  startsCjk,
};
