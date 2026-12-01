/**
 * Arca Scheduled & HTTP Worker Entrypoint Factory
 *
 * Wraps the OpenNext Cloudflare Worker fetch handler and handles Cloudflare
 * Cron Triggers by invoking POST /api/cron/cleanup with CRON_SECRET authorization.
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

export function createWorkerHandler<E extends WorkerEnv = WorkerEnv>(
  delegate: WorkerFetchDelegate<E>
): ExportedHandler<E> {
  return {
    async fetch(request, env, ctx) {
      return delegate.fetch(request, env, ctx)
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
