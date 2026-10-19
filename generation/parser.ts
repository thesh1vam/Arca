/**
 * Arca Architecture Generation JSON Parser (Phase 6)
 *
 * Defensively extracts and parses JSON architecture models from raw model outputs,
 * stripping markdown code fences, leading/trailing conversational text, and control artifacts.
 */

import { GenerationParsingError } from './types.ts'

export const MAX_OUTPUT_CHARS = 100_000

/**
 * Extracts and parses a JSON object from raw LLM output.
 *
 * @throws {GenerationParsingError} if the input is empty, non-string, oversized, or cannot be parsed as a valid JSON object.
 */
export function parseGenerationJson(rawOutput: string): Record<string, unknown> {
  if (typeof rawOutput !== 'string') {
    throw new GenerationParsingError(
      'Generation model returned an unexpected non-string response.',
      String(rawOutput)
    )
  }

  const trimmed = rawOutput.trim()
  if (!trimmed) {
    throw new GenerationParsingError('Generation model returned an empty response.', rawOutput)
  }

  if (trimmed.length > MAX_OUTPUT_CHARS) {
    throw new GenerationParsingError(
      `Generation model response exceeds maximum allowed size (${MAX_OUTPUT_CHARS} characters).`,
      rawOutput.slice(0, 200)
    )
  }

  let textToParse = trimmed

  // 1. Check for markdown code fences (```json ... ``` or ``` ... ```)
  const fenceMatch = textToParse.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)
  if (fenceMatch?.[1]) {
    textToParse = fenceMatch[1].trim()
  }

  // Reject top-level arrays (starts with '[' or starts with '[' before any '{')
  const firstOpenBrace = textToParse.indexOf('{')
  const firstOpenBracket = textToParse.indexOf('[')
  if (firstOpenBracket !== -1 && (firstOpenBrace === -1 || firstOpenBracket < firstOpenBrace)) {
    throw new GenerationParsingError(
      'Parsed model output must be a JSON object, but received an array.',
      rawOutput
    )
  }

  if (!fenceMatch?.[1]) {
    // 2. Search for outermost JSON object braces { ... }
    const firstBrace = textToParse.indexOf('{')
    const lastBrace = textToParse.lastIndexOf('}')

    if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
      textToParse = textToParse.slice(firstBrace, lastBrace + 1).trim()
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(textToParse)
  } catch (err) {
    throw new GenerationParsingError(
      `Failed to parse model output as JSON: ${err instanceof Error ? err.message : String(err)}`,
      rawOutput
    )
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new GenerationParsingError(
      'Parsed model output must be a JSON object, but received array or primitive.',
      rawOutput
    )
  }

  return parsed as Record<string, unknown>
}

