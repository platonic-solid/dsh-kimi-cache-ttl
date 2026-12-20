// dsh-kimi-cache-ttl — a loopback HTTP proxy that adds Kimi/Moonshot's
// explicit context-cache TTL to Chat Completions / Responses requests.
//
// Why this exists
// ---------------
// Moonshot's implicit prompt cache defaults to a 5m TTL. A hit renews the entry
// for free, but a pause longer than 5 minutes lets the cached prefix expire,
// and the next request rewrites the whole thing at the cache-write rate
// ($2/M for 5m, $4/M for 1h; model prices vary). Interactive coding sessions
// commonly pause longer than 5 minutes. Requesting `ttl: "1h"` costs 2× the
// write once (and renewals stay free) but avoids full-prefix rewrites; in a
// measured 64-step session two >5m pauses rewrote ~1.01M tokens (~$2.03).
//
// The stock pi-ai adapter (used by DSH's llm-pi-ai) only emits
// `prompt_cache_options` on the OpenAI Responses path and consumes
// `cacheRetention` only on the Anthropic path — on the Moonshot
// openai-completions route there is no config knob for the 1h TTL.
//
// This plugin starts a loopback HTTP proxy that injects
//   "prompt_cache_options": {"mode": "implicit", "ttl": "1h"}
// into JSON bodies whose model matches a Moonshot model, and passes everything
// else (auth headers, streaming, errors) through unchanged. Point your
// moonshotai provider's baseURL at http://127.0.0.1:<port>/v1 (see README).

import http from 'node:http'
import https from 'node:https'

export const name = 'dsh-kimi-cache-ttl'

const DEFAULT_PORT = 18712
const DEFAULT_UPSTREAM = 'https://api.moonshot.ai'

function normalizeTtl(raw) {
  const value = String(raw ?? '1h').trim().toLowerCase()
  if (value === 'off' || value === 'none' || value === '') return null
  return value === '5m' || value === '1h' ? value : '1h'
}

function resolveSettings(config = {}) {
  const port = Number(config.port ?? process.env.KIMI_CACHE_PORT ?? process.env.KIMI_CACHE_PROXY_PORT ?? DEFAULT_PORT)
  const ttl = normalizeTtl(config.ttl ?? process.env.KIMI_CACHE_TTL ?? '1h')
  const upstream = config.upstream ?? process.env.KIMI_CACHE_UPSTREAM ?? DEFAULT_UPSTREAM
  const modelMatch = String(config.modelMatch ?? 'kimi').toLowerCase()
  return { port, ttl, upstream, modelMatch }
}

function shouldInject(url, method) {
  if (method !== 'POST') return false
  return /\/chat\/completions\b/.test(url) || /\/responses\b/.test(url)
}

/**
 * Start the cache-TTL proxy. Returns { port, server, close }.
 * @param {{ port?: number, upstream?: string, ttl?: string | null, modelMatch?: string, logger?: { info?: Function, warn?: Function } }} options
 */
export function startKimiCacheProxy(options = {}) {
  const settings = resolveSettings({
    port: options.port,
    upstream: options.upstream,
    ttl: options.ttl === undefined ? undefined : (options.ttl === null ? 'off' : options.ttl),
    modelMatch: options.modelMatch,
  })
  const { port, ttl, upstream, modelMatch } = settings
  const logger = options.logger
  const target = new URL(upstream)
  const transport = target.protocol === 'https:' ? https : http

  const server = http.createServer(async (req, res) => {
    let body = Buffer.alloc(0)
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      body = Buffer.concat(chunks)
    } catch (error) {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: `dsh-kimi-cache-ttl: could not read request body: ${error?.message ?? error}`, type: 'proxy_error' } }))
      return
    }

    let outBody = body
    if (ttl && body.length > 0 && shouldInject(req.url ?? '', req.method ?? '')) {
      try {
        const json = JSON.parse(body.toString('utf8'))
        const model = typeof json?.model === 'string' ? json.model.toLowerCase() : ''
        if (model.includes(modelMatch) && json.prompt_cache_options === undefined) {
          json.prompt_cache_options = { mode: 'implicit', ttl }
          outBody = Buffer.from(JSON.stringify(json), 'utf8')
          logger?.info?.(`dsh-kimi-cache-ttl: prompt_cache_options ttl=${ttl} for ${json.model}`)
        }
      } catch {
        // Not JSON (or unparsable): forward the original bytes untouched.
      }
    }

    const headers = { ...req.headers }
    delete headers.host
    delete headers['content-length']
    headers['content-length'] = String(outBody.length)

    const upReq = transport.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || undefined,
        path: req.url ?? '/',
        method: req.method,
        headers,
      },
      upRes => {
        res.writeHead(upRes.statusCode ?? 502, upRes.headers)
        upRes.pipe(res)
        upRes.on('error', () => res.destroy())
      },
    )
    upReq.on('error', error => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: `dsh-kimi-cache-ttl: upstream error: ${error?.message ?? error}`, type: 'proxy_error' } }))
    })
    req.on('aborted', () => upReq.destroy())
    upReq.end(outBody)
  })

  let closed = false
  let retries = 0
  server.on('listening', () => {
    retries = 0
    logger?.info?.(`dsh-kimi-cache-ttl: listening on http://127.0.0.1:${port}/v1 (ttl=${ttl ?? 'off'})`)
  })
  server.on('error', error => {
    if (closed) return
    // A hot reload can bind the new generation before the old one releases the
    // port; retry briefly instead of leaving Kimi with a refused connection.
    if (error?.code === 'EADDRINUSE' && retries < 20) {
      retries += 1
      setTimeout(() => {
        if (!closed) server.listen(port, '127.0.0.1')
      }, 250).unref?.()
      return
    }
    logger?.warn?.(`dsh-kimi-cache-ttl: could not listen on 127.0.0.1:${port}: ${String(error)}`)
  })
  server.listen(port, '127.0.0.1')

  return {
    port,
    server,
    close: () => new Promise(resolve => {
      closed = true
      if (!server.listening) return resolve()
      server.close(() => resolve())
    }),
  }
}

export function apply(ctx, config = {}) {
  ctx.effect(() => {
    const proxy = startKimiCacheProxy({ ...config, logger: ctx.logger })
    return () => {
      proxy.close()
    }
  }, 'dsh-kimi-cache-ttl: server')
}
