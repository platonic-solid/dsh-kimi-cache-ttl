# AGENTS.md — dsh-kimi-cache-ttl

Machine-readable summary for AI agents.

## What this is

- **Kind:** DeepSeek Harness (dsh) plugin bundle — plain Node ESM, no deps.
- **Does:** starts a loopback HTTP proxy (`127.0.0.1:18712` by default) that adds
  `prompt_cache_options: { mode: "implicit", ttl: "1h" }` to Kimi/Moonshot
  Chat Completions / Responses requests when absent; forwards everything else
  unchanged (auth headers, streaming SSE, errors, other paths).
- **Package:** `dsh-kimi-cache-ttl` v0.1.0 · MIT · type module · main `index.js`
- **Engines:** `dsh >= 0.2.1-rc.5` · bundle patch `cordis.patch.yml`

## Layout

```
index.js            plugin: exports name, startKimiCacheProxy(options), apply(ctx, config)
cordis.patch.yml    bundle layer: inserts row id "kimi-cache-ttl" name "dsh-kimi-cache-ttl"
README.md           rationale, install, config
docs/diagram-flow.svg       big-picture + timeline diagram
docs/screenshot-proxy.png   real proxy test output (mock upstream)
icon.svg / icon.png repo icon
```

## API surface

- `startKimiCacheProxy({ port?, upstream?, ttl?, modelMatch?, logger? })`
  → `{ port, server, close(): Promise }`. Exported for tests/tools.
- `apply(ctx, config)` registers the proxy on the DSH context (effect-managed).
- Settings resolution: `config.port ?? KIMI_CACHE_PORT ?? KIMI_CACHE_PROXY_PORT ?? 18712`;
  `ttl = config.ttl ?? KIMI_CACHE_TTL ?? '1h'` (accepted: `1h`, `5m`, `off|none|''`);
  `upstream = config.upstream ?? KIMI_CACHE_UPSTREAM ?? https://api.moonshot.ai`;
  `modelMatch = config.modelMatch ?? 'kimi'` (case-insensitive substring).

## Behaviour (exact rules)

1. Inject only when: method is `POST`, path matches `/chat/completions` or
   `/responses`, body is JSON with `model` (string) containing `modelMatch`,
   and `json.prompt_cache_options === undefined`.
2. Then set `prompt_cache_options = { mode: "implicit", ttl }` (ttl from config; if `null`, no injection).
3. Otherwise forward original bytes untouched. Non-JSON bodies are forwarded as-is.
4. Headers: copies request headers, drops `host`, recomputes `content-length`.
5. On upstream error → 502 `{ error: { message, type: "proxy_error" } }`.
6. On `EADDRINUSE`: retries the listen up to 20 times, 250 ms apart (hot-reload safe).
7. Logs (through `logger.info`): `dsh-kimi-cache-ttl: listening on http://127.0.0.1:<port>/v1 (ttl=<ttl>)`
   and `dsh-kimi-cache-ttl: prompt_cache_options ttl=<ttl> for <model>`.

## Install / configure

```sh
dsh plugin --profile desktop add dsh-kimi-cache-ttl
```

Point the Moonshot provider's `baseURL` at `http://127.0.0.1:18712/v1` (in the
`llm-pi-ai` row). Override row `id: kimi-cache-ttl` to set `port`, `ttl`,
`upstream`, `modelMatch`. Env: `KIMI_CACHE_PORT`, `KIMI_CACHE_TTL`,
`KIMI_CACHE_UPSTREAM`.
**Warning:** an `llm-pi-ai` row override replaces the whole `providers` map.

## Quick self-test (used for the screenshot)

```js
import { startKimiCacheProxy } from './index.js'
// start a local mock upstream (http), then:
const p = startKimiCacheProxy({ port: 28712, upstream: 'http://127.0.0.1:<mock>' })
// POST {"model":"kimi-k3", "messages":[...]} -> upstream sees prompt_cache_options {mode:"implicit",ttl:"1h"}
// POST {"model":"deepseek-chat", ...}         -> upstream sees no prompt_cache_options
await p.close()
```

## Limits / constraints for agents

- 1h TTL doubles the cache-write rate ($4/M vs $2/M); break-even ≈ 2 hits in the
  hour. Suggest `ttl: 5m` / `off` for one-shot use.
- 5m and 1h are separate caches; TTL is locked at first write.
- Loopback only; no auth on the proxy port — do not bind/expose publicly.
- If the underlying adapter adds `prompt_cache_options` support, this plugin is
  obsolete. Upstream docs: https://platform.kimi.ai/docs/guide/context-caching
- Cost evidence: 64-step session, two >5m pauses, ~1.01 M tokens rewritten (~$2.03).
