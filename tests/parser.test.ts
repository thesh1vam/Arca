/**
 * Document Parser & Normalizer Tests (Phase 4)
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  computeSha256,
  extractSections,
  normalizeRawText,
  parseSourceDocument,
} from '../ingestion/parser.ts'

test('computeSha256 returns consistent 64-char hex string', () => {
  const hash1 = computeSha256('Consistent Hashing')
  const hash2 = computeSha256('Consistent Hashing')
  assert.equal(hash1, hash2)
  assert.equal(hash1.length, 64)
})

test('normalizeRawText preserves fenced code blocks and technical punctuation', () => {
  const sample = `
Some text before code block.

\`\`\`typescript
const ring = new ConsistentHashRing();
ring.addNode("node-1", { weight: 10 });
\`\`\`

Some following paragraph with punctuation: N, R, W > N.
`
  const normalized = normalizeRawText(sample, 'markdown')
  assert.match(normalized, /```typescript\nconst ring = new ConsistentHashRing\(\);/)
  assert.match(normalized, /N, R, W > N\./)
})

test('extractSections extracts headings and tracks hierarchy breadcrumbs', () => {
  const markdown = `
# System Architecture
Overview paragraph.

## Partitioning Strategy
Details about consistent hashing.

### Virtual Nodes
Mitigates hotspots.

## Replication Quorum
Details about R + W > N.
`
  const sections = extractSections(markdown, 'Document Root')
  assert.equal(sections.length, 4)

  assert.equal(sections[0]?.heading, 'System Architecture')
  assert.deepEqual(sections[0]?.hierarchy, ['Document Root', 'System Architecture'])

  assert.equal(sections[1]?.heading, 'Partitioning Strategy')
  assert.deepEqual(sections[1]?.hierarchy, [
    'Document Root',
    'System Architecture',
    'Partitioning Strategy',
  ])

  assert.equal(sections[2]?.heading, 'Virtual Nodes')
  assert.deepEqual(sections[2]?.hierarchy, [
    'Document Root',
    'System Architecture',
    'Partitioning Strategy',
    'Virtual Nodes',
  ])

  assert.equal(sections[3]?.heading, 'Replication Quorum')
  // Hierarchy unwinds back to System Architecture
  assert.deepEqual(sections[3]?.hierarchy, [
    'Document Root',
    'System Architecture',
    'Replication Quorum',
  ])
})

test('parseSourceDocument generates valid ParsedDocument structure', () => {
  const parsed = parseSourceDocument({
    sourceId: 'src-amazon-dynamo-2007',
    content: '# Dynamo Architecture\n\nConsistent hashing distributes data across nodes.',
  })

  assert.equal(parsed.sourceId, 'src-amazon-dynamo-2007')
  assert.equal(parsed.documentId, 'doc-amazon-dynamo-2007')
  assert.equal(parsed.sections.length, 1)
  assert.equal(parsed.contentHash.length, 64)
  assert.ok(parsed.topics.includes('consistent-hashing'))
})

test('parseSourceDocument throws on empty content or unknown source', () => {
  assert.throws(() => {
    parseSourceDocument({
      sourceId: 'src-amazon-dynamo-2007',
      content: '   \n   ',
    })
  }, /is empty/i)

  assert.throws(() => {
    parseSourceDocument({
      sourceId: 'non-existent-source',
      content: 'Hello world',
    })
  }, /unknown source ID/i)
})
