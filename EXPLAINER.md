# What is this? — dsh-kimi-cache-ttl

**In one sentence:** a tiny messenger that sits on your own computer and adds
one "remember this longer" note to requests going to Kimi/Moonshot, so the AI's
memory of your conversation lasts **1 hour instead of 5 minutes**.

## The problem, in everyday terms

Every time you send a message to an AI, it re-reads the whole conversation so
far. That's expensive to keep re-reading, so providers like Moonshot keep a
**cached copy** of the "already read" part — like a bookmark — and charge much
less for re-using it.

By default that bookmark **expires after 5 minutes**. That's fine while you're
typing fast, but a real work session often has pauses: you go read something,
think, or make a coffee. When you come back after more than 5 minutes, the
bookmark is gone — so the next message re-reads and re-writes the whole prefix
again at the *higher* cache-write price.

Moonshot lets you ask for a **1-hour bookmark** instead. That costs twice as
much to write once, but every use after that is free — so for interactive
sessions it's much cheaper. The only catch: the stock DeepSeek Harness Kimi
connection has no setting for it.

This plugin is that missing setting.

## How it works

![What the Kimi cache-TTL proxy does](docs/diagram-flow.svg)

1. It starts a tiny web server on your own machine: **`127.0.0.1:18712`**.
2. You point DSH's Moonshot provider at it (`baseURL: http://127.0.0.1:18712/v1`).
3. For each request, if it's a Kimi chat request **and** it doesn't already
   carry a `prompt_cache_options` field, the proxy adds:

   ```json
   "prompt_cache_options": { "mode": "implicit", "ttl": "1h" }
   ```
4. Everything else — your API key, streaming replies, errors, other paths,
   other models — is passed straight through unchanged.

## Proof it works (actual test run)

![Local proxy test against a mock upstream](docs/screenshot-proxy.png)

A request with `model: "kimi-k3"` gets the field added. A `deepseek-chat`
request is forwarded untouched. (The screenshot comes from running the plugin's
`startKimiCacheProxy()` against a local mock upstream so no real API key was
used.)

## Install

```sh
dsh plugin --profile desktop add dsh-kimi-cache-ttl
```

Then in your profile's `cordis.patch.yml`, set the Moonshot provider's
`baseURL` to the proxy:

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

> **Careful:** an `llm-pi-ai` row override replaces the whole `providers` map —
> include every provider you use, not just `moonshotai`.

Remove `baseURL` to bypass the proxy and go back to the default 5-minute TTL.

## Configuration

```yaml
- id: kimi-cache-ttl
  name: 'dsh-kimi-cache-ttl'
  config:
    port: 18712            # loopback port; also KIMI_CACHE_PORT
    ttl: 1h                # '1h' (default) | '5m' | 'off'
    upstream: https://api.moonshot.ai
    modelMatch: kimi       # case-insensitive substring in body.model
```

Environment fallbacks: `KIMI_CACHE_PORT`, `KIMI_CACHE_TTL`,
`KIMI_CACHE_UPSTREAM`.

## Limits, honestly

- `ttl: "1h"` **doubles the cache-write rate** ($4/M vs $2/M). You break even
  after about two cache hits within the hour; one-shot calls gain nothing — use
  `ttl: 5m` or remove the plugin for those.
- `5m` and `1h` are separate caches; an entry's TTL is locked at its first write.
- If the AI client already sets `prompt_cache_options`, the proxy leaves it alone.
- This is a workaround: if the upstream adapter ever learns to send the field
  itself, the plugin becomes unnecessary.
- It is a **loopback** proxy on your machine with no authentication — fine for
  local use, don't expose the port to a network.
