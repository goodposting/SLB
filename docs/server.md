# HTTP server

```
node slb.js serve                  # 127.0.0.1:8788
node slb.js serve --port 9000
node slb.js serve --debug          # request trace on stderr
SLB_DEBUG=1 node slb.js serve      # same, via environment
```

This is the self-hosted replacement for the invite-gated Spicy Lyrics developer
API: no application, no API key, no account with Spicy. It makes the same
request the Spicy Lyrics extension makes, with your Spotify token, and serves
the answer on loopback. One process owns the credential, caches, and provider
fallback; clients only do an HTTP GET.

The server holds resolved bundles in memory (up to 64; cleared when full), so a
client that polls the same track does not re-hit the providers. Provider
payloads additionally have on-disk caches (6 h Spicy, 12 h lrclib).

It binds to loopback only and has no authentication. Do not expose it beyond the
machine; anything that can reach the port can use your Spotify token for lyric
lookups.

## Common parameters

`/lyrics`, `/lrc`, `/pack`, `/raw` accept the same query:

| Param | Meaning |
|---|---|
| `id` | Spotify track id, `spotify:track:` URI, or `open.spotify.com/track/` URL |
| `title` | Track title; used when `id` is absent, and for the lrclib fallback |
| `artist` | Artist string, comma separated |
| `album` | Optional album hint |
| `durationMs` | Duration in milliseconds; improves search and lrclib matching |
| `force=1` | Bypass caches and refetch |

Give either `id` or `title`. If both are present, `id` wins for Spicy and
`title` feeds lrclib if Spicy has nothing.

## `GET /health`

```json
{
  "ok": true,
  "sp_dc": false,
  "token_fresh": true,
  "token_is_anonymous": false,
  "token_expires_at": 1797005188000,
  "spicy_version": "6.6.10",
  "debug": false,
  "last": {
    "at": 1797004700000,
    "path": "/pack",
    "id": "IDHERE",
    "title": "Song Title",
    "artist": "Artist",
    "provider": "spicy",
    "source": "aml",
    "client_cache": false,
    "lines": 27,
    "words": 245,
    "spicy_error": null
  }
}
```

