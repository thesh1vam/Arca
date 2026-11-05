/**
 * Arca Architecture Generation Types & Contracts (Phase 6)
 *
 * Defines contracts, provider interfaces, prompt structures, and typed errors
 * for synthesizing grounded distributed system architectures from requirements
 * and semantic retrieval evidence.
 */

import type { ApiErrorDetail, ApiErrorCode } from '../contracts/error.ts'

export interface GenerationPrompt {
  readonly systemPrompt: string
  readonly userPrompt: string
}

import type { EmbeddingTelemetry } from '../observability/telemetry.ts'
export type { EmbeddingTelemetry }

export interface GenerationUsage {
  readonly model?: string
  readonly promptTokens?: number
  readonly completionTokens?: number
  readonly totalTokens?: number
}

export interface GenerationProviderOptions {
  readonly modelId?: string
  readonly temperature?: number
  readonly maxTokens?: number
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
  readonly onUsage?: (usage: GenerationUsage) => void
}

/**
 * Interface for Workers AI or mock text generation providers.
 */
export interface GenerationProvider {
  readonly modelId: string
  readonly lastUsage?: GenerationUsage
  generate(prompt: GenerationPrompt, options?: GenerationProviderOptions): Promise<string>
}

/**
 * Cloudflare Workers AI Text Generation Binding interface.
 */
export interface AiTextBinding {
  run(
    model: string,
    inputs: {
      readonly messages: readonly { readonly role: string; readonly content: string }[]
      readonly max_tokens?: number
      readonly temperature?: number
    }
  ): Promise<
    | { readonly response?: string }
    | { readonly result?: { readonly response?: string } }
    | string
    | unknown
  >
}

export type WorkersAIGenerationConfig =
  | {
      readonly binding: AiTextBinding
      readonly modelId?: string
      readonly timeoutMs?: number
    }
  | {
      readonly accountId: string
      readonly apiToken: string
      readonly modelId?: string
      readonly timeoutMs?: number
    }

/**
 * Base error for architecture generation failures.
 */
export class GenerationError extends Error {
  readonly code: ApiErrorCode

  constructor(message: string, code: ApiErrorCode = 'INTERNAL_ERROR') {
    super(message)
    this.name = 'GenerationError'
    this.code = code
  }
}

/**
 * Thrown when an upstream inference provider (Workers AI / REST) encounters
 * an HTTP error, network issue, rate limiting, or execution timeout.
 */
export class GenerationProviderError extends GenerationError {
  readonly retryAfterSeconds?: number
  readonly resetEpochSeconds?: number

  constructor(
    message: string,
    code: ApiErrorCode = 'SERVICE_UNAVAILABLE',
    retryAfterOrOptions?:
      | number
      | { readonly retryAfterSeconds?: number; readonly resetEpochSeconds?: number },
    resetEpochSeconds?: number
  ) {
    super(message, code)
    this.name = 'GenerationProviderError'
    if (typeof retryAfterOrOptions === 'number') {
      this.retryAfterSeconds = retryAfterOrOptions
      this.resetEpochSeconds = resetEpochSeconds
    } else {
      this.retryAfterSeconds = retryAfterOrOptions?.retryAfterSeconds
      this.resetEpochSeconds = retryAfterOrOptions?.resetEpochSeconds
    }
  }
}

/**
 * Thrown when the model's text response cannot be parsed as valid JSON.
 */
export class GenerationParsingError extends GenerationError {
  readonly rawText?: string

  constructor(message: string, rawText?: string) {
    super(message, 'INVALID_INPUT')
    this.name = 'GenerationParsingError'
    this.rawText = rawText
  }
}

/**
 * Thrown when an architecture or generation payload violates validation contracts.
 * Discriminates between client-side input validation errors and server-side model output schema failures.
 */
export class ArchitectureValidationError extends GenerationError {
  readonly details?: readonly ApiErrorDetail[]
  readonly stage: 'input' | 'output'

  constructor(
    message: string,
    details?: readonly ApiErrorDetail[],
    stage: 'input' | 'output' = 'input'
  ) {
    super(message, stage === 'input' ? 'INVALID_INPUT' : 'INTERNAL_ERROR')
    this.name = 'ArchitectureValidationError'
    this.details = details
    this.stage = stage
  }
}

/**
 * Thrown when the mandatory architecture context (system prompt, question,
 * instructions, selected component, and minimal structural topology) cannot fit
 * within the prompt character budget (24,000 characters).
 */
export class PromptContextOverflowError extends ArchitectureValidationError {
  constructor(message: string) {
    super(message, undefined, 'input')
    this.name = 'PromptContextOverflowError'
  }
}

/**
 * Thrown when the generated architecture violates semantic integrity invariants
 * (e.g. duplicate component IDs, dangling connection references, self-connections).
 */
export class ArchitectureIntegrityError extends GenerationError {
  constructor(message: string) {
    super(message, 'INVALID_INPUT')
    this.name = 'ArchitectureIntegrityError'
  }
}

/**
 * Thrown when the generated architecture cites a chunk or citation ID that does
 * not exist in the authentic retrieved knowledge base evidence.
 */
export class ArchitectureGroundingError extends GenerationError {
  constructor(message: string) {
    super(message, 'INVALID_INPUT')
    this.name = 'ArchitectureGroundingError'
  }
}

/**
 * Thrown when an explanation is requested for a component ID that does not exist in the architecture.
 */
export class ComponentNotFoundError extends GenerationError {
  constructor(componentId: string) {
    super(`Component "${componentId}" was not found in the provided architecture.`, 'RESOURCE_NOT_FOUND')
    this.name = 'ComponentNotFoundError'
  }
}

