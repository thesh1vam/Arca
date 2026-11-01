/**
 * Bounded Request Payload Utilities (Phase 11.1)
 *
 * Implements bounded streaming request body consumption to prevent Denial of Service
 * and memory exhaustion across Arca API endpoints (POST /api/qa, POST /api/component/explain).
 *
 * Enforces a strict MAX_REQUEST_BODY_BYTES (100 KB) limit:
 * - Rejects oversized requests early via Content-Length header before stream reading.
 * - Enforces byte-level limits during stream consumption for chunked/missing Content-Length.
 * - Releases/cancels upstream stream reader upon size limit violation.
 * - Accurately counts UTF-8 bytes (not JS characters).
 * - Distinguishes 413 (Payload Too Large) from 400 (Malformed JSON).
 */

export const MAX_REQUEST_BODY_BYTES = 100_000

export type BoundedBodyResult<T = unknown> =
  | { readonly success: true; readonly data: T }
  | { readonly success: false; readonly response: Response }

export async function readBoundedJsonBody<T = unknown>(
  request: Request,
  maxBytes: number = MAX_REQUEST_BODY_BYTES
): Promise<BoundedBodyResult<T>> {
  // 1. Content-Type Header Verification (Phase 11.4 Pass 2B)
  const contentType = request.headers.get('content-type')
  if (!contentType) {
    return {
      success: false,
      response: Response.json(
        {
          success: false,
          error: {
            code: 'INVALID_INPUT',
            message: 'Missing Content-Type header. Expected application/json.',
            statusCode: 415,
          },
        },
        {
          status: 415,
          headers: { 'Cache-Control': 'no-store' },
        }
      ),
    }
  }

  const mimeType = contentType.split(';')[0]?.trim().toLowerCase()
  if (mimeType !== 'application/json') {
    return {
      success: false,
      response: Response.json(
        {
          success: false,
          error: {
            code: 'INVALID_INPUT',
            message: `Unsupported Content-Type "${contentType}". Expected application/json.`,
            statusCode: 415,
          },
        },
        {
          status: 415,
          headers: { 'Cache-Control': 'no-store' },
        }
      ),
    }
  }

  // 2. Fast-path: Check declared Content-Length header if present
  const contentLengthHeader = request.headers.get('content-length')
  if (contentLengthHeader !== null) {
    const trimmed = contentLengthHeader.trim()
    // Content-Length must be 1 or more ASCII digits per RFC 9110 Section 8.6
    if (!/^\d+$/.test(trimmed)) {
      return {
        success: false,
        response: Response.json(
          {
            success: false,
            error: {
              code: 'INVALID_INPUT',
              message: 'Malformed Content-Length header in request.',
              statusCode: 400,
            },
          },
          {
            status: 400,
            headers: { 'Cache-Control': 'no-store' },
          }
        ),
      }
    }

    const parsedLength = Number(trimmed)
    if (!Number.isSafeInteger(parsedLength) || parsedLength > maxBytes) {
      return {
        success: false,
        response: Response.json(
          {
            success: false,
            error: {
              code: 'INVALID_INPUT',
              message: `Request payload exceeds maximum allowed size (${maxBytes} bytes).`,
              statusCode: 413,
            },
          },
          {
            status: 413,
            headers: { 'Cache-Control': 'no-store' },
          }
        ),
      }
    }
  }

  // 2. Stream-based bounded body consumption
  let totalBytes = 0
  const chunks: Uint8Array[] = []
  let isOversized = false

  if (request.body && typeof request.body.getReader === 'function') {
    const reader = request.body.getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) {
          totalBytes += value.byteLength
          if (totalBytes > maxBytes) {
            isOversized = true
            try {
              await reader.cancel('Request body exceeds maximum allowed size')
            } catch {
              // Reader cancel may fail or be unsupported in some runtimes; do not mask 413
            }
            break
          }
          chunks.push(value)
        }
      }
    } catch {
      if (!isOversized) {
        return {
          success: false,
          response: Response.json(
            {
              success: false,
              error: {
                code: 'INVALID_INPUT',
                message: 'Failed to read request body stream.',
                statusCode: 400,
              },
            },
            {
              status: 400,
              headers: { 'Cache-Control': 'no-store' },
            }
          ),
        }
      }
    } finally {
      try {
        reader.releaseLock()
      } catch {
        // Safe lock release
      }
    }
  } else {
    // Fallback when request.body stream is unavailable or null
    try {
      const text = await request.text()
      const encoded = new TextEncoder().encode(text)
      totalBytes = encoded.byteLength
      if (totalBytes > maxBytes) {
        isOversized = true
      } else if (totalBytes > 0) {
        chunks.push(encoded)
      }
    } catch {
      return {
        success: false,
        response: Response.json(
          {
            success: false,
            error: {
              code: 'INVALID_INPUT',
              message: 'Failed to read request body stream.',
              statusCode: 400,
            },
          },
          {
            status: 400,
            headers: { 'Cache-Control': 'no-store' },
          }
        ),
      }
    }
  }

  // 3. Reject oversized payloads that crossed limit during streaming
  if (isOversized) {
    return {
      success: false,
      response: Response.json(
        {
          success: false,
          error: {
            code: 'INVALID_INPUT',
            message: `Request payload exceeds maximum allowed size (${maxBytes} bytes).`,
            statusCode: 413,
          },
        },
        {
          status: 413,
          headers: { 'Cache-Control': 'no-store' },
        }
      ),
    }
  }

  // 4. Decode bytes and parse JSON
  let text = ''
  if (chunks.length > 0) {
    const combined = new Uint8Array(totalBytes)
    let offset = 0
    for (const chunk of chunks) {
      combined.set(chunk, offset)
      offset += chunk.byteLength
    }
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(combined)
    } catch {
      return {
        success: false,
        response: Response.json(
          {
            success: false,
            error: {
              code: 'INVALID_INPUT',
              message: 'Malformed JSON payload in request body.',
              statusCode: 400,
            },
          },
          {
            status: 400,
            headers: { 'Cache-Control': 'no-store' },
          }
        ),
      }
    }
  }

  try {
    const data = JSON.parse(text) as T
    return {
      success: true,
      data,
    }
  } catch {
    return {
      success: false,
      response: Response.json(
        {
          success: false,
          error: {
            code: 'INVALID_INPUT',
            message: 'Malformed JSON payload in request body.',
            statusCode: 400,
          },
        },
        {
          status: 400,
          headers: { 'Cache-Control': 'no-store' },
        }
      ),
    }
  }
}
