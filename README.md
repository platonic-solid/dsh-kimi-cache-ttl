# dsh-kimi-cache-ttl

> **New here?** Read the [plain-English explainer](EXPLAINER.md) — the big picture, diagrams and screenshots — or the [agent notes](AGENTS.md).

A DeepSeek Harness plugin that runs a loopback HTTP proxy adding Kimi/Moonshot's explicit
context-cache TTL to Chat Completions / Responses requests.

## Why

Moonshot's implicit prompt cache defaults to a **5m TTL**. A cache hit renews the entry for free, but
after a 5-minute gap the whole prefix expires and the next request re-writes it at the cache-write
rate ($2/M for 5m, $4/M for 1h). Interactive sessions commonly pause longer than 5 minutes. Requesting
`ttl: "1h"` costs 2× the write once (renewals are free) and avoids those rewrites — in a measured
64-step session, two >5m pauses rewrote ~1.01M tokens (~$2.03).

The stock pi-ai adapter used by DSH's `llm-pi-ai` only emits `prompt_cache_options` on the OpenAI
Responses path and consumes `cacheRetention` only on the Anthropic path, so the Moonshot
`openai-completions` route has no config knob for the 1h TTL.

This plugin starts a proxy on `127.0.0.1:18712` that:

1. reads each POST to `/v1/chat/completions` or `/v1/responses`;
2. if the model id contains `kimi` (case-insensitive) and `prompt_cache_options` is absent, adds
   `"prompt_cache_options": {"mode":"implicit","ttl":"1h"}`;
3. forwards everything else — `Authorization`, streaming SSE, errors, other paths — unchanged.

Non-Kimi models and requests that already set `prompt_cache_options` pass through untouched.

## Install

```sh
dsh plugin --profile desktop add dsh-kimi-cache-ttl
```

Then point your Moonshot/Kimi provider's `baseURL` at the proxy. In your profile's `cordis.patch.yml`:

```yaml
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      moonshotai:
        displayName: Moonshot AI (Kimi)
        apiKeyEnv: MOONSHOTAI_API_KEY
        baseURL: http://127.0.0.1:18712/v1   # ← through the local proxy
        models:
          - id: kimi-k3.1-pro
          - id: kimi-k3
```

> **Careful:** an `llm-pi-ai` row override replaces the whole `providers` map — include every
> provider you use, not just `moonshotai`.

Remove `baseURL` to bypass the proxy — Moonshot then uses its default 5m TTL.

## Configuration (plugin row)

Override the `kimi-cache-ttl` row to change settings:

```yaml
- id: kimi-cache-ttl
  name: 'dsh-kimi-cache-ttl'
  config:
    port: 18712            # loopback port; also accepts env KIMI_CACHE_PORT
    ttl: 1h                # '1h' (default) | '5m' | 'off'
    upstream: https://api.moonshot.ai
    modelMatch: kimi       # case-insensitive substring in body.model
```

Environment fallbacks: `KIMI_CACHE_PORT`, `KIMI_CACHE_TTL`, `KIMI_CACHE_UPSTREAM`.

## Notes / limits

- `ttl: "1h"` doubles the cache-write rate ($4/M vs $2/M) — you break even after about two hits
  within the hour, and every further hit saves more. For one-shot calls `5m` is fine; set `ttl: 5m`
  or remove the plugin.
- Cache entries: `5m` and `1h` are separate caches and an entry's TTL is locked at first write.
- Moonshot's doc: https://platform.kimi.ai/docs/guide/context-caching — if upstream pi-ai adds
  `prompt_cache_options` support for Moonshot chat completions, this proxy becomes unnecessary.

## License

MIT — see [LICENSE](./LICENSE).