`last` is `null` until the first lyric request. `token_fresh` does not imply
non-anonymous; check both fields. `client_cache` says the answer came from the
Spicy extension's local cache because the API had no word timings; see
[Word-sync rescue](#word-sync-rescue).

## `GET /search?q=<words>&limit=<n>`

```json
{
  "query": "Query",
  "tracks": [
    {
      "id": "IDHERE",
      "name": "Song Name",
      "artists": ["Artist", "Artist2"],
      "album": "…",
      "durationMs": 110769
    }
  ]
}
```

`limit` is clamped to 1–30, default 10. Uses the Partner GraphQL catalog with
the current token, so an anonymous token is sufficient here.

## `GET /lyrics?...`

Normalized payload, ready to render:

```json
{
  "trackId": "1dXz9LsYZM1hXpHz6X3UYc",
  "type": "Syllable",
  "source": "aml",
  "provider": "spicy",
  "client_cache": false,
  "songWriters": ["…"],
  "startMs": 0,
  "endMs": 110769,
  "lineCount": 27,
  "wordCount": 245,
  "lines": [
    {
      "type": "Vocal",
      "oppositeAligned": false,
      "startMs": 9490,
      "endMs": 11740,
      "text": "Lyrics",
      "words": [
        {
          "text": "Lyrics",
          "startMs": 9490,
          "endMs": 9730,
          "partOfWord": false,
          "byteOffset": 0,
          "byteLength": 7,
          "charOffset": 0,
          "charLength": 7
        }
      ],
      "background": [],
      "nextLineStartMs": 11780,
      "fillEndMs": 11780
    }
  ]
}
```

For lrclib answers: `provider: "lrclib"`, `source: "lrclib"`, and each line
carries `words: []` (line-synced only) plus the same start/end/fill fields.
`wordCount === 0` means line-synced even when `provider` is `spicy` — some
uploads only have line timings. Use `wordCount`, not `provider`, to decide
whether a renderer can lift individual syllables.

`provider` is the honest label: `spicy`, `lrclib`, or `none` in an error.

### Word-sync rescue

Spicy can serve the same track in three shapes: `Syllable` (word timings),
`Line` (line starts), and `Static` (plain text, rejected). The shape is decided
per track and can change. When the API returns `Line` or `Static` but the Spicy
Lyrics extension is still showing that track word-by-word, SLB reads the
extension's seven-day Cache API entry for the track over the already-open,
read-only devtools port and serves that payload instead.

The response then has:

```json
{
  "provider": "spicy",
  "source": "spl",
  "client_cache": true,
  "lineCount": 30,
  "wordCount": 342
}
```

`source: "spl"` is Spicy Lyrics' own word-level source; `aml` is the Apple
Music line payload. `client_cache` is absent/false for a live API answer. The
rescue is skipped when the cached entry is itself line-only. Disable it with
`SLB_CLIENT_CACHE=0` for a server that must never touch the client page.

Nothing is written to the extension: one `Runtime.evaluate` reads
`caches.open("SpicyLyrics_LyricsStore_g1")` and returns the entry. See
[debug.md](debug.md#word-sync-rescue-check).


## `GET /lrc?...`

```
[re:SLB provider=spicy source=aml]
[00:09.49] Tausend Dinger in der LIDL-Tüte, lauf mit Emanet
[00:11.78] Schon in jungen Jahren Tunnel-Vision so wie Kodak Black
...
```

Enhanced LRC when word data exists, plain line LRC otherwise. The `[re:…]`
header is the only variable metadata; strip it if your parser is strict.

## `GET /pack?...`

The envelope BestClient and other SLObjPack consumers use:

```json
{
  "id": "IDHERE",
  "status": 200,
  "provider": "spicy",
  "source": "aml",
  "client_cache": false,
  "format": "json",
  "lineCount": 27,
  "wordCount": 245,
  "data": [[…values…], […opcodes…]]
}
```

`data` is passed straight to an SLObjPack decoder. `status` is inside the body
by contract; a non-200 envelope is not emitted — failures use HTTP 404 with a
different shape (below). `lineCount`/`wordCount` match the normalized payload
inside `data`, so a client can choose word vs line rendering before decoding.
When the extension cache answered, `source` is usually
`spl` and `client_cache` is `true`; the packed payload still has
`Content[].Lead.Syllables[]`, so the same decoder handles it.

Clients must check all three: HTTP 200, `status === 200`, and a decodable
2-array `data`.

## `GET /raw?...`

Same as `/pack` without the envelope: just `data`.

## Errors

Missing parameters:

```json
{ "error": "missing id or title" }        // HTTP 400
```

Nothing found:

```json
{
  "status": 404,
  "provider": "none",
  "error": "spicy: Spicy lyrics failed for <id>: static text only | lrclib: no synced lyrics",
  "spicyError": "Spicy lyrics failed for <id>: static text only"
}
```

The `error` string lists every reason, in the order tried. `spicyError` is
present even when lrclib answers successfully, because the payload is still
honest about what Spicy did — check `/health.last.spicy_error` for the same.

Unknown paths: `404 {"error":"not found"}`.

## CORS

`Access-Control-Allow-Origin: *`, methods `GET, POST, OPTIONS`, no credentials.
That is safe because the listener is loopback-only; it exists so local pages and
overlays can call the server without a proxy.

With `SLB_DEBUG=1` or `--debug`, `src/http.js` also traces every upstream call
on stderr with status, duration, byte count, and a token fingerprint. See
[debug.md](debug.md).

## Client contract in one paragraph

Poll `/pack?title=&artist=&durationMs=` when the track changes. On HTTP 200 and
`status === 200`, decode `data` with SLObjPack and keep `provider` for the
label. On 404, show the track without lyrics; do not clear the clock. Never
poll faster than the track changes — the server caches bundles, but the
providers do not need to be asked repeatedly.
