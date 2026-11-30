/**
 * Arca Architecture Generation Providers (Phase 6)
 *
 * Implements text generation against Cloudflare Workers AI with:
 * - Native Workers AI binding (env.AI) for production edge runtime
 * - Cloudflare REST API fallback for Node.js / CLI execution
 * - Deterministic MockGenerationProvider for offline unit tests
 */

import type {
  GenerationPrompt,
  GenerationProvider,
  GenerationProviderOptions,
  GenerationUsage,
  WorkersAIGenerationConfig,
} from './types.ts'
import { GenerationProviderError } from './types.ts'
export { GenerationProviderError } from './types.ts'

export const DEFAULT_GENERATION_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast'
export const DEFAULT_TIMEOUT_MS = 60000
export const DEFAULT_MAX_TOKENS = 4096
export const DEFAULT_TEMPERATURE = 0.1

/**
 * Calculates remaining seconds until the next 00:00 UTC boundary.
 * Always returns at least 1 second.
 */
export function getSecondsUntilNextUtcMidnight(now: Date = new Date()): number {
  const nextMidnight = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + 1,
      0,
      0,
      0,
      0
    )
  )
  const remaining = Math.ceil((nextMidnight.getTime() - now.getTime()) / 1000)
  return Math.max(1, remaining)
}

export const MAX_RETRY_AFTER_SECONDS = 604800 // 7 days (RFC 9110 reasonable bound)

/**
 * Parses numeric Retry-After duration in seconds from HTTP Headers or headers map.
 * Supports both RFC 9110 formats:
 * 1. Delta seconds (e.g., "25")
 * 2. HTTP-date (e.g., "Sun, 01 Nov 2026 18:30:00 GMT")
 *
 * Rules:
 * - Delta seconds must be positive (> 0).
 * - HTTP-date is parsed with Date.parse and calculated from referenceTime (default: Date.now()).
 * - Expired, past, zero, or negative durations return undefined.
 * - Upper bound clamped to 604800 seconds (7 days) to avoid unreasonable retry values.
 * - Malformed, non-numeric, or unparseable values return undefined (never invents retry durations).
 */
export function parseRetryAfter(
  headers?: Headers | Record<string, string | null | undefined>,
  referenceTime?: Date | number
): number | undefined {
  if (!headers) return undefined
  let raw: string | null | undefined
  if (typeof (headers as Headers).get === 'function') {
    raw = (headers as Headers).get('retry-after')
  } else {
    raw =
      (headers as Record<string, string | null | undefined>)['retry-after'] ??
      (headers as Record<string, string | null | undefined>)['Retry-After']
  }
  if (!raw || typeof raw !== 'string') return undefined

  const trimmed = raw.trim()
  if (!trimmed) return undefined

  // 1. Delta-seconds format (1*DIGIT, e.g. "25", "120")
  if (/^\d+$/.test(trimmed)) {
    const val = Number.parseInt(trimmed, 10)
    if (!Number.isFinite(val) || val <= 0) {
      return undefined
    }
    return Math.min(val, MAX_RETRY_AFTER_SECONDS)
  }

  // 2. HTTP-date format (e.g. "Sun, 01 Nov 2026 18:30:00 GMT")
  const parsedMs = Date.parse(trimmed)
  if (!Number.isNaN(parsedMs)) {
    const nowMs =
      referenceTime instanceof Date
        ? referenceTime.getTime()
        : typeof referenceTime === 'number'
          ? referenceTime
          : Date.now()

    const remainingSec = Math.ceil((parsedMs - nowMs) / 1000)
    if (remainingSec <= 0) {
      return undefined // Expired or past date
    }
    return Math.min(remainingSec, MAX_RETRY_AFTER_SECONDS)
  }

  return undefined
}

/**
 * Safely extracts numeric token usage metadata and model identifier from Workers AI response payloads.
 * Never logs or captures prompt text, retrieved context, or output tokens.
 */
