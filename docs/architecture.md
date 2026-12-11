# Architecture

SLB is one request engine with two entry points: a CLI and an HTTP server. There
is no browser, no headless automation, no injected script, and no account UI.
Every network request is a plain HTTPS `fetch` to a public endpoint,
authenticated with a Spotify token you already have.

```
                       ┌─────────────────────────────────────┐
                       │ Spotify desktop client (Spicetify)  │
                       │ :8088, already running              │
                       └───────┬───────────────┬─────────────┘
                read-only CDP  │               │ read-only CDP
                 token, track  │               │ Spicy extension cache
                               ▼               ▼
  ┌───────────┐   GET     ┌──────────────────────────┐   POST /query   ┌──────────────────┐
  │ BestClient│──/pack───▶│       SLB server         │────────────────▶│  Spicy Lyrics    │
  │ HUD       │◀─SLObjPack│       127.0.0.1:8788     │◀──SLObjPack────│  api.spicylyrics │
  └───────────┘           │                          │                 └──────────────────┘
                          │  library.js              │   GET lrclib    ┌──────────────────┐
  ┌───────────┐   GET     │  + disk/memory caches    │────────────────▶│  lrclib.net      │
  │ any HTTP  │──/lyrics─▶│                          │                 └──────────────────┘
  │ client    │◀──JSON────└────────────┬─────────────┘
  └───────────┘                        │
                              ┌────────▼────────┐
                              │ %APPDATA%\SLB   │ config.json, cache/
                              └─────────────────┘
```

The client is not part of this repository. It sends a track id or title/artist
and renders the timings; the server owns the credential, the provider choice,
the fallbacks, and the caches.

## Components

| File | Role |
|---|---|
| `slb.js` | CLI, argument parsing, command dispatch |
| `grab-token.js` | reads and stores the live client token |
| `src/config.js` | config/cache store; writes are merged against disk |
| `src/http.js` | fetch wrapper: timeout, status, debug trace |
| `src/totp.js` | TOTP secret discovery and rotating codes |
| `src/hashes.js` | mines Partner GraphQL persisted-query hashes from the client bundle |
| `src/spotify.js` | credential chain, token mint, catalog search, track resolution |
| `src/cdp.js` | reads a running client's devtools page (read-only) |
| `src/nowplaying.js` | current track/progress read, for diagnostics only |
| `src/spicy.js` | Spicy Lyrics query, payload validation, cache |
| `src/clientcache.js` | optional word-sync rescue from the Spicy extension's cache |
| `src/objpack.js` | SLObjPack decoder and encoder |
| `src/lyrics.js` | payload → `lines[]/words[]`; LRC/text exporters |
| `src/lrclib.js` | line-timing fallback |
| `src/library.js` | one entry point: spicy → client cache → lrclib |
| `src/serve.js` | HTTP API |
| `src/bridge.js` | standalone `/want` → `/lyrics` bridge for DDNet |
| `src/debug.js` | opt-in trace, secret redaction |
| `src/doctor.js` | `slb.js doctor` |

## Request lifecycle

1. **Identify the track.** The caller supplies one of:
   - a 22-character id, a `spotify:track:` URI, or an `open.spotify.com/track/`
     URL → used directly;
   - title + artist → Partner GraphQL `searchDesktop`, scored by name, artist,
     and duration (±1.5 s guard against covers and sped-up uploads).

   The server does not poll Spotify for the playing track. That is a client
   concern; the CLI's `doctor` reads the client only to show what is playing.

2. **Get a token.** See the chain below. The token is only used for catalog
   search and Spicy; lrclib needs nothing.

3. **Ask Spicy.**

   ```
   POST https://api.spicylyrics.org/query

   Authorization: <token>
   SpicyLyrics-WebAuth: Bearer <token>
   X-mode: 2
   SpicyLyrics-Version: 6.6.10
   User-Agent: <Spotify desktop UA>

   { "queries": [{ "operation": "lyrics",
                   "variables": { "id": "<track id>",
                                  "auth": "SpicyLyrics-WebAuth" } }],
     "client": { "version": "6.6.10" } }
   ```

   This is the extension's own request. The HTTP status is 200 for both success
   and refusal; the verdict lives in `queries[].result.httpStatus`. SLB reads
   the entry with `operationId: "0"`, ignores the separate `_notice` entry, and
   treats anything but `httpStatus === 200` as a miss.

4. **Validate the payload.** Spicy can answer 200 with `Type: "Static"` — plain
   text, no timings. That is not playable, so it is rejected before caching.
   `Type: "Line"` is playable but has no word timings.

