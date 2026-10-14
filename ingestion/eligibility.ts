/**
 * Arca Ingestion Source Eligibility & Safety Gate (Phase 4)
 *
 * Enforces Arca's Source Quality Policy (knowledge/quality-policy.md):
 * - Evaluates licensing tiers: rejects bulk web scraping of proprietary books
 * - Rejects insecure or non-canonical URLs (private IPs, localhost, non-HTTPS)
 * - Guards against arbitrary web crawling
 * - Validates content-types
 */

import { ARCA_KNOWLEDGE_MAP } from '../knowledge/catalogue.ts'
import type { KnowledgeSource } from '../knowledge/types.ts'
import type { SourceEligibilityResult } from './types.ts'

/**
 * Evaluates whether a candidate knowledge source is eligible for ingestion.
 *
 * @param sourceId Catalogue source identifier (e.g. 'src-amazon-dynamo-2007')
 * @param options Contextual execution options (e.g. isLocalSeedProvided)
 */
export function checkSourceEligibility(
  sourceId: string,
  options?: {
    readonly isLocalSeedProvided?: boolean
    readonly allowProposed?: boolean
    readonly sourceOverride?: KnowledgeSource
  }
): SourceEligibilityResult {
  const source: KnowledgeSource | undefined = options?.sourceOverride ?? ARCA_KNOWLEDGE_MAP[sourceId]

  if (!source) {
    return {
      sourceId,
      status: 'rejected',
      reason: `Source ID "${sourceId}" is not present in the canonical ARCA_KNOWLEDGE_CATALOGUE.`,
      licensingTier: 'reference-only',
      catalogueStatus: 'rejected',
    }
  }

  // 1. Status Check: Catalogue sources start at 'proposed'
  if (source.status === 'rejected') {
    return {
      sourceId,
      status: 'rejected',
      reason: `Source "${source.title}" is explicitly marked rejected in the catalogue.`,
      licensingTier: source.licensingTier,
      catalogueStatus: source.status,
    }
  }

  // 2. Licensing Tier Compliance (knowledge/quality-policy.md)
  switch (source.licensingTier) {
    case 'reference-only':
      return {
        sourceId,
        status: 'rejected',
        reason:
          'Licensing tier is reference-only. Bulk text chunks cannot be retained; metadata reference only.',
        licensingTier: source.licensingTier,
        catalogueStatus: source.status,
      }

    case 'fair-use-excerpt-only':
      // Proprietary copyrighted books (e.g., DDIA) must NEVER be fetched via automated web crawlers.
      // They are only eligible when an explicitly verified, transformative short local excerpt seed is provided.
      if (!options?.isLocalSeedProvided) {
        return {
          sourceId,
          status: 'skipped',
          reason:
            'Fair-use excerpt tier: Proprietary copyrighted material cannot be scraped from the web. Requires verified local seed excerpt.',
          licensingTier: source.licensingTier,
          catalogueStatus: source.status,
        }
      }
      break

    case 'open-access':
    case 'public-documentation':
    case 'permissive-license':
      // Eligible technical source tiers
      break

    default: {
      const exhaustiveCheck: never = source.licensingTier
      return {
        sourceId,
        status: 'rejected',
        reason: `Unknown licensing tier: ${String(exhaustiveCheck)}`,
        licensingTier: source.licensingTier,
        catalogueStatus: source.status,
      }
    }
  }

  // 3. Canonical URL Safety & Access Control
  const urlCheck = validateCanonicalUrl(source.canonicalUrl)
  if (!urlCheck.valid) {
    return {
      sourceId,
      status: 'rejected',
      reason: `Invalid or unsafe canonical URL (${source.canonicalUrl}): ${urlCheck.reason}`,
      licensingTier: source.licensingTier,
      catalogueStatus: source.status,
    }
  }

  return {
    sourceId,
    status: 'eligible',
    reason: 'Source satisfies authority, licensing, and URL safety criteria.',
    licensingTier: source.licensingTier,
    catalogueStatus: source.status,
  }
}

/**
 * Validates canonical URL structure to prevent SSRF and unsafe network access.
 */
export function validateCanonicalUrl(urlString: string): {
  readonly valid: boolean
  readonly reason?: string
} {
  try {
    const parsed = new URL(urlString)

    if (parsed.protocol !== 'https:') {
      return { valid: false, reason: 'Protocol must be HTTPS.' }
    }

    const host = parsed.hostname.toLowerCase()

    if (isPrivateOrLocalHost(host)) {
      return { valid: false, reason: 'Private or internal network hostnames are forbidden.' }
    }

    if (!host.includes('.')) {
      return { valid: false, reason: 'Hostname must be a fully qualified domain name.' }
    }

    return { valid: true }
  } catch {
    return { valid: false, reason: 'Malformed URL format.' }
  }
}

