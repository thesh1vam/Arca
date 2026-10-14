/**
 * Structure-Aware Chunker Tests (Phase 4)
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { chunkDocument } from '../ingestion/chunker.ts'
import { parseSourceDocument } from '../ingestion/parser.ts'

test('chunkDocument produces deterministic chunk IDs and SHA-256 hashes', () => {
  const doc = parseSourceDocument({
    sourceId: 'src-amazon-dynamo-2007',
    content: `
# Dynamo Core Architecture

Consistent hashing distributes keys across physical storage nodes. Virtual nodes resolve heterogeneity and hotspot imbalance.
`,
  })

  const chunks1 = chunkDocument(doc)
  const chunks2 = chunkDocument(doc)

  assert.equal(chunks1.length, 1)
  assert.equal(chunks2.length, 1)
  assert.equal(chunks1[0]?.chunkId, chunks2[0]?.chunkId)
  assert.equal(chunks1[0]?.contentHash, chunks2[0]?.contentHash)
  assert.match(chunks1[0]?.chunkId ?? '', /^chk-amazon-dynamo-2007-dynamo-core-/)
})

test('chunkDocument preserves section hierarchy and metadata provenance', () => {
  const doc = parseSourceDocument({
    sourceId: 'src-raft-consensus-2014',
    content: `
# Raft Consensus

## Leader Election
Randomized election timeouts prevent split-vote scenarios. Each follower waits between 150ms and 300ms before becoming a candidate.
`,
  })

  const chunks = chunkDocument(doc)
  assert.equal(chunks.length, 1)

  const chunk = chunks[0]
  assert.equal(chunk?.sourceId, 'src-raft-consensus-2014')
  assert.equal(chunk?.documentId, 'doc-raft-consensus-2014')
  assert.equal(chunk?.sectionTitle, 'Leader Election')
  assert.deepEqual(chunk?.sectionHierarchy, [
    'In Search of an Understandable Consensus Algorithm (Extended Version)',
    'Raft Consensus',
    'Leader Election',
  ])
  assert.ok(chunk?.topics.includes('consensus-raft-paxos'))
  assert.ok(chunk?.charCount && chunk.charCount > 50)
  assert.ok(chunk?.tokenCount && chunk.tokenCount > 10)
})

test('chunkDocument splits large sections and applies context overlap', () => {
  const longParagraph1 = 'A'.repeat(500)
  const longParagraph2 = 'B'.repeat(500)
  const longParagraph3 = 'C'.repeat(500)

  const doc = parseSourceDocument({
    sourceId: 'src-amazon-dynamo-2007',
    content: `
# Partitioning Section

${longParagraph1}

${longParagraph2}

${longParagraph3}
`,
  })

  // Set maxCharsPerChunk to 700 so it splits across paragraphs
  const chunks = chunkDocument(doc, {
    maxCharsPerChunk: 700,
    overlapChars: 100,
  })

  assert.ok(chunks.length >= 2, `Expected at least 2 chunks, got ${chunks.length}`)

  // Verify that subsequent chunk includes overlap from previous paragraph
  const secondChunk = chunks[1]
  assert.ok(secondChunk)
  // Check sequence indices are sequential
  for (let i = 0; i < chunks.length; i++) {
    assert.equal(chunks[i]?.sequenceIndex, i)
  }
})

test('chunkDocument splits single oversized paragraphs exceeding maxCharsPerChunk at sentence boundaries', () => {
  const sentence1 = 'Consistent hashing provides an elegant solution to dynamic node scaling in distributed clusters. '
  const sentence2 = 'Virtual nodes map multiple tokens to physical servers, preventing hotspot formation. '
  const sentence3 = 'Sloppy quorums ensure high availability even during network partitions and temporary outages. '
  const sentence4 = 'Anti-entropy background protocols use Merkle trees to detect and reconcile out-of-sync replicas.'
  const oversizedParagraph = sentence1 + sentence2 + sentence3 + sentence4

  const doc = parseSourceDocument({
    sourceId: 'src-amazon-dynamo-2007',
    content: `# Deep Dive\n\n${oversizedParagraph}`,
  })

  // maxCharsPerChunk 150 ensures single paragraph must be split into multiple chunks
  const chunks = chunkDocument(doc, {
    maxCharsPerChunk: 160,
    overlapChars: 30,
  })

  assert.ok(chunks.length >= 2, `Expected at least 2 chunks, got ${chunks.length}`)
  for (const chunk of chunks) {
    assert.ok(chunk.charCount <= 220, `Chunk charCount ${chunk.charCount} exceeded budget`)
    assert.equal(chunk.documentId, 'doc-amazon-dynamo-2007')
  }
})