5. **Decode.** `result.data` is either `[values, stream]` or `{"0":…,"1":…}`
   (`SLObjPack`). `unpackPacked` walks the opcode stream and rebuilds the
   object; limits on depth, array length, key count, and total ops stop
   decompression bombs.

6. **Normalize.** `fromPacked` produces the `lines[] → words[]` structure with
   millisecond timings. Zero-width characters between syllables are stripped:
   they take a column in the renderer but display as nothing, which would land
   the active glyph on an invisible character.

7. **Rescue word timings.** If the normalized payload has `wordCount === 0`,
   `src/clientcache.js` reads the Spicy extension's seven-day Cache API entry
   for the same track id over the existing devtools port. If that entry is
   `Type: "Syllable"`, its payload replaces the API answer and is re-packed with
   `packObject` so `/pack` clients still receive a normal Spicy-shaped object.
   The bundle is labelled `client_cache: true`. This exists because the API's
   source selection is per track and can downgrade a track from `spl` (community
   word timings) to `aml` line-level while the extension keeps showing the
   cached word version.

8. **Cache and serve.** Spicy payloads are cached on disk for 6 h; lrclib for
   12 h; the server additionally keeps up to 64 resolved bundles in memory.
   Client-cache payloads are not written to SLB's cache; they remain owned and
   refreshed by the extension.

9. **Fallback.** Any failure before step 6 (401, static payload, malformed pack,
   no id, timeout) tries the client cache, then lrclib using title/artist
   metadata. The response says `provider=lrclib` and `source=lrclib`; nothing
   pretends to be word-synced.

## Credential chain

Priority, highest first:

1. `SLB_TOKEN` environment variable (session bearer, one run).
2. Cached token in `config.json` while fresh (>90 s) and not anonymous.
3. `sp_dc` cookie → TOTP → `https://open.spotify.com/api/token`.
4. Live token from the running client's devtools page (8088, 9222, 9333,
   9229; `SLB_CDP_PORTS` overrides).
5. Anonymous mint — same endpoint, no cookie. 144-char token, enough for
   catalog search, always refused by Spicy.

`src/spotify.js :: refreshToken` is the only place this order exists. Each
branch is visible in a `--debug` trace as `slb:token …`.

## Client clock

The server returns timestamps; it does not stream a cursor and does not own a
clock. A client advances locally between HTTP calls and re-anchors on pause,
seek, or track change. The reference implementation used inside SLB's own bench
read `positionAsOfTimestamp` and the page's `timestamp`, anchored on the *page*
timestamp (not on the moment the CDP reply arrived), and ignored corrections
under 250 ms so the glyph row did not bounce. Measured then: seven consecutive
samples, mean prediction error **1 ms**. The clock is not the thing that is
usually off; provider timing is.

If a provider's data sits consistently early or late on a particular track,
store an offset in the client. Do not shift every song.

## Caching

| Layer | Key | TTL |
|---|---|---|
| Spicy payload | `lyrics-<trackId>` | 6 h |
| lrclib payload | `lrclib-<sha1(title|artist|duration)>` | 12 h |
| Server bundles | `id:` or `meta:` | process lifetime, max 64 |
| Extension payloads | track id in the page's Cache API | 7 days, extension-owned |
| TOTP secrets | config `totp` | 6 h discovery cache |
| Search hashes | config `search_hashes` | re-mined after deploy change |

Static/unplayable Spicy payloads are never cached, and old cache entries of that
shape are treated as misses so a track can heal itself.

## Failure handling

| Failure | Behaviour |
|---|---|
| No devtools port | Server still works with `sp_dc`; client-cache rescue is skipped |
| Expired token (401 from Spicy) | One forced refresh, one retry; anonymous skips the retry |
| Spicy static payload | Rejected, extension cache, then lrclib |
| Spicy line-only payload | Served, unless the extension cache has words |
| Spicy empty/malformed pack | Rejected, extension cache, then lrclib |
| Extension cache miss | Payload stays line-level, or lrclib answers |
| lrclib miss | `provider=none`, readable error with all reasons |
| Anonymous token on Spicy | 401 `"Spotify API error"` — expected; fallback used |
| Search throttled | lrclib can still answer if title is known |

## Security posture

- The HTTP server binds `127.0.0.1`; CORS is open because the only reachable
  origin is the local machine.
- CDP is read-only: `Runtime.evaluate` against the existing player page. Nothing
  is clicked, installed, or relaunched. The client-cache rescue reads one Cache
  API entry; it writes nothing.
- Credentials live in `%APPDATA%\SLB\config.json` in plain text. Tokens are
  short-lived; `sp_dc` is long-lived and should be treated like a password.
- Debug output redacts tokens, cookies, and auth headers to fingerprints.
- Nothing is uploaded anywhere except the endpoints named above.