export function extractResponseUsage(
  res: unknown,
  fallbackModel?: string
): GenerationUsage | undefined {
  if (!res || typeof res !== 'object') {
    return undefined
  }

  const candidate =
    ('usage' in res && res.usage && typeof res.usage === 'object'
      ? (res.usage as Record<string, unknown>)
      : null) ??
    ('result' in res &&
    res.result &&
    typeof res.result === 'object' &&
    'usage' in res.result &&
    res.result.usage &&
    typeof res.result.usage === 'object'
      ? (res.result.usage as Record<string, unknown>)
      : null)

  if (!candidate) {
    return undefined
  }

  const promptTokens =
    typeof candidate.prompt_tokens === 'number'
      ? candidate.prompt_tokens
      : typeof candidate.promptTokens === 'number'
        ? candidate.promptTokens
        : undefined

  const completionTokens =
    typeof candidate.completion_tokens === 'number'
      ? candidate.completion_tokens
      : typeof candidate.completionTokens === 'number'
        ? candidate.completionTokens
        : undefined

  const totalTokens =
    typeof candidate.total_tokens === 'number'
      ? candidate.total_tokens
      : typeof candidate.totalTokens === 'number'
        ? candidate.totalTokens
        : typeof promptTokens === 'number' && typeof completionTokens === 'number'
          ? promptTokens + completionTokens
          : undefined

  const model =
    typeof (res as { model?: unknown }).model === 'string'
      ? (res as { model: string }).model
      : fallbackModel

  if (
    promptTokens === undefined &&
    completionTokens === undefined &&
    totalTokens === undefined
  ) {
    return undefined
  }

  return {
    model,
    promptTokens,
    completionTokens,
    totalTokens,
  }
}

/**
 * Normalizes text output from Cloudflare Workers AI responses.
 * Supports legacy `{ response: string }`, nested `{ result: { response: string } }`,
 * and modern OpenAI-compatible `{ choices: [{ message: { content: string } }] }` structures.
 */
export function extractResponseText(res: unknown): string {
  if (typeof res === 'string') {
    return res
  }
  if (!res || typeof res !== 'object') {
    throw new GenerationProviderError(
      `Workers AI returned an unexpected response type: ${typeof res}.`,
      'INTERNAL_ERROR'
    )
  }

  // 1. Direct or nested 'response' property
  if ('response' in res) {
    const val = (res as { response: unknown }).response
    if (typeof val === 'string') {
      return val
    }
    if (typeof val === 'object' && val !== null && !Array.isArray(val)) {
      return JSON.stringify(val)
    }
  }
  if (
    'result' in res &&
    res.result &&
    typeof res.result === 'object' &&
    'response' in res.result
  ) {
    const val = (res.result as { response: unknown }).response
    if (typeof val === 'string') {
      return val
    }
    if (typeof val === 'object' && val !== null && !Array.isArray(val)) {
      return JSON.stringify(val)
    }
  }

  // 2. Chat completion 'choices' format (e.g. GLM-4.7-Flash, Qwen, DeepSeek)
  const choices =
    ('choices' in res && Array.isArray((res as { choices: unknown }).choices)
      ? (res as { choices: readonly unknown[] }).choices
      : null) ??
    ('result' in res &&
    res.result &&
    typeof res.result === 'object' &&
    'choices' in res.result &&
    Array.isArray((res.result as { choices: unknown }).choices)
      ? (res.result as { choices: readonly unknown[] }).choices
      : null)

  if (choices && choices.length > 0) {
    const firstChoice = choices[0] as {
      message?: { content?: unknown }
      text?: unknown
    }
    if (typeof firstChoice?.message?.content === 'string') {
      return firstChoice.message.content
    }
    if (
      typeof firstChoice?.message?.content === 'object' &&
      firstChoice.message.content !== null &&
      !Array.isArray(firstChoice.message.content)
    ) {
      return JSON.stringify(firstChoice.message.content)
    }
    if (typeof firstChoice?.text === 'string') {
      return firstChoice.text
    }
  }

  throw new GenerationProviderError(
    'Workers AI binding returned an unexpected response structure without response text.',
    'INTERNAL_ERROR'
  )
}

/**
 * Normalizes error messages and status codes from Cloudflare Workers AI.
 * Distinguishes:
 * - QUOTA_EXHAUSTED: account-level daily Workers AI neuron limit exhausted.
 *   Requires explicit evidence of daily / neuron quota exhaustion.
 *   Calculates dynamic retry duration until 00:00 UTC reset.
 * - UPSTREAM_RATE_LIMITED: temporary upstream Workers AI throttling (HTTP 429, error code 10016
 *   with "Rate limit exceeded", or transient concurrency throttling).
 *   Preserves valid upstream Retry-After if provided; never invents an arbitrary reset time.
 * - SERVICE_UNAVAILABLE: model deprecation (5028), execution timeouts, network errors, 5xx outages,
 *   or generic unrelated quota errors (e.g. D1, Vectorize, storage).
 */
