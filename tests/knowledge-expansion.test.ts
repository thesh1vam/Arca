/**
 * Arca Phase 3.1: Curated Knowledge Base Expansion Tests
 *
 * Validates the expansion of Arca's curated knowledge base across the 6 key architectural domains:
 * - Caching (Redis Reference)
 * - Reliability and Resilience (AWS Well-Architected Framework)
 * - CDN and Edge Infrastructure (Cloudflare Reference Architecture)
 * - Distributed Relational Databases (Google Spanner)
 * - Security and Identity (OAuth 2.0 / OpenID Connect)
 * - Observability and Operations (OpenTelemetry Specifications)
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ARCA_KNOWLEDGE_CATALOGUE,
  ARCA_KNOWLEDGE_MAP,
} from '../knowledge/catalogue.ts'
import { ARCA_TAXONOMY_MAP } from '../knowledge/taxonomy.ts'
import { ARCA_APPROVED_SEEDS } from '../ingestion/seeds.ts'
import { parseSourceDocument } from '../ingestion/parser.ts'
import { chunkDocument } from '../ingestion/chunker.ts'
import { checkSourceEligibility, validateCanonicalUrl } from '../ingestion/eligibility.ts'
import {
  getVerifiedCorpusChunks,
  getExpandedCorpusChunks,
  BASELINE_CORPUS_SOURCE_IDS,
} from '../evaluation/corpus.ts'

// The 6 new expanded sources in Phase 3.1
const PHASE_3_1_EXPANDED_SOURCE_IDS = [
  'src-redis-caching-reference',
  'src-aws-well-architected-reliability',
  'src-cloudflare-reference-architecture-cdn',
  'src-google-spanner-2012',
  'src-oauth2-oidc-security-architecture',
  'src-opentelemetry-observability-architecture',
] as const

// The 4 baseline sources from Phase 10
const BASELINE_SOURCE_IDS = [
  'src-amazon-dynamo-2007',
  'src-raft-consensus-2014',
  'src-apache-kafka-design-docs',
  'src-ddia-kleppmann-2017',
] as const

test('Phase 3.1: ARCA_KNOWLEDGE_CATALOGUE has unique source IDs and valid catalogue lookup map', () => {
  const ids = ARCA_KNOWLEDGE_CATALOGUE.map((s) => s.id)
  const uniqueIds = new Set(ids)
  assert.equal(ids.length, uniqueIds.size, 'Every source ID in catalogue must be unique')
  assert.equal(Object.keys(ARCA_KNOWLEDGE_MAP).length, ids.length)

  // Every catalogue entry must be findable in the map
  for (const source of ARCA_KNOWLEDGE_CATALOGUE) {
    assert.equal(ARCA_KNOWLEDGE_MAP[source.id], source)
  }
})

test('Phase 3.1: ARCA_APPROVED_SEEDS has unique source IDs and matches catalogue definitions', () => {
  const seedIds = ARCA_APPROVED_SEEDS.map((s) => s.sourceId)
  const uniqueSeedIds = new Set(seedIds)
  assert.equal(seedIds.length, uniqueSeedIds.size, 'Every seed sourceId must be unique')
  assert.equal(seedIds.length, 10, 'Expected 10 total approved seeds (4 baseline + 6 expanded)')

  for (const seed of ARCA_APPROVED_SEEDS) {
    const catalogueEntry = ARCA_KNOWLEDGE_MAP[seed.sourceId]
    assert.ok(catalogueEntry, `Seed ${seed.sourceId} must exist in ARCA_KNOWLEDGE_CATALOGUE`)
    assert.ok(seed.title, `Seed ${seed.sourceId} must have a title`)
    const seedTitle = seed.title
    assert.ok(
      catalogueEntry.title.includes(seedTitle) ||
        seedTitle.includes(catalogueEntry.title) ||
        catalogueEntry.title.startsWith(seedTitle.split(':')[0] ?? '') ||
        seedTitle.startsWith(catalogueEntry.title.split(':')[0] ?? ''),
      `Seed title "${seedTitle}" must correspond to catalogue title "${catalogueEntry.title}" for ${seed.sourceId}`
    )
    assert.equal(
      seed.canonicalUrl,
      catalogueEntry.canonicalUrl,
      `Seed canonicalUrl must match catalogue canonicalUrl for ${seed.sourceId}`
    )
  }
})

test('Phase 3.1: All catalogue sources satisfy required provenance metadata and valid HTTPS URLs', () => {
  for (const source of ARCA_KNOWLEDGE_CATALOGUE) {
    assert.ok(source.id.startsWith('src-'), `Source ID must have 'src-' prefix: ${source.id}`)
    assert.ok(source.title.length > 5, `Source ${source.id} has invalid title`)
    assert.ok(source.publisher.length > 2, `Source ${source.id} has invalid publisher`)
    assert.ok(source.topics.length > 0, `Source ${source.id} must specify at least one topic`)
    assert.ok(source.summary.length > 20, `Source ${source.id} has insufficient summary`)
    assert.ok(
      source.keyArchitecturalPrinciples.length >= 2,
      `Source ${source.id} must document at least 2 architectural principles`
    )
    assert.ok(
      source.attribution.citationText.length > 10,
      `Source ${source.id} must specify valid citation text`
    )

    // URL validation
    const urlValidation = validateCanonicalUrl(source.canonicalUrl)
    assert.equal(
      urlValidation.valid,
      true,
      `Source ${source.id} canonicalUrl is invalid: ${urlValidation.reason}`
    )

    // Taxonomy topic validation
    for (const topicId of source.topics) {
      assert.ok(
        ARCA_TAXONOMY_MAP[topicId],
        `Source ${source.id} references undefined taxonomy topic: ${topicId}`
      )
    }
  }
})

test('Phase 3.1: All expanded seeds satisfy ingestion eligibility rules', () => {
  for (const sourceId of PHASE_3_1_EXPANDED_SOURCE_IDS) {
    const eligibility = checkSourceEligibility(sourceId, { isLocalSeedProvided: true })
    assert.equal(
      eligibility.status,
      'eligible',
      `Source ${sourceId} failed eligibility check: ${eligibility.reason}`
    )
  }
})

test('Phase 3.1: Expanded seeds parse into structured documents with valid section hierarchies', () => {
  const expandedSeeds = ARCA_APPROVED_SEEDS.filter((s) =>
    (PHASE_3_1_EXPANDED_SOURCE_IDS as readonly string[]).includes(s.sourceId)
  )
  assert.equal(expandedSeeds.length, 6)

  for (const seed of expandedSeeds) {
    const parsedDoc = parseSourceDocument(seed)
    assert.equal(parsedDoc.sourceId, seed.sourceId)
    assert.equal(parsedDoc.documentId, `doc-${seed.sourceId.replace(/^src-/, '')}`)
    assert.ok(parsedDoc.contentHash.length === 64, 'contentHash must be 64-char SHA-256')
    assert.ok(parsedDoc.sections.length >= 3, `Source ${seed.sourceId} must have at least 3 sections`)

    for (const section of parsedDoc.sections) {
      assert.ok(section.heading.length > 3, `Section in ${seed.sourceId} has empty heading`)
      assert.ok(section.content.length > 50, `Section "${section.heading}" in ${seed.sourceId} has too little content`)
      assert.ok(section.hierarchy.length >= 1, `Section "${section.heading}" must maintain hierarchy`)
    }
  }
})

test('Phase 3.1: Chunker emits valid, bounded chunks with IDs <= 64 bytes for all expanded material', () => {
  const expandedSeeds = ARCA_APPROVED_SEEDS.filter((s) =>
    (PHASE_3_1_EXPANDED_SOURCE_IDS as readonly string[]).includes(s.sourceId)
  )

  let totalNewChunks = 0

  for (const seed of expandedSeeds) {
    const parsedDoc = parseSourceDocument(seed)
    const chunks = chunkDocument(parsedDoc)

    assert.ok(chunks.length >= 3, `Document ${parsedDoc.documentId} produced too few chunks: ${chunks.length}`)
    totalNewChunks += chunks.length

    for (const chunk of chunks) {
      // Vectorize ID limit is 64 bytes
      assert.ok(
        chunk.chunkId.length <= 64,
        `Chunk ID "${chunk.chunkId}" exceeds 64-byte Vectorize limit (${chunk.chunkId.length} chars)`
      )
      assert.match(chunk.chunkId, /^chk-/, `Chunk ID must start with chk-: ${chunk.chunkId}`)
      assert.equal(chunk.documentId, parsedDoc.documentId)
      assert.equal(chunk.sourceId, parsedDoc.sourceId)
      assert.ok(chunk.sectionTitle, `Chunk ${chunk.chunkId} must retain sectionTitle`)
      assert.ok(chunk.sectionHierarchy.length >= 2, `Chunk ${chunk.chunkId} must retain sectionHierarchy`)
      assert.ok(chunk.topics.length >= 1, `Chunk ${chunk.chunkId} must retain topics`)
      assert.ok(chunk.content.length >= 100, `Chunk ${chunk.chunkId} has too little content: ${chunk.content.length}`)
      assert.ok(chunk.charCount === chunk.content.length)
      assert.ok(chunk.tokenCount && chunk.tokenCount > 20)
      assert.ok(chunk.contentHash.length === 64)
    }
  }

  // 6 sources with ~4 sections each should produce ~24 chunks
  assert.ok(totalNewChunks >= 18 && totalNewChunks <= 30, `Expected 18-30 new chunks, got ${totalNewChunks}`)
})

test('Phase 3.1: Intended technical domains and concepts are faithfully represented in the expanded seeds', () => {
  const seedContents = new Map(ARCA_APPROVED_SEEDS.map((s) => [s.sourceId, s.content]))

  // 1. Caching (Redis Reference)
  const redisContent = seedContents.get('src-redis-caching-reference') ?? ''
  assert.match(redisContent, /Cache-Aside/i)
  assert.match(redisContent, /Write-Through/i)
  assert.match(redisContent, /Write-Behind/i)
  assert.match(redisContent, /Volatile-LRU/i)
  assert.match(redisContent, /Volatile-LFU/i)
  assert.match(redisContent, /Cache Stampede/i)
  assert.match(redisContent, /Bloom filter/i)
  assert.match(redisContent, /16,384/i)

  // 2. Reliability (AWS Well-Architected Framework)
  const awsContent = seedContents.get('src-aws-well-architected-reliability') ?? ''
  assert.match(awsContent, /Circuit Breaker/i)
  assert.match(awsContent, /Bulkhead/i)
  assert.match(awsContent, /Graceful Fallback/i)
  assert.match(awsContent, /Exponential Backoff/i)
  assert.match(awsContent, /Full Jitter/i)
  assert.match(awsContent, /Load Shedding/i)
  assert.match(awsContent, /Cell-Based Architecture/i)

  // 3. CDN & Edge Infrastructure (Cloudflare Reference Architecture)
  const cfContent = seedContents.get('src-cloudflare-reference-architecture-cdn') ?? ''
  assert.match(cfContent, /Anycast/i)
  assert.match(cfContent, /Origin Shield/i)
  assert.match(cfContent, /Request Coalescing/i)
  assert.match(cfContent, /Surrogate-Key|Cache-Tag/i)
  assert.match(cfContent, /stale-while-revalidate/i)
  assert.match(cfContent, /Rate Limiting/i)
  assert.match(cfContent, /Edge Compute/i)

  // 4. Distributed Relational Databases (Google Spanner)
  const spannerContent = seedContents.get('src-google-spanner-2012') ?? ''
  assert.match(spannerContent, /Strict Serializability/i)
  assert.match(spannerContent, /Two-Phase Locking/i)
  assert.match(spannerContent, /Two-Phase Commit/i)
  assert.match(spannerContent, /TrueTime/i)
  assert.match(spannerContent, /commit wait/i)
  assert.match(spannerContent, /Paxos/i)

  // 5. Security & Identity (OAuth 2.0 / OpenID Connect)
  const secContent = seedContents.get('src-oauth2-oidc-security-architecture') ?? ''
  assert.match(secContent, /OpenID Connect/i)
  assert.match(secContent, /OAuth 2\.0/i)
  assert.match(secContent, /PKCE/i)
  assert.match(secContent, /JSON Web Tokens/i)
  assert.match(secContent, /JWKS/i)
  assert.match(secContent, /Role-Based Access Control|RBAC/i)
  assert.match(secContent, /Mutual TLS|mTLS/i)
  assert.match(secContent, /Least Privilege/i)

  // 6. Observability (OpenTelemetry)
  const otelContent = seedContents.get('src-opentelemetry-observability-architecture') ?? ''
  assert.match(otelContent, /Distributed Tracing/i)
  assert.match(otelContent, /W3C Trace Context/i)
  assert.match(otelContent, /traceparent/i)
  assert.match(otelContent, /Structured Logging/i)
  assert.match(otelContent, /Histograms/i)
  assert.match(otelContent, /Service Level Indicators|SLIs/i)
  assert.match(otelContent, /Service Level Objectives|SLOs/i)
  assert.match(otelContent, /Error Budgets/i)
})

test('Phase 3.1.2: Technical accuracy corrections are reflected across all 6 seeds', () => {
  const seedContents = new Map(ARCA_APPROVED_SEEDS.map((s) => [s.sourceId, s.content]))

  // 1. OAuth / OIDC: RFC 9700 Sections 4.14.1-4.14.2, token-family revocation, OIDC Core 1.0, JOSE distinction
  const secContent = seedContents.get('src-oauth2-oidc-security-architecture') ?? ''
  assert.match(secContent, /RFC 9700/i, 'Must cite RFC 9700 for refresh token rotation')
  assert.match(secContent, /Sections (?:2\.2\.2 and )?4\.14/i, 'Must reference RFC 9700 Section 4.14 / 2.2.2')
  assert.match(secContent, /token family/i, 'Must describe token-family revocation on reuse detection')
  assert.match(secContent, /OIDC Core 1\.0/i, 'Must reference OpenID Connect Core 1.0')
  assert.match(secContent, /JSON Web Signature/i, 'Must distinguish JWS digital signatures')
  assert.match(secContent, /JSON Web Encryption/i, 'Must distinguish JWE encryption')
  assert.match(secContent, /RFC 7662/i, 'Must cite RFC 7662 token introspection')

  // 2. OpenTelemetry: SRE attribution, tail-sampling stateful buffering trade-offs, combinatorial cardinality
  const otelContent = seedContents.get('src-opentelemetry-observability-architecture') ?? ''
  assert.match(otelContent, /Site Reliability Engineering/i, 'Must attribute SLIs/SLOs to SRE')
  assert.match(otelContent, /combinatorially/i, 'Must describe cardinality growth as combinatorial')
  assert.match(otelContent, /stateful buffering/i, 'Must explain stateful buffering requirement in tail sampling')
  assert.match(otelContent, /load-balancing exporter/i, 'Must explain trace-ID routing requirement')

  // 3. Spanner: External consistency as serializability respecting real-time ordering, TrueTime 2ε wait bound
  const spannerContent = seedContents.get('src-google-spanner-2012') ?? ''
  assert.match(spannerContent, /serializability respecting real-time ordering/i, 'Must qualify external consistency')
  assert.match(spannerContent, /TT\.now\(\)/i, 'Must reference TT.now() API')
  assert.match(spannerContent, /2 \* epsilon/i, 'Must explain 2*epsilon bound')
  assert.match(spannerContent, /overlaps with the commit-wait window/i, 'Must explain Paxos communication overlap')

  // 4. Cloudflare: Distinguish client handshakes from on-demand origin connections and reuse
  const cfContent = seedContents.get('src-cloudflare-reference-architecture-cdn') ?? ''
  assert.match(cfContent, /Client Handshake Termination vs\. Origin Connection Reuse/i)
  assert.match(cfContent, /created on demand/i)
  assert.match(cfContent, /HTTP\/2 streams/i)
  assert.match(cfContent, /idle timeouts/i)

  // 5. Redis: RESP3 push vs RESP2 Pub/Sub redirect, write-behind data loss and lag risks
  const redisContent = seedContents.get('src-redis-caching-reference') ?? ''
  assert.match(redisContent, /RESP3/i, 'Must explain RESP3 push messages')
  assert.match(redisContent, /RESP2/i, 'Must explain RESP2 pub/sub redirect')
  assert.match(redisContent, /CLIENT TRACKING on/i, 'Must reference CLIENT TRACKING command')
  assert.match(redisContent, /permanent data loss/i, 'Must explain write-behind crash risk')
  assert.match(redisContent, /dirty reads/i, 'Must explain write-behind dirty reads risk')
})

test('Phase 3.1.2: Catalogue provenance entries reflect multi-standard and multi-spec references', () => {
  // OAuth/OIDC catalogue entry
  const oauthCat = ARCA_KNOWLEDGE_MAP['src-oauth2-oidc-security-architecture']
  assert.ok(oauthCat)
  assert.match(oauthCat.attribution.citationText, /RFC 9700/i)
  assert.match(oauthCat.attribution.citationText, /OpenID Connect Core 1\.0/i)
  assert.match(oauthCat.attribution.citationText, /RFC 7636/i)
  assert.match(oauthCat.attribution.citationText, /RFC 7519/i)
  assert.match(oauthCat.attribution.citationText, /RFC 7515/i)
  assert.match(oauthCat.attribution.citationText, /RFC 7516/i)
  assert.match(oauthCat.attribution.citationText, /RFC 8725/i)
  assert.match(oauthCat.attribution.citationText, /RFC 9449/i)
  assert.match(oauthCat.attribution.citationText, /RFC 8705/i)

  // Redis catalogue entry
  const redisCat = ARCA_KNOWLEDGE_MAP['src-redis-caching-reference']
  assert.ok(redisCat)
  assert.match(redisCat.attribution.citationText, /Redis Cluster Specification/i)
  assert.match(redisCat.attribution.citationText, /Key eviction/i)

  // OpenTelemetry catalogue entry
  const otelCat = ARCA_KNOWLEDGE_MAP['src-opentelemetry-observability-architecture']
  assert.ok(otelCat)
  assert.match(otelCat.attribution.citationText, /Site Reliability Engineering/i)
  assert.match(otelCat.attribution.citationText, /Google SRE/i)
})

test('Phase 3.1.2: Baseline evaluation corpus helper remains strictly isolated to 16 chunks across 4 sources', () => {
  const baselineChunks = getVerifiedCorpusChunks()
  assert.equal(baselineChunks.length, 16, 'getVerifiedCorpusChunks must return exactly 16 baseline chunks')

  const docIds = new Set(baselineChunks.map((c) => c.documentId))
  assert.deepEqual(Array.from(docIds).sort(), [
    'doc-amazon-dynamo-2007',
    'doc-apache-kafka-design-docs',
    'doc-ddia-kleppmann-2017',
    'doc-raft-consensus-2014',
  ])

  // Verify BASELINE_CORPUS_SOURCE_IDS matches the 4 expected sources
  assert.equal(BASELINE_CORPUS_SOURCE_IDS.size, 4)
  for (const srcId of BASELINE_SOURCE_IDS) {
    assert.ok(BASELINE_CORPUS_SOURCE_IDS.has(srcId))
  }

  // Strict isolation check: zero expanded chunks may appear in baseline helper
  for (const chunk of baselineChunks) {
    assert.ok(
      BASELINE_CORPUS_SOURCE_IDS.has(chunk.sourceId),
      `Baseline corpus chunk ${chunk.chunkId} leaked from non-baseline source: ${chunk.sourceId}`
    )
    assert.ok(
      !(PHASE_3_1_EXPANDED_SOURCE_IDS as readonly string[]).includes(chunk.sourceId),
      `Baseline corpus chunk ${chunk.chunkId} contains expanded sourceId: ${chunk.sourceId}`
    )
  }
})

test('Phase 3.1.2: Expanded evaluation corpus helper returns all 40 chunks across all 10 sources', () => {
  const expandedChunks = getExpandedCorpusChunks()
  assert.equal(expandedChunks.length, 40, 'getExpandedCorpusChunks must return exactly 40 chunks')

  const sourceIds = new Set(expandedChunks.map((c) => c.sourceId))
  assert.equal(sourceIds.size, 10, 'getExpandedCorpusChunks must span all 10 approved sources')

  // Must contain all 4 baseline sources
  for (const srcId of BASELINE_SOURCE_IDS) {
    assert.ok(sourceIds.has(srcId), `Expanded corpus missing baseline source: ${srcId}`)
  }

  // Must contain all 6 expanded sources
  for (const srcId of PHASE_3_1_EXPANDED_SOURCE_IDS) {
    assert.ok(sourceIds.has(srcId), `Expanded corpus missing expanded source: ${srcId}`)
  }

  // All chunk IDs must be unique
  const chunkIds = expandedChunks.map((c) => c.chunkId)
  assert.equal(chunkIds.length, new Set(chunkIds).size, 'All 40 expanded chunk IDs must be unique')

  // All chunk IDs must satisfy Vectorize 64-byte limit
  for (const chunk of expandedChunks) {
    assert.ok(
      chunk.chunkId.length <= 64,
      `Chunk ID ${chunk.chunkId} exceeds 64 bytes (${chunk.chunkId.length})`
    )
  }
})

test('Phase 3.1.2: Baseline and expanded corpus helpers are completely deterministic', () => {
  const baselineRun1 = getVerifiedCorpusChunks()
  const baselineRun2 = getVerifiedCorpusChunks()
  assert.equal(baselineRun1.length, baselineRun2.length)
  for (let i = 0; i < baselineRun1.length; i++) {
    assert.equal(baselineRun1[i]?.chunkId, baselineRun2[i]?.chunkId)
    assert.equal(baselineRun1[i]?.contentHash, baselineRun2[i]?.contentHash)
  }

  const expandedRun1 = getExpandedCorpusChunks()
  const expandedRun2 = getExpandedCorpusChunks()
  assert.equal(expandedRun1.length, expandedRun2.length)
  for (let i = 0; i < expandedRun1.length; i++) {
    assert.equal(expandedRun1[i]?.chunkId, expandedRun2[i]?.chunkId)
    assert.equal(expandedRun1[i]?.contentHash, expandedRun2[i]?.contentHash)
  }
})

test('Phase 3.1.2: Baseline isolation cannot be bypassed or mutated via expanded helper', () => {
  // Calling getExpandedCorpusChunks must not alter subsequent getVerifiedCorpusChunks calls
  const expandedChunks = getExpandedCorpusChunks()
  assert.equal(expandedChunks.length, 40)

  const baselineChunksAfter = getVerifiedCorpusChunks()
  assert.equal(baselineChunksAfter.length, 16)

  // Verify the 16 baseline chunks in baseline helper are the exact initial slice
  const baselineSourceSet = new Set(BASELINE_SOURCE_IDS as readonly string[])
  const baselineSubsetFromExpanded = expandedChunks.filter((c) => baselineSourceSet.has(c.sourceId))
  assert.equal(baselineSubsetFromExpanded.length, 16)

  for (let i = 0; i < baselineChunksAfter.length; i++) {
    assert.equal(baselineChunksAfter[i]?.chunkId, baselineSubsetFromExpanded[i]?.chunkId)
    assert.equal(baselineChunksAfter[i]?.contentHash, baselineSubsetFromExpanded[i]?.contentHash)
  }
})

test('Phase 3.1.3: Security, Cloudflare origin semantics, and provenance regression tests', () => {
  const seedContents = new Map(ARCA_APPROVED_SEEDS.map((s) => [s.sourceId, s.content]))
  const secContent = seedContents.get('src-oauth2-oidc-security-architecture') ?? ''
  const cfContent = seedContents.get('src-cloudflare-reference-architecture-cdn') ?? ''

  // 1. OAuth refresh-token replay semantics (RFC 9700 Section 4.14.2)
  // Must mandate active refresh token invalidation
  assert.match(secContent, /MUST invalidate the active refresh token/i)
  // Must state access token revocation is implementation-dependent
  assert.match(secContent, /implementation-dependent/i)
  // Must NOT assert universal immediate revocation of all associated access tokens
  assert.doesNotMatch(secContent, /immediately revokes the entire token family \(active refresh token and all associated access tokens\)/i)
  assert.doesNotMatch(secContent, /universally requires immediate revocation of all associated access tokens/i)

  // 2. Cloudflare origin connection semantics
  // Must NOT claim universal pre-warmed connection pools or guaranteed elimination of connection setup overhead
  assert.doesNotMatch(cfContent, /pre-warmed connection pools/i)
  assert.doesNotMatch(cfContent, /eliminating per-request connection setup overhead entirely/i)
  // Accurately describes on-demand creation, persistent reuse where available, HTTP/2 multiplexing, and idle lifecycle
  assert.match(cfContent, /created on demand/i)
  assert.match(cfContent, /persistent idle connections/i)
  assert.match(cfContent, /HTTP\/2 streams/i)
  assert.match(cfContent, /idle timeouts/i)
  assert.match(cfContent, /amortizing rather than universally eliminating/i)

  // 3. Catalogue includes relevant JOSE/JWT references
  const oauthCat = ARCA_KNOWLEDGE_MAP['src-oauth2-oidc-security-architecture']
  assert.ok(oauthCat)
  assert.match(oauthCat.attribution.citationText, /RFC 7515/i)
  assert.match(oauthCat.attribution.citationText, /RFC 7516/i)
  assert.match(oauthCat.attribution.citationText, /RFC 8725/i)

  // 4. Baseline and expanded corpus counts remain 16 and 40 respectively
  assert.equal(getVerifiedCorpusChunks().length, 16)
  assert.equal(getExpandedCorpusChunks().length, 40)
})

test('Phase 3.1.4: RFC 9700 public-client refresh-token requirement compliance', () => {
  const seedContents = new Map(ARCA_APPROVED_SEEDS.map((s) => [s.sourceId, s.content]))
  const secContent = seedContents.get('src-oauth2-oidc-security-architecture') ?? ''

  // 1. Both sender-constraining (mTLS / DPoP) and rotation are represented
  assert.match(secContent, /sender-constrained refresh tokens/i, 'Must represent sender-constrained tokens')
  assert.match(secContent, /mTLS via RFC 8705/i, 'Must represent mTLS sender-constraining')
  assert.match(secContent, /DPoP via RFC 9449/i, 'Must represent DPoP sender-constraining')
  assert.match(secContent, /refresh-token rotation/i, 'Must represent refresh-token rotation')

  // 2. The seed does NOT claim rotation alone is universally mandatory for public clients
  assert.doesNotMatch(secContent, /mandates refresh token rotation for public clients/i)
  assert.doesNotMatch(secContent, /universally mandates refresh-token rotation/i)
  assert.match(secContent, /one compliant approach rather than an exclusive universal requirement/i)

  // 3. Preserves replay active refresh-token invalidation and implementation-dependent access token revocation
  assert.match(secContent, /MUST invalidate the active refresh token/i)
  assert.match(secContent, /implementation-dependent/i)

  // 4. Catalogue provenance includes RFC 9449 (DPoP)
  const oauthCat = ARCA_KNOWLEDGE_MAP['src-oauth2-oidc-security-architecture']
  assert.ok(oauthCat)
  assert.match(oauthCat.attribution.citationText, /RFC 9449/i)

  // 5. Baseline (16) and expanded (40) corpus counts remain exact
  assert.equal(getVerifiedCorpusChunks().length, 16)
  assert.equal(getExpandedCorpusChunks().length, 40)
})


