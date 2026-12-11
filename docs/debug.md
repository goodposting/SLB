# Debugging

Three tools: a request trace, a health check, and a cache inspector. None of
them print raw credentials.

## Request trace

```bash
node slb.js lyrics <id> --debug
node slb.js serve --debug
SLB_DEBUG=1 node grab-token.js
SLB_DEBUG=1 node slb.js doctor --live
```

`--debug` is equivalent to `SLB_DEBUG=1` for that process. The trace goes to
**stderr** so stdout stays clean for JSON, LRC, and token output.

Format:

```
0.016s slb:spicy cache hit {"trackId":"1dXz9LsYZM1hXpHz6X3UYc"}
0.020s slb:library provider=spicy {"id":"…","source":"aml","lines":27,"words":245,"ms":7}
```

Each line carries elapsed seconds, a scope, and an optional JSON payload.
Scopes:

| Scope | Emitted by | Shows |
|---|---|---|
| `http` | `src/http.js` | method, sanitized URL, status, ms, bytes, auth fingerprint |
| `token` | `src/spotify.js` | which credential link answered, mint duration, expiry |
| `spicy` | `src/spicy.js` | cache hits, query duration, `httpStatus`, payload bytes |
| `library` | `src/library.js` | provider decision, fallback reason, totals |
| `clientcache` | `src/clientcache.js` | extension cache hit/miss and word count |
| `serve` | `src/serve.js` | method and path of each inbound request |
| `cli` | `slb.js` | a command's final error |

`clientcache` is the word-sync rescue: when the API has no words, this scope
says whether the Spicy extension's Cache API had a syllable payload for the
track. A hit looks like:

```
0.780s slb:clientcache using extension cache {"trackId":"1JoB7…","source":"spl","lines":30,"words":342}
0.782s slb:library provider=spicy (client cache) {"id":"1JoB7…","source":"spl","lines":30,"words":342,"client_cache":true,"ms":751}
```

A miss is silent; set `SLB_DEBUG=1` and look for `spicy unavailable` followed by
`provider=lrclib` to see the whole fallback.

Redaction:

- Tokens, cookies, and auth headers → `BQCuVq…jeMA (514)` fingerprints.
- `totp`, `totpServer`, `access_token`, `token`, `code` query parameters →
  `***`.
- Long strings in payloads are truncated at 160 characters.
- `NO_COLOR=1` removes ANSI styling if you are piping the trace.

Example of a fallback:

```
0.051s slb:http    <- 200 POST https://api.spicylyrics.org/query {"ms":184,"bytes":555,"auth":"BQCuVq…jeMA (514)"}
0.052s slb:spicy   answer {"httpStatus":401,"format":"json","bytes":555}
0.052s slb:library spicy unavailable, trying lrclib Spicy lyrics failed for …: Spotify API error
0.140s slb:library provider=lrclib {"title":"…","lines":60,"words":0,"ms":140}
```

That reads as: the token reached Spicy, Spotify refused it, and lines came from
lrclib. No guessing required.

## Health check

```bash
node slb.js doctor
node slb.js doctor --live
```

```
SLB doctor 1.2.0
[ok] node       v25.9.0 win32 x64
[ok] config     C:\Users\you\AppData\Roaming\SLB\config.json
[--] sp_dc      missing (use login --dc, or a live client)
[ok] token      session, 1074s left
[ok] client     port 8088, playing: Nebenmission — Nizi19, Karamel19, 1019
[ok] server     127.0.0.1:8788, last spicy/aml 27 lines
[ok] cache      22 entries, 265.3 KB
[ok] spicy      version 6.6.10, endpoint https://api.spicylyrics.org
[ok] lrclib     https://lrclib.net
```

`[ok]` fine, `[--]` works without it, `[!!]` will break lyrics. `--live` also
fetches the current track and prints the winning provider, so a token problem
shows up as a real request instead of a config guess.

`doctor` never writes. It reads config, probes the client port, calls the local
server's `/health`, and lists cache files.

## Word-sync rescue check

When a track says `line-synced` but the Spicy extension is showing it
word-by-word, compare the API answer with the extension's cached entry:

```bash
node dev/source-compare-probe.js          # cached source vs fresh API source
node dev/cache-normalize-probe.js <id>    # normalize the cached payload
```

`source-compare-probe.js` prints `spl` for community word-sync and `aml` for
Apple Music; a cached `Syllable` next to a fresh `Line` is exactly the case the
rescue handles. `SLB_CLIENT_CACHE=0` disables the rescue for one process if you
want to see the raw API behavior.

The rescue only reads. It opens the page's
`caches.open("SpicyLyrics_LyricsStore_g1")`, finds the entry ending in
`/<trackId>`, checks `ExpiresAt`, and returns `Content`. Nothing is written back.

## Cache

```bash
node slb.js cache          # list with size and age
node slb.js cache clear    # wipe
```

Files live in `%APPDATA%\SLB\cache`. Spicy entries are valid for 6 h, lrclib for
12 h; stale files are ignored on read, so clearing is only needed when a
provider fixed bad data.

## Environment variables

| Variable | Effect |
|---|---|
| `SLB_DEBUG` | `1`/`true`/`on` enables the trace |
| `NO_COLOR` | disables ANSI colors in the trace |
| `SLB_TOKEN` | bearer token for one process |
| `SLB_SP_DC` | cookie for one process (saved on first use) |
| `SLB_CONFIG_DIR` | alternate config/cache directory |
| `SLB_CDP_PORTS` | devtools ports to probe, default `8088,9222,9333,9229` |
| `SLB_CLIENT_CACHE` | `0` disables the extension-cache word-sync rescue |
| `SLB_SPICY_API` | alternate Spicy API base |
| `SLB_LRCLIB_API` | alternate lrclib base |

`SLB_CONFIG_DIR` is the clean way to test a fresh install without touching a
real account:

```bash
mkdir /tmp/slb-test
SLB_CONFIG_DIR=/tmp/slb-test SLB_CDP_PORTS=1 node slb.js search "test"
```

## Common failures, in order

| What you see | Check |
|---|---|
| `no Spotify devtools port` | Is the client open? Is Spicetify installed? `doctor` |
| `no lyrics · spicy: … static text only` | Try with the client open (extension cache), then lrclib |
| `line-synced` for a track the extension shows word-by-word | `node dev/source-compare-probe.js`; the API may have dropped `spl` |
| Words consistently early/late | Provider data, not the clock. Store an offset in the client |
| `token fresh yes` but Spicy 401 | `--debug`: anonymous token? expired between mint and call? `doctor --live` |
| Search fails, lyrics fine | Catalog throttled; pass `--id` or `--title` with the id |
| Server answers `none` for every track | `doctor` — likely no credential and no client |