/**
 * Decodes IPv4-mapped IPv6 suffixes from dotted-decimal or hex notation into standard IPv4.
 * Node's WHATWG URL parser formats [::ffff:127.0.0.1] as [::ffff:7f00:1].
 */
function decodeIpv4MappedSuffix(rest: string): string {
  if (rest.includes('.')) {
    return rest
  }
  const parts = rest.split(':')
  if (parts.length === 2 && parts[0] && parts[1]) {
    const high = Number.parseInt(parts[0], 16)
    const low = Number.parseInt(parts[1], 16)
    if (!Number.isNaN(high) && !Number.isNaN(low)) {
      const o1 = (high >> 8) & 0xff
      const o2 = high & 0xff
      const o3 = (low >> 8) & 0xff
      const o4 = low & 0xff
      return `${o1}.${o2}.${o3}.${o4}`
    }
  }
  return rest
}

/**
 * Checks if a hostname or IP belongs to loopback, link-local, carrier-grade NAT,
 * private RFC-1918 / IPv6 ranges, or cloud metadata endpoints.
 */
function isPrivateOrLocalHost(host: string): boolean {
  const cleanHost = host.replace(/^\[|\]$/g, '').toLowerCase()

  if (
    cleanHost === 'localhost' ||
    cleanHost === '0.0.0.0' ||
    cleanHost === '::1' ||
    cleanHost === '::' ||
    cleanHost.startsWith('127.') ||
    cleanHost.startsWith('10.') ||
    cleanHost.startsWith('192.168.') ||
    cleanHost.startsWith('169.254.') ||
    cleanHost.endsWith('.local') ||
    cleanHost.endsWith('.internal') ||
    cleanHost === 'metadata' ||
    cleanHost === 'instance-data' ||
    cleanHost === 'metadata.google.internal' ||
    cleanHost === 'metadata.goog' ||
    cleanHost.endsWith('.metadata.goog')
  ) {
    return true
  }

  // RFC-1918: 172.16.0.0/12 (172.16.x.x - 172.31.x.x)
  const rfc172Match = cleanHost.match(/^172\.(\d+)\./)
  if (rfc172Match && rfc172Match[1]) {
    const octet = Number.parseInt(rfc172Match[1], 10)
    if (octet >= 16 && octet <= 31) {
      return true
    }
  }

  // RFC-6598: Carrier-Grade NAT 100.64.0.0/10 (100.64.x.x - 100.127.x.x)
  const rfc6598Match = cleanHost.match(/^100\.(\d+)\./)
  if (rfc6598Match && rfc6598Match[1]) {
    const octet = Number.parseInt(rfc6598Match[1], 10)
    if (octet >= 64 && octet <= 127) {
      return true
    }
  }

  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1 hex format)
  if (cleanHost.startsWith('::ffff:')) {
    const decoded = decodeIpv4MappedSuffix(cleanHost.slice(7))
    return isPrivateOrLocalHost(decoded)
  }

  // IPv6 Link-Local (fe80::/10) and Unique-Local (fc00::/7)
  if (
    cleanHost.startsWith('fe80:') ||
    cleanHost.startsWith('fc') ||
    cleanHost.startsWith('fd')
  ) {
    return true
  }

  return false
}

export interface SafeFetchOptions {
  readonly timeoutMs?: number
  readonly maxSizeBytes?: number
  readonly maxRedirects?: number
}

export interface SafeFetchResult {
  readonly ok: boolean
  readonly content?: string
  readonly format?: 'markdown' | 'html' | 'text'
  readonly error?: string
  readonly statusCode?: number
  readonly finalUrl?: string
}

/**
 * Executes a network fetch with strict SSRF defense, manual redirect re-validation,
 * size boundaries, and timeouts.
 *
 * NOTE ON DNS REBINDING LIMITATION:
 * This function performs pre-flight DNS validation of all resolved A/AAAA addresses at T1
 * and rejects unsafe redirects. However, because standard Node.js fetch() performs an independent
 * socket-level resolution at connection time (T2), a hostile DNS server with TTL=0 could theoretically
 * serve a public IP during pre-flight and rebind to a private IP during connection. Complete prevention
 * requires socket-level connection pinning (e.g. custom undici Dispatcher). For Arca's offline ingestion CLI
 * operating on curated catalogue sources, this pre-flight check provides proportionate defense
 * without claiming complete DNS rebinding immunity.
 */
