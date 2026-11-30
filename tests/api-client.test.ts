/**
 * Frontend Defensive API Client & Error Boundary Unit Tests (Phase 11.1 Pass 3)
 *
 * Verifies resilient response handling across all edge failure modes:
 * - Successful JSON responses matching canonical ApiResponse<T>
 * - Valid canonical API error envelopes preserving error details and retry cooldowns
 * - Non-JSON HTML responses (Cloudflare 502/504 gateway errors)
 * - Plain-text error responses (413 Payload Too Large, 429 Too Many Requests)
 * - Empty response bodies (200 OK and non-2xx)
 * - Malformed JSON responses
 * - JSON with unexpected shapes (missing canonical envelopes)
 * - Network failures and fetch exceptions
 * - Abort / cancellation detection and safe error messages
 * - React Error Boundary components (app/error.tsx and app/global-error.tsx)
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  parseApiResponse,
  isAbortError,
  getSafeErrorMessage,
  getStatusFallback,
} from '../utils/api-client.ts'

test('api-client: successfully parses canonical success JSON response', async () => {
  const payload = {
    success: true,
    data: {
      id: 'arch-1',
      name: 'Distributed Cache',
      components: ['cache-node-1', 'cache-node-2'],
    },
  }
  const response = new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })

  const result = await parseApiResponse<typeof payload.data>(response)
  assert.equal(result.success, true)
  if (result.success) {
    assert.equal(result.data.id, 'arch-1')
    assert.equal(result.data.name, 'Distributed Cache')
    assert.deepEqual(result.data.components, ['cache-node-1', 'cache-node-2'])
  }
})

test('api-client: preserves valid canonical API error envelope and retry cooldown', async () => {
  const errorPayload = {
    success: false,
    error: {
      code: 'RATE_LIMITED',
      message: 'Rate limit exceeded. Please wait 30 seconds.',
      statusCode: 429,
      retryAfterSeconds: 30,
    },
  }
  const response = new Response(JSON.stringify(errorPayload), {
    status: 429,
    headers: { 'Content-Type': 'application/json' },
  })

  const result = await parseApiResponse(response)
  assert.equal(result.success, false)
  if (!result.success) {
    assert.equal(result.error.code, 'RATE_LIMITED')
    assert.equal(result.error.message, 'Rate limit exceeded. Please wait 30 seconds.')
    assert.equal(result.error.statusCode, 429)
    assert.equal(result.error.retryAfterSeconds, 30)
  }
})

test('api-client: handles non-JSON HTML gateway error (502/504) without leaking HTML or throwing SyntaxError', async () => {
  const htmlBody = `<!DOCTYPE html>
<html>
<head><title>502 Bad Gateway</title></head>
<body>
<center><h1>502 Bad Gateway</h1></center>
<hr><center>cloudflare-nginx (Ray ID: 7fc890123)</center>
</body>
</html>`

  const response = new Response(htmlBody, {
    status: 502,
    headers: { 'Content-Type': 'text/html' },
  })

  const result = await parseApiResponse(response)
  assert.equal(result.success, false)
  if (!result.success) {
    assert.equal(result.error.code, 'SERVICE_UNAVAILABLE')
    assert.equal(result.error.statusCode, 502)
    assert.equal(result.error.message, 'Gateway error or service timeout. Please retry.')
    assert.equal(result.error.message.includes('<!DOCTYPE'), false)
    assert.equal(result.error.message.includes('Ray ID'), false)
  }
})

test('api-client: handles plain-text 413 error without exposing raw text', async () => {
  const response = new Response('413 Request Entity Too Large: payload exceeded 100000 bytes', {
    status: 413,
    headers: { 'Content-Type': 'text/plain' },
  })

  const result = await parseApiResponse(response)
  assert.equal(result.success, false)
  if (!result.success) {
    assert.equal(result.error.code, 'INVALID_INPUT')
    assert.equal(result.error.statusCode, 413)
    assert.equal(
      result.error.message,
      'Request payload is too large. Please shorten your prompt or architecture.'
    )
    assert.equal(result.error.message.includes('100000'), false)
  }
})

test('api-client: handles plain-text 429 error with safe fallback message', async () => {
  const response = new Response('error code: 1015 (rate limit hit)', {
    status: 429,
    headers: { 'Content-Type': 'text/plain' },
  })

  const result = await parseApiResponse(response)
  assert.equal(result.success, false)
  if (!result.success) {
    assert.equal(result.error.code, 'RATE_LIMITED')
    assert.equal(result.error.statusCode, 429)
    assert.equal(
      result.error.message,
      'Rate limit exceeded. Please wait a moment before retrying.'
    )
  }
})

test('api-client: handles empty body on 503 service unavailable safely', async () => {
  const response = new Response('', {
    status: 503,
    headers: { 'Content-Type': 'text/plain' },
  })

  const result = await parseApiResponse(response)
  assert.equal(result.success, false)
  if (!result.success) {
    assert.equal(result.error.code, 'SERVICE_UNAVAILABLE')
    assert.equal(result.error.statusCode, 503)
    assert.equal(
      result.error.message,
      'AI service is temporarily unavailable. Please retry shortly.'
    )
  }
})

test('api-client: handles empty body on 200 OK safely without throwing SyntaxError', async () => {
  const response = new Response('   ', {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })

  const result = await parseApiResponse(response)
  assert.equal(result.success, false)
  if (!result.success) {
    assert.equal(result.error.code, 'INTERNAL_ERROR')
    assert.equal(result.error.statusCode, 200)
    assert.equal(result.error.message, 'An unexpected server error occurred. Please retry.')
  }
})

test('api-client: handles malformed JSON safely without throwing SyntaxError', async () => {
  const response = new Response('{"error": {"code": "INTERNAL_ER', {
    status: 500,
    headers: { 'Content-Type': 'application/json' },
  })

  const result = await parseApiResponse(response, 'Custom synthesis failure message.')
  assert.equal(result.success, false)
  if (!result.success) {
    assert.equal(result.error.code, 'INTERNAL_ERROR')
    assert.equal(result.error.statusCode, 500)
    assert.equal(result.error.message, 'Custom synthesis failure message.')
  }
})

test('api-client: handles unexpected JSON shapes (missing canonical envelope)', async () => {
  const response = new Response(JSON.stringify({ uncanonical: true, status: 'ok' }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })

  const result = await parseApiResponse(response)
  assert.equal(result.success, false)
  if (!result.success) {
    assert.equal(result.error.code, 'INTERNAL_ERROR')
    assert.equal(result.error.statusCode, 200)
    assert.equal(result.error.message, 'An unexpected server error occurred. Please retry.')
  }
})

test('api-client: handles unexpected JSON array shape', async () => {
  const response = new Response(JSON.stringify(['item1', 'item2']), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })

  const result = await parseApiResponse(response)
  assert.equal(result.success, false)
  if (!result.success) {
    assert.equal(result.error.code, 'INTERNAL_ERROR')
    assert.equal(result.error.statusCode, 200)
  }
})

test('api-client: getStatusFallback returns correct codes and user-safe defaults', () => {
  assert.deepEqual(getStatusFallback(400), {
    code: 'INVALID_INPUT',
    message: 'Invalid request. Please check your input and try again.',
  })
  assert.deepEqual(getStatusFallback(401), {
    code: 'UNAUTHORIZED',
    message: 'Authentication required. Please sign in with Google.',
  })
  assert.deepEqual(getStatusFallback(404), {
    code: 'RESOURCE_NOT_FOUND',
    message: 'The requested resource was not found.',
  })
  assert.deepEqual(getStatusFallback(413), {
    code: 'INVALID_INPUT',
    message: 'Request payload is too large. Please shorten your prompt or architecture.',
  })
  assert.deepEqual(getStatusFallback(429), {
    code: 'RATE_LIMITED',
    message: 'Rate limit exceeded. Please wait a moment before retrying.',
  })
  assert.deepEqual(getStatusFallback(502), {
    code: 'SERVICE_UNAVAILABLE',
    message: 'Gateway error or service timeout. Please retry.',
  })
  assert.deepEqual(getStatusFallback(504), {
    code: 'SERVICE_UNAVAILABLE',
    message: 'Gateway error or service timeout. Please retry.',
  })
  assert.deepEqual(getStatusFallback(503), {
    code: 'SERVICE_UNAVAILABLE',
    message: 'AI service is temporarily unavailable. Please retry shortly.',
  })
  assert.deepEqual(getStatusFallback(500), {
    code: 'INTERNAL_ERROR',
    message: 'An unexpected server error occurred. Please retry.',
  })
})

test('api-client: isAbortError correctly identifies DOMException and Error aborts', () => {
  assert.equal(isAbortError(null), false)
  assert.equal(isAbortError(undefined), false)
  assert.equal(isAbortError(new Error('Normal error')), false)

  const abortError = new Error('The operation was aborted')
  abortError.name = 'AbortError'
  assert.equal(isAbortError(abortError), true)

  if (typeof DOMException !== 'undefined') {
    const domAbort = new DOMException('The user aborted a request.', 'AbortError')
    assert.equal(isAbortError(domAbort), true)
  }
})

test('api-client: getSafeErrorMessage sanitizes raw errors and masks SyntaxError', () => {
  const abortErr = new Error('aborted')
  abortErr.name = 'AbortError'
  assert.equal(getSafeErrorMessage(abortErr), 'Request was cancelled.')

  const fetchErr = new TypeError('Failed to fetch')
  assert.equal(
    getSafeErrorMessage(fetchErr),
    'Network connection error. Please verify your internet connection and retry.'
  )

  const syntaxErr = new SyntaxError('Unexpected token < in JSON at position 0')
  assert.equal(
    getSafeErrorMessage(syntaxErr),
    'Received an invalid response from the server.'
  )

  const normalErr = new Error('Validation constraint failed for systemName')
  assert.equal(
    getSafeErrorMessage(normalErr),
    'Validation constraint failed for systemName'
  )

  // Multiline error (e.g. raw stack trace) is sanitized to fallback
  const stackErr = new Error('Error\n  at Object.<anonymous> (/var/task/index.js:12:34)')
  assert.equal(
    getSafeErrorMessage(stackErr, 'Safe fallback message.'),
    'Safe fallback message.'
  )
})

test('error-boundary: RootError conforms to Next.js App Router error boundary contract', () => {
  const rootErrorPath = path.resolve(process.cwd(), 'app', 'error.tsx')
  assert.ok(fs.existsSync(rootErrorPath), 'app/error.tsx must exist')

  const content = fs.readFileSync(rootErrorPath, 'utf-8')

  // Next.js convention: Error boundary must be a Client Component
  assert.match(content, /'use client'/, "app/error.tsx must declare 'use client'")

  // Must export default component accepting error and reset
  assert.match(
    content,
    /export\s+default\s+function\s+RootError\s*\(\s*\{[^}]*error[^}]*reset[^}]*\}\s*:\s*RootErrorProps\s*\)/,
    'app/error.tsx must export default function RootError with error and reset props'
  )

  // Must provide reset action invocation
  assert.match(content, /reset\(\)/, 'app/error.tsx must provide a reset recovery action')

  // Must not expose raw stack trace to user
  assert.equal(content.includes('error.stack'), false, 'app/error.tsx must not leak error.stack')
})

test('error-boundary: GlobalError conforms to Next.js root layout replacement requirements', () => {
  const globalErrorPath = path.resolve(process.cwd(), 'app', 'global-error.tsx')
  assert.ok(fs.existsSync(globalErrorPath), 'app/global-error.tsx must exist')

  const content = fs.readFileSync(globalErrorPath, 'utf-8')

  // Next.js convention: Global error boundary must be a Client Component
  assert.match(content, /'use client'/, "app/global-error.tsx must declare 'use client'")

  // Must define its own html and body tags to replace root layout
  assert.match(content, /<html\s+lang=["']en["']/, 'app/global-error.tsx must define <html> tag')
  assert.match(content, /<body/, 'app/global-error.tsx must define <body> tag')

  // Must export default component accepting error and reset
  assert.match(
    content,
    /export\s+default\s+function\s+GlobalError\s*\(\s*\{[^}]*error[^}]*reset[^}]*\}\s*:\s*GlobalErrorProps\s*\)/,
    'app/global-error.tsx must export default function GlobalError with error and reset props'
  )

  // Must provide reset action invocation
  assert.match(content, /reset\(\)/, 'app/global-error.tsx must provide a reset recovery action')

  // Must not leak error.stack to user
  assert.equal(
    content.includes('error.stack'),
    false,
    'app/global-error.tsx must not leak error.stack'
  )
})

test('api-client: handles HTTP 401 UNAUTHORIZED on canonical, empty, and non-JSON HTML responses', async () => {
  // Case A: Canonical JSON 401 response
  const canonical401 = new Response(
    JSON.stringify({
      success: false,
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication required. Please sign in with Google.',
        statusCode: 401,
      },
    }),
    {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    }
  )
  const resultA = await parseApiResponse(canonical401)
  assert.equal(resultA.success, false)
  if (!resultA.success) {
    assert.equal(resultA.error.code, 'UNAUTHORIZED')
    assert.equal(resultA.error.statusCode, 401)
    assert.equal(resultA.error.message, 'Authentication required. Please sign in with Google.')
  }

  // Case B: Empty body 401 response
  const empty401 = new Response('', {
    status: 401,
    headers: { 'Content-Type': 'text/plain' },
  })
  const resultB = await parseApiResponse(empty401)
  assert.equal(resultB.success, false)
  if (!resultB.success) {
    assert.equal(resultB.error.code, 'UNAUTHORIZED')
    assert.equal(resultB.error.statusCode, 401)
    assert.equal(resultB.error.message, 'Authentication required. Please sign in with Google.')
  }

  // Case C: Non-JSON HTML 401 response
  const html401 = new Response('<html><body><h1>401 Unauthorized</h1></body></html>', {
    status: 401,
    headers: { 'Content-Type': 'text/html' },
  })
  const resultC = await parseApiResponse(html401)
  assert.equal(resultC.success, false)
  if (!resultC.success) {
    assert.equal(resultC.error.code, 'UNAUTHORIZED')
    assert.equal(resultC.error.statusCode, 401)
    assert.equal(resultC.error.message, 'Authentication required. Please sign in with Google.')
  }
})

test('api-client: preserves retryAfterSeconds from Retry-After header and body across 429 responses', async () => {
  // Case A: Retry-After HTTP header on canonical error
  const header429 = new Response(
    JSON.stringify({
      success: false,
      error: {
        code: 'RATE_LIMITED',
        message: 'Rate limit exceeded.',
        statusCode: 429,
      },
    }),
    {
      status: 429,
      headers: {
        'Content-Type': 'application/json',
        'Retry-After': '45',
      },
    }
  )
  const resultA = await parseApiResponse(header429)
  assert.equal(resultA.success, false)
  if (!resultA.success) {
    assert.equal(resultA.error.code, 'RATE_LIMITED')
    assert.equal(resultA.error.retryAfterSeconds, 45)
  }

  // Case B: Non-JSON 429 with Retry-After header
  const plain429 = new Response('Too Many Requests', {
    status: 429,
    headers: {
      'Content-Type': 'text/plain',
      'Retry-After': '60',
    },
  })
  const resultB = await parseApiResponse(plain429)
  assert.equal(resultB.success, false)
  if (!resultB.success) {
    assert.equal(resultB.error.code, 'RATE_LIMITED')
    assert.equal(resultB.error.statusCode, 429)
    assert.equal(resultB.error.retryAfterSeconds, 60)
  }

  // Case C: Arbitrary JSON 429 with Retry-After header
  const uncanonical429 = new Response(JSON.stringify({ status: 'rate-limited' }), {
    status: 429,
    headers: {
      'Content-Type': 'application/json',
      'Retry-After': '15',
    },
  })
  const resultC = await parseApiResponse(uncanonical429)
  assert.equal(resultC.success, false)
  if (!resultC.success) {
    assert.equal(resultC.error.code, 'RATE_LIMITED')
    assert.equal(resultC.error.statusCode, 429)
    assert.equal(resultC.error.retryAfterSeconds, 15)
  }
})

