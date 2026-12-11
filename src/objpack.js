"use strict";

// Decoder for Spicy Lyrics' SLObjPack. Inverse of the encoder in the extension:
// [valuesList, opcodeStream]. The API returns the pair as either an array or an
// object keyed "0"/"1", so both shapes are accepted.

const LIMITS = {
  depth: 512,
  arrayLength: 1 << 20,
  objectKeys: 1 << 16,
  streamLength: 1 << 24,
  valuesLength: 1 << 22,
  decodeOps: 1 << 22,
};

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function unpackPacked(packed) {
  let valuesList;
  let stream;
  if (Array.isArray(packed) && packed.length === 2) {
    valuesList = packed[0];
    stream = packed[1];
  } else if (packed && typeof packed === "object") {
    valuesList = packed["0"] !== undefined ? packed["0"] : packed[0];
    stream = packed["1"] !== undefined ? packed["1"] : packed[1];
  }
  if (!Array.isArray(valuesList) || !Array.isArray(stream)) {
    throw new Error("SLObjPack: invalid payload structure");
  }
  if (valuesList.length > LIMITS.valuesLength) throw new Error("SLObjPack: valuesList too large");
  if (stream.length > LIMITS.streamLength) throw new Error("SLObjPack: stream too large");

  for (const value of valuesList) {
    if (value === null) continue;
    const type = typeof value;
    if (type === "string" || type === "boolean") continue;
    if (type === "number" && Number.isFinite(value)) continue;
    throw new Error("SLObjPack: invalid valuesList entry");
  }

  let cursor = 0;
  const streamLength = stream.length;

  function read() {
    if (cursor >= streamLength) throw new Error("SLObjPack: unexpected end of stream");
    return stream[cursor++];
  }

  function pointer(ptr) {
    if (typeof ptr !== "number" || !Number.isInteger(ptr) || ptr < 0 || ptr >= valuesList.length) {
      throw new Error("SLObjPack: invalid value pointer " + ptr);
    }
    return valuesList[ptr];
  }

  function readKey() {
    const key = pointer(read());
    if (typeof key !== "string") throw new Error("SLObjPack: key is not a string");
    if (FORBIDDEN_KEYS.has(key)) throw new Error("SLObjPack: forbidden key " + key);
    return key;
  }

  function setKey(object, key, value) {
    Object.defineProperty(object, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }

  function count(value, max, label) {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max) {
      throw new Error(`SLObjPack: invalid ${label} count`);
    }
    return value;
  }

  function decode(depth) {
    if (depth > LIMITS.depth) throw new Error("SLObjPack: max depth exceeded");
    const op = read();
    if (typeof op !== "number" || !Number.isInteger(op)) throw new Error("SLObjPack: invalid opcode");
    if (op >= 0) return pointer(op);
    switch (op) {
      case -1: {
        const numKeys = count(read(), LIMITS.objectKeys, "object key");
        const keys = [];
        for (let i = 0; i < numKeys; i++) keys.push(readKey());
        const object = {};
        for (const key of keys) setKey(object, key, decode(depth + 1));
        return object;
      }
      case -2: {
        const numItems = count(read(), LIMITS.arrayLength, "array item");
        const array = new Array(numItems);
        for (let i = 0; i < numItems; i++) array[i] = decode(depth + 1);
        return array;
      }
      case -3: {
        const numItems = count(read(), LIMITS.arrayLength, "schema array item");
        const numKeys = count(read(), LIMITS.objectKeys, "schema key");
        if (numItems * numKeys > LIMITS.decodeOps) throw new Error("SLObjPack: schema decode budget exceeded");
        const keys = [];
        for (let i = 0; i < numKeys; i++) keys.push(readKey());
        const array = new Array(numItems);
        for (let i = 0; i < numItems; i++) {
          const object = {};
          for (const key of keys) setKey(object, key, decode(depth + 1));
          array[i] = object;
        }
        return array;
      }
      case -4: return [];
      case -5: return [decode(depth + 1)];
      case -6: return {};
      default: throw new Error("SLObjPack: unknown opcode " + op);
    }
  }

  const result = decode(0);
  if (cursor !== streamLength) throw new Error("SLObjPack: trailing data after decode");
  return result;
}

// Inverse of unpackPacked. Line-only payloads can be synthesized locally (the
// lrclib fallback) and still fed to any decoder that expects SLObjPack.
function packObject(root) {
  const values = [];
  const stream = [];
  const interned = new Map();

  function intern(value, key) {
    const existing = interned.get(key);
    if (existing !== undefined) return existing;
    const index = values.length;
    values.push(value);
    interned.set(key, index);
    return index;
  }

  function emit(value) {
    if (value === null) {
      stream.push(intern(null, "null"));
      return;
    }
    const type = typeof value;
    if (type === "string") {
      stream.push(intern(value, "s:" + value));
      return;
    }
    if (type === "boolean") {
      stream.push(intern(value, "b:" + (value ? "1" : "0")));
      return;
    }
    if (type === "number") {
      if (!Number.isFinite(value)) throw new Error("SLObjPack: cannot pack a non-finite number");
      stream.push(intern(value, "n:" + value));
      return;
    }
    if (Array.isArray(value)) {
      if (value.length === 0) {
        stream.push(-4);
        return;
      }
      stream.push(-2, value.length);
      for (const item of value) emit(item);
      return;
    }
    if (type === "object") {
      const keys = Object.keys(value).filter((key) => value[key] !== undefined);
      if (keys.length === 0) {
        stream.push(-6);
        return;
      }
      stream.push(-1, keys.length);
      for (const key of keys) stream.push(intern(key, "k:" + key));
      for (const key of keys) emit(value[key]);
      return;
    }
    throw new Error(`SLObjPack: cannot pack ${type}`);
  }

  emit(root);
  return [values, stream];
}

module.exports = { unpackPacked, packObject };
