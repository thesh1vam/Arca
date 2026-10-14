/**
 * Ingestion CLI Tests (Phase 4)
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { runCli } from '../ingestion/cli.ts'

test('runCli dry-run completes successfully with exit code 0', async () => {
  const code = await runCli(['--dry-run'])
  assert.equal(code, 0)
})

test('runCli rejects unknown source ID with exit code 1', async () => {
  const code = await runCli(['--dry-run', '--source', 'non-existent-source'])
  assert.equal(code, 1)
})

test('runCli rejects source flag followed immediately by another flag with exit code 1', async () => {
  const code = await runCli(['--dry-run', '--source', '--force'])
  assert.equal(code, 1)
})

test('runCli rejects missing source argument with exit code 1', async () => {
  const code = await runCli(['--dry-run', '--source'])
  assert.equal(code, 1)
})

test('runCli succeeds when given an eligible approved source', async () => {
  const code = await runCli(['--dry-run', '--source', 'src-amazon-dynamo-2007'])
  assert.equal(code, 0)
})
