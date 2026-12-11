# dev

Bench probes from building SLB. They are not part of the shipped surface, are
not wired into `package.json`, and several make real provider requests. Kept so
the measurements behind the docs can be re-run instead of rediscovered.

Run from the repository root:

```bash
# payload and timing
node dev/raw-line-probe.js <id>        # raw Spicy line shape (Lead/Syllables, static)
node dev/offset-compare.js <id>        # Spicy word timings vs lrclib line timings
node dev/clock-probe.js                # page progress sources and extrapolation
node dev/progress-sources.js           # which progress fields the client exposes

# credentials and the API
node dev/token-forge.js                # a fabricated token is refused
node dev/wrong-token.js                # Spicy's answer for a flipped token
node dev/wrong-token-shape.js          # header/auth shape checks
node dev/anon-search.js                # anonymous token against the partner catalog
node dev/use-my-token.js               # current token through Spicy + the resolver
node dev/spicy-version.js              # version/UA weather check
node dev/version-probe.js              # running client version vs API version

# word-sync rescue
node dev/source-compare-probe.js       # extension cache source vs fresh API source
node dev/extension-cache-probe.js <id> # cached payload type/source/age
node dev/cache-normalize-probe.js <id> # normalize the cached payload

# adjacent endpoints
node dev/spotify-lyrics-probe.js <id>  # Spotify color-lyrics, client-token flow
node dev/color-sync-scan.js            # syncType across a handful of tracks

# bridge
node dev/bridge-loop.js                # /want -> /lyrics round trip

# token research
node dev/totp-live.js                  # current TOTP code from the live bundle
node dev/totp-pairs.js                 # known TOTP secret/code pairs
```

Most read the live config at `%APPDATA%\SLB\config.json`, so `node slb.js login`
or a running Spotify client with Spicetify must be in place first. Several read
the client page through the same read-only CDP port the server uses; none of
them start Spotify.