export async function safeFetchUrl(
  urlString: string,
  options?: SafeFetchOptions
): Promise<SafeFetchResult> {
  const timeoutMs = options?.timeoutMs ?? 10000
  const maxSizeBytes = options?.maxSizeBytes ?? 2 * 1024 * 1024 // 2 MB
  const maxRedirects = options?.maxRedirects ?? 3

  let currentUrl = urlString
  let redirectCount = 0

  while (redirectCount <= maxRedirects) {
    const urlValidation = validateCanonicalUrl(currentUrl)
    if (!urlValidation.valid) {
      return {
        ok: false,
        error: `Unsafe or invalid URL (${currentUrl}): ${urlValidation.reason}`,
      }
    }

    // Pre-flight DNS resolution check across all A and AAAA records to block private IPs
    try {
      const parsedHost = new URL(currentUrl).hostname.replace(/^\[|\]$/g, '')
      const dns = await import('node:dns/promises')
      const lookups = await dns.lookup(parsedHost, { all: true })
      for (const record of lookups) {
        if (isPrivateOrLocalHost(record.address)) {
          return {
            ok: false,
            error: `DNS resolution for ${parsedHost} resolved to forbidden private IP address: ${record.address}`,
          }
        }
      }
    } catch {
      // If DNS resolution fails, let fetch handle the network error or proceed if non-Node environment
    }

    try {
      const response = await fetch(currentUrl, {
        method: 'GET',
        headers: {
          'User-Agent': 'Arca-Knowledge-Auditor/1.0',
          Accept: 'text/markdown, text/html, text/plain',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      })

      // Handle redirects manually to re-verify destination against SSRF
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const locationHeader = response.headers.get('location')
        if (!locationHeader) {
          return {
            ok: false,
            statusCode: response.status,
            error: `Redirect status HTTP ${response.status} missing Location header.`,
          }
        }

        const nextUrl = new URL(locationHeader, currentUrl).toString()
        redirectCount++
        if (redirectCount > maxRedirects) {
          return {
            ok: false,
            error: `Too many redirects (exceeded limit of ${maxRedirects}).`,
          }
        }

        currentUrl = nextUrl
        continue
      }

      if (!response.ok) {
        return {
          ok: false,
          statusCode: response.status,
          error: `HTTP error response: ${response.status} ${response.statusText}`,
        }
      }

      const contentTypeCheck = validateContentType(response.headers.get('content-type'))
      if (!contentTypeCheck.valid) {
        return {
          ok: false,
          statusCode: response.status,
          error: contentTypeCheck.reason,
        }
      }

      // Check Content-Length if present
      const contentLengthHeader = response.headers.get('content-length')
      if (contentLengthHeader) {
        const length = Number.parseInt(contentLengthHeader, 10)
        if (!Number.isNaN(length) && length > maxSizeBytes) {
          return {
            ok: false,
            statusCode: response.status,
            error: `Payload size (${length} bytes) exceeds maximum limit of ${maxSizeBytes} bytes.`,
          }
        }
      }

      const text = await response.text()
      if (text.length > maxSizeBytes) {
        return {
          ok: false,
          statusCode: response.status,
          error: `Downloaded text size (${text.length} characters) exceeds maximum limit of ${maxSizeBytes} bytes.`,
        }
      }

      return {
        ok: true,
        content: text,
        format: contentTypeCheck.format === 'unknown' ? undefined : contentTypeCheck.format,
        statusCode: response.status,
        finalUrl: currentUrl,
      }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  return { ok: false, error: 'Redirect loop or exceeded redirects.' }
}

/**
 * Validates Content-Type header from a fetched response.
 */
export function validateContentType(contentType: string | null): {
  readonly valid: boolean
  readonly format: 'markdown' | 'html' | 'text' | 'unknown'
  readonly reason?: string
} {
  if (!contentType) {
    return {
      valid: false,
      format: 'unknown',
      reason: 'Missing Content-Type header in response.',
    }
  }

  const clean = contentType.toLowerCase().split(';')[0]?.trim() ?? ''

  if (clean === 'text/markdown' || clean === 'text/x-markdown') {
    return { valid: true, format: 'markdown' }
  }
  if (clean === 'text/html' || clean === 'application/xhtml+xml') {
    return { valid: true, format: 'html' }
  }
  if (clean === 'text/plain') {
    return { valid: true, format: 'text' }
  }
  if (clean === 'application/pdf') {
    return {
      valid: false,
      format: 'unknown',
      reason: 'Raw binary PDF format not supported by text parser. Requires text extraction seed.',
    }
  }

  return {
    valid: false,
    format: 'unknown',
    reason: `Unsupported media type: ${clean}. Only markdown, html, and plain text are accepted.`,
  }
}
