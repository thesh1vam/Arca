/**
 * Arca Scheduled & HTTP Worker Entrypoint Factory
 *
 * Wraps the OpenNext Cloudflare Worker fetch handler, enforces edge-wide
 * HTTP security headers on every response, and handles Cloudflare Cron Triggers
 * by invoking POST /api/cron/cleanup with CRON_SECRET authorization.
 */

export interface WorkerEnv {
  readonly CRON_SECRET?: string
  readonly [key: string]: unknown
}

export interface WorkerFetchDelegate<E extends WorkerEnv = WorkerEnv> {
  fetch(
    request: Request<unknown, IncomingRequestCfProperties<unknown>>,
    env: E,
    ctx: ExecutionContext
  ): Response | Promise<Response>
}

export const PRODUCTION_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https://lh3.googleusercontent.com",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ')

export function withSecurityHeaders(response: Response, request: Request): Response {
  if (response.status === 101) {
    return response
  }

  const headers = new Headers(response.headers)
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('X-Frame-Options', 'DENY')
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
  headers.set('Content-Security-Policy', PRODUCTION_CONTENT_SECURITY_POLICY)

  try {
    if (new URL(request.url).protocol === 'https:') {
      headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
    }
  } catch {
    // Ignore malformed request URLs
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

export function createWorkerHandler<E extends WorkerEnv = WorkerEnv>(
  delegate: WorkerFetchDelegate<E>
): ExportedHandler<E> {
  return {
    async fetch(request, env, ctx) {
      const response = await delegate.fetch(request, env, ctx)
      return withSecurityHeaders(response, request as unknown as Request)
    },

    async scheduled(_controller, env, ctx) {
      const cronSecret =
        typeof env?.CRON_SECRET === 'string' && env.CRON_SECRET.trim().length > 0
          ? env.CRON_SECRET
          : undefined

      if (!cronSecret) {
        console.error(
          JSON.stringify({
            timestamp: new Date().toISOString(),
            route: '/api/cron/cleanup',
            trigger: 'scheduled',
            outcome: 'server_error',
            error: {
              code: 'CRON_SECRET_UNCONFIGURED',
              message: 'Scheduled cleanup aborted: CRON_SECRET is not configured.',
            },
          })
        )
        return
      }

      const cleanupRequest = new Request('https://arca.internal/api/cron/cleanup', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cronSecret}`,
        },
      })

      ctx.waitUntil(
        Promise.resolve(
          delegate.fetch(
            cleanupRequest as unknown as Request<unknown, IncomingRequestCfProperties<unknown>>,
            env,
            ctx
          )
        )
      )
    },
  }
}
