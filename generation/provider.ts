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
  WorkersAIGenerationConfig,
} from './types.ts'
import { GenerationProviderError } from './types.ts'

export const DEFAULT_GENERATION_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast'
export const DEFAULT_TIMEOUT_MS = 60000
export const DEFAULT_MAX_TOKENS = 4096
export const DEFAULT_TEMPERATURE = 0.1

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
  if ('response' in res && typeof (res as { response: unknown }).response === 'string') {
    return (res as { response: string }).response
  }
  if (
    'result' in res &&
    res.result &&
    typeof res.result === 'object' &&
    'response' in res.result &&
    typeof (res.result as { response: unknown }).response === 'string'
  ) {
    return (res.result as { response: string }).response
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
 * Distinguishes rate limits and quota exhaustion (429/10016) from model deprecation (5028),
 * execution timeouts, network errors, and unexpected internal responses.
 */
export function normalizeWorkersAiError(
  err: unknown,
  httpStatus?: number
): GenerationProviderError {
  if (err instanceof Error && err.name === 'AbortError') {
    throw err
  }

  if (err instanceof GenerationProviderError) {
    return err
  }

  const rawMsg = err instanceof Error ? err.message : String(err)
  const isRateLimit =
    httpStatus === 429 ||
    /rate\s*limit|quota\s*exceeded|10016/i.test(rawMsg)

  if (isRateLimit) {
    return new GenerationProviderError(
      `Workers AI rate limit or quota exceeded: ${rawMsg}`,
      'RATE_LIMITED'
    )
  }

  if (/5028|deprecated/i.test(rawMsg)) {
    return new GenerationProviderError(
      `Workers AI model deprecated or unavailable: ${rawMsg}`,
      'SERVICE_UNAVAILABLE'
    )
  }

  if (
    /timeout|timed\s*out/i.test(rawMsg) ||
    (err instanceof DOMException && err.name === 'TimeoutError')
  ) {
    return new GenerationProviderError(
      `Workers AI request timed out: ${rawMsg}`,
      'SERVICE_UNAVAILABLE'
    )
  }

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
        response.status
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
      const errMsg =
        typedData.errors?.map((e) => e.message).join('; ') || 'Unknown Workers AI error'
      const isRateLimit =
        /rate\s*limit|quota|10016/i.test(errMsg) ||
        (Array.isArray(typedData.errors) &&
          typedData.errors.some((e) => e.code === 10016))
      throw new GenerationProviderError(
        `Workers AI error: ${errMsg}`,
        isRateLimit ? 'RATE_LIMITED' : 'SERVICE_UNAVAILABLE'
      )
    }

    const outputText = extractResponseText(data)
    if (!outputText || !outputText.trim()) {
      throw new GenerationProviderError(
        'Workers AI returned an empty response.',
        'INTERNAL_ERROR'
      )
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