export function normalizeWorkersAiError(
  err: unknown,
  httpStatus?: number,
  headers?: Headers | Record<string, string | null | undefined>
): GenerationProviderError {
  if (err instanceof Error && err.name === 'AbortError') {
    throw err
  }

  if (err instanceof GenerationProviderError) {
    return err
  }

  let structuredCode: number | undefined
  let structuredMessage: string | undefined

  if (err && typeof err === 'object') {
    if ('code' in err && typeof (err as { code: unknown }).code === 'number') {
      structuredCode = (err as { code: number }).code
    }
    if ('message' in err && typeof (err as { message: unknown }).message === 'string') {
      structuredMessage = (err as { message: string }).message
    }
    if (
      'errors' in err &&
      Array.isArray((err as { errors: unknown }).errors) &&
      (err as { errors: unknown[] }).errors.length > 0
    ) {
      const first = (err as { errors: unknown[] }).errors[0]
      if (first && typeof first === 'object') {
        if ('code' in first && typeof (first as { code: unknown }).code === 'number') {
          structuredCode = (first as { code: number }).code
        }
        if ('message' in first && typeof (first as { message: unknown }).message === 'string') {
          structuredMessage = (first as { message: string }).message
        }
      }
    }
  }

  const rawMsg = err instanceof Error ? err.message : typeof err === 'string' ? err : String(err)

  // Also extract structured error information embedded as JSON in rawMsg
  if (!structuredCode && rawMsg.includes('{') && rawMsg.includes('}')) {
    try {
      const jsonStart = rawMsg.indexOf('{')
      const jsonEnd = rawMsg.lastIndexOf('}')
      if (jsonStart !== -1 && jsonEnd > jsonStart) {
        const parsed = JSON.parse(rawMsg.slice(jsonStart, jsonEnd + 1))
        if (parsed && typeof parsed === 'object') {
          if ('code' in parsed && typeof parsed.code === 'number') {
            structuredCode = parsed.code
          }
          if ('message' in parsed && typeof parsed.message === 'string') {
            structuredMessage = parsed.message
          }
          if (
            Array.isArray(parsed.errors) &&
            parsed.errors.length > 0 &&
            typeof parsed.errors[0] === 'object'
          ) {
            if (typeof parsed.errors[0].code === 'number') {
              structuredCode = parsed.errors[0].code
            }
            if (typeof parsed.errors[0].message === 'string') {
              structuredMessage = parsed.errors[0].message
            }
          }
        }
      }
    } catch {
      // Ignore JSON parse failures on arbitrary text
    }
  }

  const combinedText = structuredMessage ? `${structuredMessage} ${rawMsg}` : rawMsg

  // 1. Daily Quota Exhaustion (must have explicit daily or neuron quota/allowance evidence)
  // Specific documented Cloudflare patterns:
  // - "Daily quota exceeded for model @cf/meta/llama-3.3-70b-instruct-fp8-fast"
  // - "Workers AI daily neuron quota exhausted: 10016"
  // - "Daily neuron limit reached"
  // NOTE: Code 10016 alone or "Rate limit exceeded" must NOT trigger QUOTA_EXHAUSTED.
  // Generic "quota exceeded" from unrelated services (e.g. D1, Vectorize, storage)
  // must NOT trigger QUOTA_EXHAUSTED.
  const hasDailyQuotaEvidence =
    /daily\s*(?:neuron\s*)?(?:quota|limit|allowance|allocation)|neuron\s*(?:quota|limit|allowance|budget|allocation|exhaust)/i.test(
      combinedText
    )

  if (hasDailyQuotaEvidence) {
    const retryAfter = getSecondsUntilNextUtcMidnight()
    return new GenerationProviderError(
      `Workers AI daily quota exhausted (resets at 00:00 UTC): ${rawMsg}`,
      'QUOTA_EXHAUSTED',
      retryAfter,
      Math.floor(Date.now() / 1000) + retryAfter
    )
  }

  // 2. Upstream Rate Limiting (temporary upstream throttling)
  // Matches:
  // - HTTP 429 status
  // - Cloudflare error code 10016 (rate limit code)
  // - "Rate limit exceeded", "Too many requests", "rate limited"
  const isRateLimited =
    httpStatus === 429 ||
    structuredCode === 10016 ||
    /\b10016\b/.test(combinedText) ||
    /rate\s*limit|too\s*many\s*requests/i.test(combinedText)

  if (isRateLimited) {
    const retryAfter = parseRetryAfter(headers)
    return new GenerationProviderError(
      `Workers AI upstream rate limit reached: ${rawMsg}`,
      'UPSTREAM_RATE_LIMITED',
      retryAfter
    )
  }

  // 3. Model Deprecation (e.g. 5028)
  if (/5028|deprecated/i.test(combinedText)) {
    return new GenerationProviderError(
      `Workers AI model deprecated or unavailable: ${rawMsg}`,
      'SERVICE_UNAVAILABLE'
    )
  }

  // 4. Request Timeout
  if (
    /timeout|timed\s*out/i.test(combinedText) ||
    (err instanceof DOMException && err.name === 'TimeoutError')
  ) {
    return new GenerationProviderError(
      `Workers AI request timed out: ${rawMsg}`,
      'SERVICE_UNAVAILABLE'
    )
  }

  // 5. Unrelated infrastructure failures / generic errors (e.g. generic quota exceeded, 5xx)
  return new GenerationProviderError(
    `Workers AI provider error: ${rawMsg}`,
    'SERVICE_UNAVAILABLE'
  )
}

