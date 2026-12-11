# Clients

A client needs two things from SLB: a track id and word timings. Everything
else — polling cadence, smoothing, rendering, offsets — belongs to the client.

```
track changes ──GET /pack?title=&artist=&durationMs=──▶ { status, provider, data }
                                                             │
                                     SLObjPack decode ◀───────┘
                                                 │
                              lines[] with syllables / Lead
```

## Contract

1. **Check HTTP 200 and `status === 200`.** A 404 body has a different shape
   (`{status:404, provider:"none", error, spicyError}`) and must not be decoded.
2. **`provider` is data, not decoration.** Show `spicy` only when Spicy answered
   (live or from the extension cache). Sync level is separate: use
   `wordCount > 0` for word-synced, otherwise line-synced. A Spicy upload can be
   line-level too (`provider=spicy`, `wordCount=0`); lrclib always is.
3. **`client_cache` is informational.** `true` means the word timings came from
   the Spicy extension's local cache because the API had none. The payload shape
   is unchanged, so no decode branch is needed.
4. **Do not hammer.** Fetch on track change, not per animation frame. The server
   caches bundles; the upstream providers should be asked once per track.
5. **The clock is yours.** SLB reports timings in milliseconds; it does not
   stream a cursor. Advance locally and re-anchor on seeks/pauses.

Minimal client (JavaScript):

```js
async function fetchLyrics(title, artist, durationMs, id) {
  const q = new URLSearchParams({ title, artist, durationMs: String(durationMs) });
  if (id) q.set("id", id);
  const res = await fetch(`http://127.0.0.1:8788/pack?${q}`);
  if (res.status !== 200) return null;
  const pack = await res.json();
  if (pack.status !== 200 || !Array.isArray(pack.data)) return null;
  return {
    provider: pack.provider,          // "spicy" | "lrclib"
    source: pack.source,              // "spl" | "aml" | "lrclib"
    clientCache: Boolean(pack.client_cache),
    lines: unpackPacked(pack.data),
  };
}
```

SLObjPack is `[values, stream]`: an interned value table plus an opcode stream
(`>=0` value pointer, `-1` object, `-2` array, `-3` schema array, `-4` empty
array, `-5` one-element array, `-6` empty object). Prebuilt decoders exist in
`src/objpack.js` (JS) and BestClient (C++).

## Choosing word or line rendering

```js
const wordSynced = payload.wordCount > 0;
```

- `wordCount > 0`: every line has `words[]`, each with `startMs`/`endMs` and
  character offsets into the line text. Lift the active glyph per word.
- `wordCount === 0`: lines have `startMs`/`endMs`/`fillEndMs` only. Fill the line
  across its span.

Do not infer word sync from `provider === "spicy"` or `source === "spl"` alone.
The API may serve a line-level upload, and the extension cache may be empty.

## BestClient (DDNet HUD)

- Config key: `bc_music_player_slb_url`, default `http://127.0.0.1:8788`.
- Request: `GET {url}/pack?title=&artist=&durationMs=` when the media source id
  contains `spotify` or `apple`; otherwise the existing lrclib path is used.
- Timeout: 8 s, request aborted if the track changes.
- Decode: the `data` array goes straight into BestClient's `SLObjPack` reader.
  Word-synced payloads carry `Content[].Lead.Syllables[]`; lrclib packs are
  synthesized with `Content[].Text` + `StartTime` only, so a client that only
  understands `Lead` must also handle plain lines.
- Label: BestClient logs `slb: provider=<provider>/<source>` and can show it in
  the HUD. `spicy/aml` or `spicy/spl` = words (when `wordCount > 0`),
  `lrclib` = lines. The envelope's `client_cache` can be shown as a small
  marker if desired.
- No API key, no account UI, no settings beyond the URL.

If the server is down the client behaves as before: no lyrics, clock keeps
running, no blocking.

## Any other client

- Fetch `/pack` (SLObjPack) or `/lyrics` (plain JSON); both accept id or
  title+artist.
- Keep the provider/source string and surface it; it is the difference between
  "karaoke" and "roughly".
- Drive from a monotonic clock in milliseconds, re-anchor on seeks.
- If a provider's data sits consistently early or late on a track, store a
  per-track offset in the client. The server does not apply offsets.
