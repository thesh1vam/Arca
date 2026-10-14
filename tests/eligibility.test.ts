/**
 * Source Eligibility & Safety Gate Tests (Phase 4)
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  checkSourceEligibility,
  validateCanonicalUrl,
  validateContentType,
} from '../ingestion/eligibility.ts'

test('eligibility rejects unknown source IDs', () => {
  const result = checkSourceEligibility('unknown-source-id')
  assert.equal(result.status, 'rejected')
  assert.match(result.reason, /not present in the canonical/i)
})

test('eligibility approves open-access paper source with valid URL', () => {
  const result = checkSourceEligibility('src-amazon-dynamo-2007', {
    isLocalSeedProvided: true,
  })
  assert.equal(result.status, 'eligible')
  assert.equal(result.licensingTier, 'open-access')
})

test('eligibility skips fair-use book source when local seed is missing', () => {
  const result = checkSourceEligibility('src-ddia-kleppmann-2017', {
    isLocalSeedProvided: false,
  })
  assert.equal(result.status, 'skipped')
  assert.match(result.reason, /fair-use excerpt tier/i)
})

test('eligibility allows fair-use book source when verified local seed is provided', () => {
  const result = checkSourceEligibility('src-ddia-kleppmann-2017', {
    isLocalSeedProvided: true,
  })
  assert.equal(result.status, 'eligible')
})

test('validateCanonicalUrl rejects insecure HTTP, localhost, and private IPs including RFC-1918 and IPv6', () => {
  assert.equal(validateCanonicalUrl('http://insecure.org').valid, false)
  assert.equal(validateCanonicalUrl('https://localhost:8080/data').valid, false)
  assert.equal(validateCanonicalUrl('https://127.0.0.1/secret').valid, false)
  assert.equal(validateCanonicalUrl('https://127.12.34.56/admin').valid, false)
  assert.equal(validateCanonicalUrl('https://0.0.0.0/test').valid, false)
  assert.equal(validateCanonicalUrl('https://192.168.1.1/admin').valid, false)
  assert.equal(validateCanonicalUrl('https://10.0.0.1/internal').valid, false)
  assert.equal(validateCanonicalUrl('https://172.16.0.1/status').valid, false)
  assert.equal(validateCanonicalUrl('https://172.31.255.254/status').valid, false)
  assert.equal(validateCanonicalUrl('https://169.254.169.254/meta-data').valid, false)
  assert.equal(validateCanonicalUrl('https://[::1]/secret').valid, false)
  assert.equal(validateCanonicalUrl('https://[fe80::1]/link-local').valid, false)
  assert.equal(validateCanonicalUrl('https://[fc00::1]/ula').valid, false)
  assert.equal(validateCanonicalUrl('not-a-url').valid, false)

  assert.equal(validateCanonicalUrl('https://research.google/pubs/gfs/').valid, true)
  assert.equal(validateCanonicalUrl('https://dataintensive.net/').valid, true)
})

test('eligibility rejects reference-only licensing tier sources', () => {
  const result = checkSourceEligibility('src-mock-reference', {
    sourceOverride: {
      id: 'src-mock-reference',
      title: 'Mock Proprietary Reference',
      canonicalUrl: 'https://example.com/manual',
      publisher: 'Example Corp',
      sourceType: 'documentation',
      publicationYear: 2024,
      topics: ['caching-strategies'],
      relevantTechnologies: ['MockTech'],
      status: 'proposed',
      licensingTier: 'reference-only',
      attribution: {
        citationText: 'Mock Reference, 2024',
        copyrightHolder: 'Mock Corp',
        allowExcerptQuotation: false,
      },
      summary: 'Strictly proprietary manual',
      keyArchitecturalPrinciples: ['No copying allowed'],
    },
  })
  assert.equal(result.status, 'rejected')
  assert.equal(result.licensingTier, 'reference-only')
  assert.match(result.reason, /reference-only/i)
})

test('validateContentType allows markdown, html, text and rejects binary/pdf', () => {
  assert.equal(validateContentType('text/markdown; charset=utf-8').valid, true)
  assert.equal(validateContentType('text/html').valid, true)
  assert.equal(validateContentType('text/plain').valid, true)

  const pdfResult = validateContentType('application/pdf')
  assert.equal(pdfResult.valid, false)
  assert.match(pdfResult.reason ?? '', /PDF format not supported/i)

  const octetResult = validateContentType('application/octet-stream')
  assert.equal(octetResult.valid, false)
})