/**
 * Cloudflare Workers AI Text Generation Provider.
 * Supports native edge bindings and REST API invocation with timeout and error handling.
 */
export class CloudflareWorkersAIGenerationProvider implements GenerationProvider {
  readonly modelId: string
  lastUsage?: GenerationUsage
  private readonly config: WorkersAIGenerationConfig
  private readonly timeoutMs: number

  constructor(config: WorkersAIGenerationConfig) {
    this.modelId = config.modelId ?? DEFAULT_GENERATION_MODEL
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS

    if ('binding' in config) {
      if (!config.binding) {
        throw new GenerationProviderError('Invalid Cloudflare Workers AI binding provided.')
      }
      this.config = config
    } else {
      if (!config.accountId?.trim() || !config.apiToken?.trim()) {
        throw new GenerationProviderError(
          'Missing Cloudflare Workers AI credentials (accountId and apiToken required for REST).'
        )
      }
      this.config = config
    }
  }

  async generate(
    prompt: GenerationPrompt,
    options?: GenerationProviderOptions
  ): Promise<string> {
    const model = options?.modelId ?? this.modelId
    const maxTokens = options?.maxTokens ?? DEFAULT_MAX_TOKENS
    const temperature = options?.temperature ?? DEFAULT_TEMPERATURE
    const timeoutMs = options?.timeoutMs ?? this.timeoutMs

    const messages = [
      { role: 'system', content: prompt.systemPrompt },
      { role: 'user', content: prompt.userPrompt },
    ]

    if (options?.signal?.aborted) {
      const abortErr = new Error('This operation was aborted')
      abortErr.name = 'AbortError'
      throw abortErr
    }

    // Path 1: Native Cloudflare Worker Binding
    if ('binding' in this.config) {
      let timerId: ReturnType<typeof setTimeout> | undefined
      let abortListener: (() => void) | undefined
      try {
        const timeoutPromise = new Promise<never>((_, reject) => {
          timerId = setTimeout(
            () =>
              reject(
                new GenerationProviderError(
                  `Workers AI generation timed out after ${timeoutMs}ms.`,
                  'SERVICE_UNAVAILABLE'
                )
              ),
            timeoutMs
          )
        })

        const abortPromise = new Promise<never>((_, reject) => {
          if (options?.signal?.aborted) {
            const err = new Error('This operation was aborted')
            err.name = 'AbortError'
            return reject(err)
          }
          if (options?.signal) {
            abortListener = () => {
              const err = new Error('This operation was aborted')
              err.name = 'AbortError'
              reject(err)
            }
            options.signal.addEventListener('abort', abortListener, { once: true })
          }
        })

        const runPromise = this.config.binding.run(model, {
          messages,
          max_tokens: maxTokens,
          temperature,
        })

        // Attach a no-op rejection handler to runPromise so that if cancellation
        // or timeout wins the race, a subsequent rejection from the background
        // native inference does not trigger an unhandled rejection. This does NOT
        // cancel the underlying GPU inference in workerd.
        runPromise.catch(() => {})

        const res = await Promise.race([runPromise, timeoutPromise, abortPromise])
        const outputText = extractResponseText(res)

        if (!outputText.trim()) {
          throw new GenerationProviderError(
            'Workers AI binding returned an empty text response.',
            'INTERNAL_ERROR'
          )
        }

        const usage = extractResponseUsage(res, model)
        this.lastUsage = usage
        if (options?.onUsage) {
          try {
            options.onUsage(usage ?? { model })
          } catch {
            // Safe telemetry callback failure must never disrupt inference
          }
        }

        return outputText
      } catch (err) {
        if (err instanceof GenerationProviderError) throw err
        throw normalizeWorkersAiError(err)
      } finally {
        if (timerId !== undefined) {
          clearTimeout(timerId)
        }
        if (options?.signal && abortListener) {
          options.signal.removeEventListener('abort', abortListener)
        }
      }
    }

    // Path 2: Cloudflare REST API
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.config.accountId}/ai/run/${model}`
    const fetchSignal = options?.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs)

    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messages,
          max_tokens: maxTokens,
          temperature,
        }),
        signal: fetchSignal,
      })
    } catch (err) {
      throw normalizeWorkersAiError(err)
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => '')
      throw normalizeWorkersAiError(
        `Workers AI generation failed (HTTP ${response.status}): ${errorText.slice(0, 200)}`,
        response.status,
        response.headers
      )
    }

    let data: unknown
    try {
      data = await response.json()
    } catch (err) {
      throw new GenerationProviderError(
        `Malformed JSON response from Workers AI: ${err instanceof Error ? err.message : String(err)}`,
        'INTERNAL_ERROR'
      )
    }

    const typedData = data as {
      readonly success?: boolean
      readonly errors?: readonly { readonly message: string; readonly code?: number }[]
      readonly result?: unknown
    }

    if (typedData.success === false) {
      throw normalizeWorkersAiError(typedData, response.status, response.headers)
    }

    const outputText = extractResponseText(data)
    if (!outputText || !outputText.trim()) {
      throw new GenerationProviderError(
        'Workers AI returned an empty response.',
        'INTERNAL_ERROR'
      )
    }

    const usage = extractResponseUsage(data, model)
    this.lastUsage = usage
    if (options?.onUsage) {
      try {
        options.onUsage(usage ?? { model })
      } catch {
        // Safe telemetry callback failure must never disrupt inference
      }
    }

    return outputText
  }
}

/**
 * Deterministic Mock Generation Provider for automated testing and offline development.
 */
export class MockGenerationProvider implements GenerationProvider {
  readonly modelId: string
  readonly capturedPrompts: GenerationPrompt[] = []
  readonly capturedOptions: (GenerationProviderOptions | undefined)[] = []
  lastUsage?: GenerationUsage
  private mockUsage?: GenerationUsage
  private mockUsageSequence: Array<GenerationUsage | undefined> = []
  private mockResponse?: string
  private simulatedError?: Error
  private delayMs = 0

  private mockSequence: (string | Error)[] = []

  constructor(options?: { readonly modelId?: string; readonly mockResponse?: string }) {
    this.modelId = options?.modelId ?? 'mock-generation-model'
    this.mockResponse = options?.mockResponse
  }

  setMockResponse(response: string): void {
    this.mockResponse = response
  }

  setMockResponses(responses: readonly string[]): void {
    this.mockSequence = [...responses]
  }

  setMockSequence(sequence: readonly (string | Error)[]): void {
    this.mockSequence = [...sequence]
  }

  setSimulatedError(error: Error): void {
    this.simulatedError = error
  }

  setSimulatedErrors(errors: readonly Error[]): void {
    this.mockSequence = [...errors]
  }

  setDelayMs(ms: number): void {
    this.delayMs = ms
  }

  setMockUsage(usage?: GenerationUsage): void {
    this.mockUsage = usage
  }

  setMockUsageSequence(sequence: readonly (GenerationUsage | undefined)[]): void {
    this.mockUsageSequence = [...sequence]
  }

  async generate(
    prompt: GenerationPrompt,
    options?: GenerationProviderOptions
  ): Promise<string> {
    if (options?.signal?.aborted) {
      const abortErr = new Error('This operation was aborted')
      abortErr.name = 'AbortError'
      throw abortErr
    }

    this.capturedPrompts.push(prompt)
    this.capturedOptions.push(options)

    if (this.delayMs > 0) {
      await new Promise((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout>
        const listener = () => {
          clearTimeout(timer)
          const err = new Error('This operation was aborted')
          err.name = 'AbortError'
          reject(err)
        }
        if (options?.signal) {
          options.signal.addEventListener('abort', listener, { once: true })
        }
        timer = setTimeout(() => {
          if (options?.signal) {
            options.signal.removeEventListener('abort', listener)
          }
          resolve(undefined)
        }, this.delayMs)
      })
    }

    const currentUsage =
      this.mockUsageSequence.length > 0
        ? this.mockUsageSequence.shift()
        : this.mockUsage

    this.lastUsage = currentUsage
    if (options?.onUsage) {
      try {
        options.onUsage(currentUsage ?? { model: this.modelId })
      } catch {
        // Safe telemetry callback failure must never disrupt inference
      }
    }

    if (this.mockSequence.length > 0) {
      const next = this.mockSequence.shift()!
      if (next instanceof Error) {
        throw next
      }
      return next
    }

    if (this.simulatedError) {
      throw this.simulatedError
    }

    if (this.mockResponse !== undefined) {
      return this.mockResponse
    }

    // Default valid mock architecture JSON
    return JSON.stringify({
      id: 'arch-mock-1',
      title: 'Mock Distributed Architecture',
      summary: 'A resilient, scalable microservices architecture with Kafka streaming and PostgreSQL.',
      assumptions: ['Workload read/write ratio is 80:20', 'Multi-region active-active not required in v1'],
      components: [
        {
          id: 'cmp-gateway',
          name: 'API Gateway',
          type: 'gateway',
          description: 'Single entry point routing requests to downstream microservices.',
          rationale: 'Decouples clients from internal topology and enforces rate limiting.',
          alternatives: [{ name: 'Direct client access', rationale: 'Exposes internal services directly' }],
          tradeOffs: ['Additional hop latency', 'Single point of failure if unclustered'],
          citationIds: [],
        },
        {
          id: 'cmp-service',
          name: 'Core Application Service',
          type: 'service',
          description: 'Executes core business logic and state transitions.',
          rationale: 'Stateless horizontally scalable compute nodes.',
          alternatives: [{ name: 'Monolith', rationale: 'Harder to independently scale components' }],
          tradeOffs: ['Operational complexity of service discovery'],
          citationIds: [],
        },
        {
          id: 'cmp-db',
          name: 'PostgreSQL Database',
          type: 'database',
          description: 'Relational ACID persistence for transactional data.',
          rationale: 'Strong consistency guarantees for critical entities.',
          alternatives: [{ name: 'NoSQL document store', rationale: 'Lacks strict multi-entity transactions' }],
          tradeOffs: ['Horizontal write scaling limits'],
          citationIds: [],
        },
      ],
      connections: [
        {
          id: 'conn-1',
          sourceComponentId: 'cmp-gateway',
          targetComponentId: 'cmp-service',
          protocol: 'https',
          description: 'Routes incoming client REST traffic',
          isBidirectional: true,
          isAsync: false,
        },
        {
          id: 'conn-2',
          sourceComponentId: 'cmp-service',
          targetComponentId: 'cmp-db',
          protocol: 'sql',
          description: 'Executes transactional queries via connection pool',
          isBidirectional: true,
          isAsync: false,
        },
      ],
      dataFlows: [
        {
          id: 'flow-1',
          name: 'User Transaction Flow',
          description: 'Client writes transaction through gateway to service and database.',
          type: 'write',
          componentIds: ['cmp-gateway', 'cmp-service', 'cmp-db'],
          steps: [
            {
              stepNumber: 1,
              componentId: 'cmp-gateway',
              targetComponentId: 'cmp-service',
              action: 'Forward authenticated payload',
            },
            {
              stepNumber: 2,
              componentId: 'cmp-service',
              targetComponentId: 'cmp-db',
              action: 'Commit SQL transaction',
            },
          ],
        },
      ],
      risks: [
        {
          id: 'risk-1',
          title: 'Database Connection Exhaustion',
          category: 'bottleneck',
          severity: 'high',
          description: 'High burst traffic can overwhelm database connection limits.',
          mitigation: 'Implement PgBouncer connection pooling and read replicas.',
          affectedComponentIds: ['cmp-db'],
        },
      ],
    })
  }
}
