/**
 * Arca URL Sanitization & Security Utilities (Phase 11.4 Pass 2A)
 *
 * Enforces strict URL scheme validation for user-controlled and model-grounded links:
 * - Permits strictly HTTP and HTTPS schemes.
 * - Rejects javascript:, data:, vbscript:, file:, and other unsafe execution protocols.
 * - Rejects relative, protocol-relative (//), and malformed URL strings.
 */

/**
 * Validates and sanitizes citation URLs for safe external anchor navigation.
 *
 * @param rawUrl Untrusted URL candidate from citation metadata or user payload.
 * @returns Validated absolute HTTP/HTTPS URL string, or undefined if unsafe/invalid.
 */
export function sanitizeCitationUrl(rawUrl?: unknown): string | undefined {
  if (typeof rawUrl !== 'string') {
    return undefined
  }

  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return undefined
  }

  // Fast-path disallow common dangerous schemes before URL parsing
  const lower = trimmed.toLowerCase()
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('file:') ||
    lower.startsWith('//')
  ) {
    return undefined
  }

  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      // Must be a valid non-empty hostname
      if (parsed.hostname && parsed.hostname.length > 0) {
        return parsed.href
      }
    }
    return undefined
  } catch {
    // Relative URLs, invalid syntax, or unsupported format
    return undefined
  }
}
