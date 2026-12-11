# Tokens and `sp_dc`

SLB needs a Spotify web-player bearer token for exactly two requests:

| Request | Header |
|---|---|
| Partner catalog (search, track metadata) | `Authorization: Bearer <token>` |
| Spicy Lyrics `/query` | `Authorization: <token>` and `SpicyLyrics-WebAuth: Bearer <token>` |

There is no Spicy API key, no developer account, and no invite in this flow. The
token is your own Spotify session, which is also why the self-hosted server works
without an application to Spicy. See [server.md](server.md) for what the
server does with it.

Nothing else uses it. Playback, profiles, playlists, and the library are never
touched. lrclib needs no token at all, which is why lyrics keep working when the
credential dies mid-session.

## What the token is

A `BQ…` bearer string, typically 500+ characters, opaque. It is **not** a JWT:
no dots, no signature, no claims to inspect. Only Spotify can validate it, by
looking it up server-side. That has a direct consequence: a token cannot be
"forged". A hand-made `BQxxx…` string is refused exactly like an expired one,
and a genuine anonymous token is refused by Spicy because it is not a logged-in
session.

Lifetime is about one hour. Every mint response carries
`accessTokenExpirationTimestampMs`; SLB stores that and refreshes 90 seconds
before it.

## How the token is minted

```
GET https://open.spotify.com/api/token
    ?reason=init
    &productType=web-player
    &totp=<6 digits>
    &totpVer=61
    &totpServer=<same 6 digits>

User-Agent: <Spotify desktop UA>
Cookie: sp_dc=<session cookie>

200 OK
{
  "accessToken": "BQ…",
  "accessTokenExpirationTimestampMs": 1797005188000,
  "isAnonymous": false,
  "clientId": "…"
}
```

Two things gate it:

- **`sp_dc`** — the long-lived session cookie from a logged-in
  `open.spotify.com`. This is the actual credential. Without it, the endpoint
  still answers 200, but with a 144-char token and `isAnonymous: true`.
- **TOTP** — a 6-digit RFC 6238 code, 30-second window, derived from a secret
  that ships inside the web-player bundle. The secret has a version (`totpVer`,
  currently 61) and rotates when Spotify deploys a new player.

`src/totp.js` mines the secret from the bundle the same way the web player
does: find the obfuscated entry shaped `secret: '…', version: 61`, deobfuscate
the digits (`i % 33 + 9`), base32-decode, HMAC-SHA1 over the 30-second counter.
`src/hashes.js` does the same for the Partner GraphQL persisted-query hashes.
Both are cached in the config and re-mined when a request says they are stale.

You do not need to run any of that by hand. `login` and `token` do it.

## Credential order

`src/spotify.js :: refreshToken` tries these in order:

1. `SLB_TOKEN` environment variable.
2. Cached token in config while fresh (>90 s) and non-anonymous.
3. `sp_dc` → TOTP → mint. **This wins over the live client** once it is set.
4. Live token from the running Spotify client's devtools page (read-only).
5. Anonymous mint (catalog only; Spicy will refuse).

Check which link is active with `--debug`:

```
node slb.js status
node slb.js token --debug
```

## How to get `sp_dc`

`sp_dc` is an HttpOnly cookie. It is not visible to `document.cookie`; read it
from the browser's cookie panel.

### Chrome / Edge / Brave / Opera (Windows)

1. Open <https://open.spotify.com> and log in.
2. `F12` → **Application** tab (Chrome/Edge) → **Cookies** →
   `https://open.spotify.com`.
3. Find the row named `sp_dc`.
4. Copy its **Value** (a long string, usually starting `AQ…`).
5. Store it:

   ```bash
   node slb.js login --dc <value>
   ```

### Firefox

1. Same page, logged in.
2. `F12` → **Storage** → **Cookies** → `https://open.spotify.com`.
3. Copy the `sp_dc` value.
4. `node slb.js login --dc <value>`

### Import from a local browser store

```bash
node slb.js login --import
```

Reads the cookie DB of the installed Spotify client, Chrome, Edge, Brave,
Opera, or Firefox (Windows paths in `src/cookies.js`). It copies the DB to a
temp file first, so a running browser is usually fine. Two cases fail:

- the browser holds an exclusive lock that also blocks the copy;
- Chrome's app-bound encryption (`v20` cookies) — the key lives in the browser
  process and cannot be read from disk.

Fall back to the DevTools copy above; that always works.

### The cookie is a password

Anyone with `sp_dc` can mint tokens for your account until the session is
revoked. Logging out of the web player (or "Log out of all devices" in the
account page) invalidates it. Do not commit `%APPDATA%\SLB\config.json`.

## What happens after `login --dc`

1. The cookie is saved to the config.
2. SLB requests the TOTP secret if it is not cached, and computes a code.
3. It calls the mint endpoint with `Cookie: sp_dc=…`.
4. The answer is checked:
   - `isAnonymous: false` → token + expiry saved, `logged in, token valid until …`.
   - `isAnonymous: true` → the cookie is expired or not logged in. SLB stops
     with: *"That sp_dc is not logged in: Spotify returned an anonymous token."*
5. From then on, every expiry re-mints silently from the same cookie. No client
   needs to be open, no browser, nothing.

To remove the stored credential, log out of the web player to revoke it server
side, then delete the `sp_dc` value from the config (or run
`node slb.js logout`, which clears the cookie and cached token locally).

## Does this work with normal Spotify?

Split the question in two.

**`sp_dc` — yes.** It is an account cookie. Stock Spotify, Spicetify, the web
player, a phone — irrelevant. If the account can open `open.spotify.com`, the
cookie can mint a token.

**The devtools shortcut — not by default.** Stock Spotify does not open a
debugging port. The copy on this machine exposes `8088` because Spicetify
enables it; you can see the flag on the renderer process:

```
Spotify.exe --type=renderer … --remote-debugging-port=8088
```

SLB only connects to that already-open port. It never launches Spotify or edits
its configuration. If you launch Spotify yourself with a debugging flag and the
build honours it, `grab-token.js` will find it; if not, the port simply is not
there and the fallback message says so. For a guaranteed setup on a stock
client, use `sp_dc`.

Anonymous tokens are the third state: no cookie, no client. They work for the
Partner catalog (`/search`), and are refused by Spicy with
`401 "Spotify API error"`. SLB then serves lrclib lines. `/health` reports
`token_is_anonymous: true`.

## Failure table

| Symptom | Cause | Fix |
|---|---|---|
| `401 Missing authorization` from Spicy | Empty or omitted auth headers | Let SLB send the token; do not call the endpoint bare |
| `401 Spotify API error` from Spicy | Token expired, anonymous, or not a session | `login --dc`, or open the client and `grab-token.js` |
| `That sp_dc is not logged in` | Cookie expired / logged out | Copy a fresh `sp_dc` |
| Token endpoint 400/401 | TOTP rotated or clock skew | SLB re-mines the secret; check the system clock |
| Search 429 | Rate limit | Wait; anonymous tokens hit it faster |
| Config shows `token expired` | Expiry passed and refresh failed | `doctor`, then one of the credential paths |
