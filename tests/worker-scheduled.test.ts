/**
 * Arca Scheduled Worker Entrypoint & Wrangler Cron Trigger Tests (Stage 4 PR 3)
 *
 * Verifies:
 * 1. worker.scheduled() dispatches POST https://arca.internal/api/cron/cleanup with
 *    Authorization: Bearer <CRON_SECRET> and registers the work via ctx.waitUntil().
 * 2. worker.scheduled() logs a structured JSON CRON_SECRET_UNCONFIGURED error via
 *    console.error without throwing or invoking fetch when CRON_SECRET is missing or empty.
 * 3. worker.fetch() forwards inbound HTTP requests to the OpenNext worker delegate.
 * 4. wrangler.jsonc sets main to "worker.ts" and defines the "0 3 * * *" cron trigger.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { createWorkerHandler, type WorkerEnv, type WorkerFetchDelegate } from '../worker-handler.ts'

function createMockExecutionContext() {
  const waitUntilPromises: Promise<unknown>[] = []
  const ctx = {
    waitUntil(promise: Promise<unknown>) {
      waitUntilPromises.push(promise)
    },
    passThroughOnException() {},
    props: {},
  } as unknown as ExecutionContext

  return { ctx, waitUntilPromises }
}

function createMockScheduledController(): ScheduledController {
  return {
    cron: '0 3 * * *',
    scheduledTime: Date.now(),
    noRetry() {},
  } as unknown as ScheduledController
}

test('worker.scheduled dispatches POST /api/cron/cleanup with Bearer CRON_SECRET via ctx.waitUntil', async () => {
  const captured: Array<{
    method: string
    url: string
    authorization: string | null
    env: WorkerEnv
  }> = []

  const delegate: WorkerFetchDelegate = {
    async fetch(request, env) {
      captured.push({
        method: request.method,
        url: request.url,
        authorization: request.headers.get('authorization'),
        env,
      })
      return new Response(JSON.stringify({ success: true, prunedChunks: 3 }), { status: 200 })
    },
  }

  const handler = createWorkerHandler(delegate)
  const { ctx, waitUntilPromises } = createMockExecutionContext()
  const controller = createMockScheduledController()
  const env: WorkerEnv = { CRON_SECRET: 'cron-secret-stage4-xyz' }

  await handler.scheduled!(controller, env, ctx)

  assert.equal(waitUntilPromises.length, 1, 'ctx.waitUntil must receive the cleanup dispatch promise')
  const response = (await waitUntilPromises[0]) as Response
  assert.equal(response.status, 200)

  assert.equal(captured.length, 1)
  assert.equal(captured[0]?.method, 'POST')
  assert.equal(captured[0]?.url, 'https://arca.internal/api/cron/cleanup')
  assert.equal(captured[0]?.authorization, 'Bearer cron-secret-stage4-xyz')
  assert.equal(captured[0]?.env, env)
})

test('worker.scheduled logs structured CRON_SECRET_UNCONFIGURED error without throwing when CRON_SECRET is unset or blank', async () => {
  let fetchCalled = false
  const delegate: WorkerFetchDelegate = {
    async fetch() {
      fetchCalled = true
      return new Response('ok', { status: 200 })
    },
  }

  const handler = createWorkerHandler(delegate)
  const originalConsoleError = console.error
  const loggedLines: string[] = []
  console.error = (...args: unknown[]) => {
    loggedLines.push(args.map((a) => String(a)).join(' '))
  }

  try {
    for (const badEnv of [{}, { CRON_SECRET: '   ' }] as WorkerEnv[]) {
      const { ctx, waitUntilPromises } = createMockExecutionContext()
      await handler.scheduled!(createMockScheduledController(), badEnv, ctx)
      assert.equal(waitUntilPromises.length, 0, 'Must not call waitUntil when secret is missing')
    }

    assert.equal(fetchCalled, false, 'Must not invoke fetch when CRON_SECRET is unconfigured')
    assert.equal(loggedLines.length, 2)

    for (const line of loggedLines) {
      const parsed = JSON.parse(line) as {
        route: string
        trigger: string
        outcome: string
        error: { code: string; message: string }
      }
      assert.equal(parsed.route, '/api/cron/cleanup')
      assert.equal(parsed.trigger, 'scheduled')
      assert.equal(parsed.outcome, 'server_error')
      assert.equal(parsed.error.code, 'CRON_SECRET_UNCONFIGURED')
    }
  } finally {
    console.error = originalConsoleError
  }
})

test('worker.fetch delegates HTTP requests directly to OpenNext worker', async () => {
  const incomingReq = new Request('https://arca.example.com/api/health', { method: 'GET' })
  const env: WorkerEnv = { CRON_SECRET: 'secret-123' }
  const { ctx } = createMockExecutionContext()

  const delegate: WorkerFetchDelegate = {
    async fetch(request, passedEnv, passedCtx) {
      assert.equal(request, incomingReq as unknown)
      assert.equal(passedEnv, env)
      assert.equal(passedCtx, ctx)
      return new Response(JSON.stringify({ status: 'ok' }), { status: 200 })
    },
  }

  const handler = createWorkerHandler(delegate)
  const res = await handler.fetch!(
    incomingReq as unknown as Request<unknown, IncomingRequestCfProperties<unknown>>,
    env,
    ctx
  )

  assert.equal(res.status, 200)
  const body = (await res.json()) as { status: string }
  assert.equal(body.status, 'ok')
})

test('wrangler.jsonc configures worker.ts main entrypoint and scheduled cron trigger', () => {
  const content = fs.readFileSync('wrangler.jsonc', 'utf-8')
  const sanitized = content.replace(/\/\/.*$/gm, '')
  const config = JSON.parse(sanitized) as {
    main?: string
    triggers?: { crons?: string[] }
  }

  assert.equal(config.main, 'worker.ts')
  assert.ok(Array.isArray(config.triggers?.crons), 'triggers.crons must be an array')
  assert.ok(config.triggers?.crons?.includes('0 3 * * *'), 'Must configure daily 03:00 UTC cron trigger')
})
