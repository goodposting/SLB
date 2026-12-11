# SLB

A free, self-hosted Spicy Lyrics API for Spotify tracks. Request-only: one
process holds the credential, asks the same endpoint the Spicy Lyrics extension
asks, and serves word-synced lyrics on `127.0.0.1` for anything that can do an
HTTP GET.

No developer key, no application, no invite. No browser launch, no headless
Chrome, no injected page script.

```
Spotify desktop (Spicetify) ──read-only devtools──┐
                                                  ▼
your HUD ──GET /pack──▶ SLB server 127.0.0.1:8788 ──▶ Spicy Lyrics (words)
                              │                       or lrclib (lines)
                              └── disk cache, provider fallback
```

## Why this exists

Spicy Lyrics has a developer API, and getting access to it means an application
and an invite. SLB skips that door. It speaks the extension's own lyrics
endpoint, using the Spotify web-player token you already have, so the only
credential is your own Spotify session. The result is that the API runs on your
machine, for free, with no account with Spicy and no key to paste into a client.

It is still request-only. The server asks a public HTTPS endpoint for lyrics and
returns them. It never starts Spotify, installs an extension, or modifies the
client. When a devtools port is already open, SLB reads it (token, track id,
extension cache); it never opens one.

## Features

| | |
|---|---|
| Word timing | Spicy `spl`/`aml` payloads, per-syllable `StartTime`/`EndTime` |
| Line timing | [lrclib](https://lrclib.net) fallback, tokenless, reported honestly |
| HTTP API | `/health`, `/search`, `/lyrics`, `/lrc`, `/pack`, `/raw` |
| Output | Plain JSON, enhanced LRC, or Spicy's SLObjPack envelope |
| Credentials | `sp_dc` cookie, live client token, or anonymous for search only |
| Cache | Spicy 6 h, lrclib 12 h, in-memory bundles; `cache` command to inspect |
| Diagnostics | `doctor`, `--live`, request trace, cache inspector |
| Dependencies | none — Node's `fetch`, `WebSocket`, `node:sqlite` |

## Requirements

Node.js 22 or newer (Node 24+ for `login --import`, which reads a browser cookie
store). Windows, Linux, or macOS. The server binds loopback only.

## Quick start

```bash
node slb.js status          # config path, credential state
node slb.js doctor          # one-page diagnosis
node slb.js serve           # http://127.0.0.1:8788
```

Pick a credential:

```bash
# A. one cookie, works with the Spotify client closed
node slb.js login --dc <sp_dc>

# B. borrow the token from a client that is already open (Spicetify :8088)
node grab-token.js

# C. one process only
SLB_TOKEN=BQ... node slb.js serve
```

Then ask it for lyrics:

```bash
curl "http://127.0.0.1:8788/pack?id=1dXz9LsYZM1hXpHz6X3UYc"
curl "http://127.0.0.1:8788/lyrics?title=Es%20wird%20ein%20hei%C3%9Fer%20Sommer&artist=Pashanim&durationMs=110769"
```

`sp_dc`, tokens, and the normal-Spotify question: [docs/tokens.md](docs/tokens.md).

## HTTP API

All lyric routes accept either `id` or `title` + `artist` (+ optional
`durationMs`, `album`), and `force=1` to bypass caches.

| Endpoint | Returns |
|---|---|
| `GET /health` | Token state, Spicy version, last answered request |
| `GET /search?q=&limit=` | Catalog tracks: id, name, artists, duration |
| `GET /lyrics?...` | Normalized `lines[] → words[]` with millisecond timings |
| `GET /lrc?...` | Enhanced LRC, `[re:SLB provider=...]` header |
| `GET /pack?...` | `{id,status,provider,source,client_cache,format,lineCount,wordCount,data}` |
| `GET /raw?...` | The SLObjPack `data` alone |

`/pack` is the one BestClient and other SLObjPack consumers use. `data` is a
`[values, stream]` pair for the Spicy pack decoder; the `status` field is inside
the body by contract. Check HTTP 200, `status === 200`, and a decodable
two-element `data`.

Full request/response shapes, errors, and CORS:
[docs/server.md](docs/server.md).

## The payload in one look

```json
{
  "trackId": "1dXz9LsYZM1hXpHz6X3UYc",
  "type": "Syllable",
  "source": "spl",
  "provider": "spicy",
  "client_cache": true,
  "lineCount": 30,
  "wordCount": 342,
  "lines": [
    {
      "text": "Man I buy myself anything I want",
      "startMs": 9698,
      "endMs": 11649,
      "fillEndMs": 11649,
      "words": [
        { "text": "Man", "startMs": 9698, "endMs": 9866,
          "charOffset": 0, "charLength": 3, "partOfWord": false }
      ]
    }
  ]
}
```

Line-level payloads have `wordCount: 0` and `words: []` on each line. A client
should switch render mode on `wordCount`, not on the provider string: Spicy can
serve a line-only upload too.

## Why a word track can say line-synced

Spicy's answer has three playable shapes:

| `Type` | Meaning |
|---|---|
| `Syllable` | word/syllable timings — karaoke |
| `Line` | line starts only |
| `Static` | plain text, no timings; SLB refuses it |

The source is per track and can change. A track the extension shows
word-by-word may come back from the API as `Line` or `Static` later, because the
community word payload is no longer being served for it or the request fails the
extension's client check. The extension keeps what it rendered in a seven-day
Cache API; SLB reads that local cache over the existing read-only devtools port
when the API has no words. That is the `client_cache: true` path — same track,
30 lines / 342 words instead of 33 lines / 0, with the exact timings the
extension is already displaying.

It is optional and only works when the client is open. `SLB_CLIENT_CACHE=0`
disables it. Nothing is written to the extension; it is one `Runtime.evaluate`
read of the cache entry for that track id.

If neither the API nor the extension cache has words, SLB answers with lrclib
line timings. `provider` is always the honest label: `spicy` or `lrclib`.

## How the server resolves a request

1. **Resolve the id.** A `spotify:track:` URI, a URL, a bare 22-character id, or
   a catalog search scored by title, artist, and duration (±1.5 s guard).
2. **Get a token.** `SLB_TOKEN` → fresh cached token → `sp_dc` + TOTP mint →
   live client token → anonymous. Only search and Spicy use it; lrclib needs
   nothing.
3. **Ask Spicy.** `POST https://api.spicylyrics.org/query` with the web-player
   token in `Authorization` and `SpicyLyrics-WebAuth`; the verdict is inside
   `queries[0].result.httpStatus`, not the HTTP status.
4. **Validate.** Decode the SLObjPack and reject `Static` or untimed payloads
   before caching.
5. **Rescue word timings.** If the API payload has no words, read the Spicy
   extension's cached payload for this track and use it when it is word-level.
6. **Fallback.** Any miss drops to lrclib with title/artist/duration. A miss on
   both returns `provider: none` with each reason in the error.

The long version, with the exact request bodies and decode limits:
[docs/architecture.md](docs/architecture.md).

## CLI

| Command | Purpose |
|---|---|
| `status` | Config path, credential state, token expiry |
| `doctor [--live]` | Node, config, token, client port, server, cache, providers |
| `login --dc <cookie>` | Store `sp_dc` and mint a token (or `--import`) |
| `logout` | Clear local `sp_dc` and cached token |
| `search <words>` | Catalog search, prints id, duration, title, artists |
| `lyrics <id\|url\|words>` | Decoded lyrics; `--words`, `--json`, `--lrc`, `--out file` |
| `sync <id>` | Walk the normalized timings on a virtual clock, report problems |
| `serve [--port 8788]` | HTTP API |
| `bridge` | Answer DDNet's in-process `/want` bridge with the same resolver |
| `token [--client] [--force]` | Print a token, or store the live client token |
| `cache [clear]` | List or clear cached provider payloads |
| `version` | Package and Node version |

Every command accepts `--debug` for a request trace on stderr. See
[docs/debug.md](docs/debug.md).

## Configuration

`%APPDATA%\SLB\config.json` on Windows, `~/.config/SLB/config.json` elsewhere
(override with `SLB_CONFIG_DIR`). It holds the `sp_dc` cookie, the short-lived
token, provider versions, and per-track sync offsets. The cache directory sits
next to it.

The file is plain text. Treat `sp_dc` like a password. `logout` clears it
locally; revoking the session means logging out of `open.spotify.com`.

## Debugging

```bash
node slb.js doctor --live           # health check + one real lyrics fetch
node slb.js lyrics <id> --debug     # trace a single lookup
SLB_DEBUG=1 node slb.js serve       # request trace, secrets redacted
node slb.js cache                   # cache entries, size, age
```

Tokens, cookies, and auth headers are reduced to fingerprints; TOTP parameters
become `***`. The `clientcache` scope tells you when the extension cache was
used. [docs/debug.md](docs/debug.md).

## Repository layout

```
slb.js              CLI entry point
grab-token.js       live client token fetcher
serve.cmd           Windows shortcut for `slb.js serve`
src/                engine: http, token, Spicy, lrclib, pack, serve, debug
docs/               architecture, server, clients, tokens, debugging
dev/                bench probes; not part of the shipped surface
```

## Credits

Word timings come from Spicy Lyrics; the endpoint response carries its own usage
notice and those terms are between you and Spicy. Line timings come from
lrclib. Spotify is not affiliated with this project.
