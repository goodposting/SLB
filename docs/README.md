# SLB docs

| Page | Read it when |
|---|---|
| [architecture.md](architecture.md) | You want the whole picture: request flow, modules, credentials, caches, failures |
| [server.md](server.md) | You are calling the HTTP API or writing an SLObjPack decoder |
| [client.md](client.md) | You are wiring a HUD, an overlay, or BestClient |
| [tokens.md](tokens.md) | You need `sp_dc`, a token, or you are asking "why 401" |
| [debug.md](debug.md) | Something is off and you want the trace, doctor, or cache tools |

Quick map:

```
track id ──▶ Spicy /query ──▶ SLObjPack ──▶ lines[]/words[] ──▶ client clock
                   │
                   ├─ line-only ──▶ Spicy extension cache ──▶ word timings
                   │
                   └─ miss ──▶ lrclib ──▶ line timings ──▶ same shape
```

The engine is in `src/`. The shipped entry points are `slb.js` (CLI and HTTP
server), `grab-token.js` (credential helper), and the `/want` bridge. Clients are
outside the repository: anything that can `GET /pack` or `GET /lyrics`.
