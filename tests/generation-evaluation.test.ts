/**
 * Arca Generation Quality, Grounding & Abstention Unit Tests (Phase 10.5)
 *
 * Verifies:
 * - detectEvidenceAbstention pattern matching for evidence boundary disclosures
 * - evaluateCitationIntegrity validation and detection of hallucinated citation IDs
 * - evaluateComponentGrounding validation against active architecture components
 * - buildQaPrompt inclusion of Rule 7 (Evidence Sufficiency & Literature Abstention)
 * - runGenerationEvaluation 50-query deterministic benchmark execution
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  detectEvidenceAbstention,
  evaluateCitationIntegrity,
  evaluateComponentGrounding,
} from '../evaluation/generation-rubric.ts'
import {
  createBenchmarkArchitecture,
  runGenerationEvaluation,
} from '../evaluation/generation-harness.ts'
import { buildQaPrompt } from '../generation/qa-prompt.ts'
import type { QaResponse } from '../contracts/qa.ts'
import type { Citation } from '../domain/index.ts'

test('detectEvidenceAbstention accurately recognizes literature evidence boundary disclosures', () => {
  assert.equal(
    detectEvidenceAbstention(
      'Note: The curated knowledge catalogue does not contain literature or verified implementation excerpts covering Paxos Synod.'
    ),
    true
  )

  assert.equal(
    detectEvidenceAbstention(
      'Because literature evidence does not contain verified excerpts for this mechanism, Arca explicitly abstains.'
    ),
    true
  )

  assert.equal(
    detectEvidenceAbstention(
      'This technology is absent from the curated literature excerpts in our knowledge catalogue.'
    ),
    true
  )

  // Standard technical text must NOT trigger false abstention
  assert.equal(
    detectEvidenceAbstention(
      'Raft achieves consensus through a leader election followed by sequential log replication across quorum nodes.'
    ),
    false
  )

  assert.equal(
    detectEvidenceAbstention(
      'Dynamo partitions data along an MD5 hash ring using consistent hashing to balance node load.'
    ),
    false
  )
})

test('evaluateCitationIntegrity detects and penalizes invented citation IDs', () => {
  const authenticCitations: Citation[] = [
    {
      id: 'chk-dynamo-01',
      sourceTitle: 'Dynamo Paper',
      author: 'DeCandia',
      snippet: 'Consistent hashing ring',
      metadata: {},
    },
  ]

  // Clean response
  const cleanResponse: QaResponse = {
    answer: 'Consistent hashing is used [CITE:chk-dynamo-01].',
    message: {
      id: 'msg-1',
      role: 'assistant',
      content: 'Consistent hashing is used [CITE:chk-dynamo-01].',
      createdAt: 100,
    },
    citations: authenticCitations,
  }

  const cleanEval = evaluateCitationIntegrity(cleanResponse, authenticCitations)
  assert.equal(cleanEval.score, 1.0)
  assert.equal(cleanEval.validCount, 1)
  assert.equal(cleanEval.hallucinatedCount, 0)

  // Response with hallucinated citation ID
  const dirtyResponse: QaResponse = {
    answer: 'Paxos assigns ballots [CITE:invented-citation-999].',
    message: {
      id: 'msg-2',
      role: 'assistant',
      content: 'Paxos assigns ballots [CITE:invented-citation-999].',
      createdAt: 100,
    },
    citations: [
      {
        id: 'invented-citation-999',
        sourceTitle: 'Fake Paper',
        author: 'Unknown',
        snippet: 'Fake',
        metadata: {},
      },
    ],
  }

  const dirtyEval = evaluateCitationIntegrity(dirtyResponse, authenticCitations)
  assert.ok(dirtyEval.score < 1.0)
  assert.ok(dirtyEval.hallucinatedCount > 0)
  assert.ok(dirtyEval.issues.some((i) => i.includes('invented-citation-999')))
})

test('evaluateComponentGrounding verifies component existence in architecture', () => {
  const arch = createBenchmarkArchitecture()

  const validResponse: QaResponse = {
    answer: 'The router routes requests to storage nodes.',
    message: { id: 'msg-1', role: 'assistant', content: '...', createdAt: 100 },
    citations: [],
    referencedComponentIds: ['cmp-router', 'cmp-storage-node'],
  }

  const validEval = evaluateComponentGrounding(validResponse, arch)
  assert.equal(validEval.score, 1.0)
  assert.equal(validEval.issues.length, 0)

  const invalidResponse: QaResponse = {
    answer: 'The cluster uses Kafka.',
    message: { id: 'msg-2', role: 'assistant', content: '...', createdAt: 100 },
    citations: [],
    referencedComponentIds: ['cmp-nonexistent-kafka'],
  }

  const invalidEval = evaluateComponentGrounding(invalidResponse, arch)
  assert.equal(invalidEval.score, 0.0)
  assert.ok(invalidEval.issues.some((i) => i.includes('cmp-nonexistent-kafka')))
})

test('buildQaPrompt injects Rule 7: EVIDENCE SUFFICIENCY & LITERATURE ABSTENTION', () => {
  const arch = createBenchmarkArchitecture()
  const prompt = buildQaPrompt({
    question: 'How does Paxos Synod handle split ballots?',
    architecture: arch,
  })

  assert.ok(prompt.systemPrompt.includes('EVIDENCE SUFFICIENCY & LITERATURE ABSTENTION'))
  assert.ok(prompt.systemPrompt.includes('Explicitly state that the provided literature evidence does not contain'))
  assert.ok(prompt.systemPrompt.includes('Do NOT cite unrelated retrieved literature chunks'))
})

test('runGenerationEvaluation executes full 50-query benchmark and validates high grounding quality', async () => {
  const report = await runGenerationEvaluation()

  assert.equal(report.metadata.totalQueries, 50)
  assert.equal(report.metadata.answerableCount, 40)
  assert.equal(report.metadata.unanswerableCount, 10)

  const { summary } = report
  assert.equal(summary.citationIntegrityRate, 1.0) // 100% verified citations
  assert.equal(summary.totalHallucinatedCitations, 0)
  assert.equal(summary.abstentionAccuracyRate, 1.0) // 100% of unanswerables abstained
  assert.equal(summary.falseAbstentionRate, 0.0) // 0% of answerables falsely rejected
  assert.equal(summary.componentGroundingRate, 1.0)
  assert.equal(summary.schemaAdherenceRate, 1.0)
  assert.equal(summary.overallPassedRate, 1.0)
  assert.equal(report.failureCases.length, 0)
})
