/**
 * Prompt Boundary Sanitization Utility (Security Phase 4)
 *
 * Neutralizes XML-style prompt delimiter tags inside untrusted user inputs,
 * architecture metadata, conversation history, and retrieved literature chunks
 * so untrusted text cannot escape into system instruction space.
 */

export const PROMPT_BOUNDARY_TAG_NAMES = [
  'user_requirements',
  'retrieved_evidence',
  'retrieved_literature',
  'inquiry_directive',
  'architecture_specification',
  'user_question',
  'conversation_history',
  'component_context',
] as const

const PROMPT_BOUNDARY_TAG_PATTERN = new RegExp(
  `<\\s*(\\/?)\\s*(${PROMPT_BOUNDARY_TAG_NAMES.join('|')})\\b([^>]*)>`,
  'gi'
)

/**
 * Escapes opening and closing XML-style prompt boundary tags (case-insensitive,
 * including arbitrary whitespace or attribute variants such as `</ user_requirements >`)
 * by encoding angle brackets as `&lt;` / `&gt;`.
 *
 * Runs iteratively until no boundary tag pattern remains, preventing nested tag
 * reconstruction attacks.
 */
export function escapePromptBoundaryTags(input: string): string {
  if (!input) return input

  let current = input
  while (true) {
    const next = current.replace(PROMPT_BOUNDARY_TAG_PATTERN, (match: string) =>
      match.replace(/</g, '&lt;').replace(/>/g, '&gt;')
    )
    if (next === current) {
      return next
    }
    current = next
  }
}
