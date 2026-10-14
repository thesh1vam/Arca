/**
 * Configuration & Secret Safety Tests (Phase 4)
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_EMBEDDING_BATCH_SIZE,
  DEFAULT_EMBEDDING_DIMENSIONS,
  DEFAULT_EMBEDDING_MODEL,
  loadIngestionConfig,
  validateIngestionConfig,
} from '../ingestion/config.ts'

test('loadIngestionConfig defaults to dryRun true when credentials missing', () => {
  const config = loadIngestionConfig({ dryRun: true })
  assert.equal(config.dryRun, true)
  assert.equal(config.embeddingModel, DEFAULT_EMBEDDING_MODEL)
  assert.equal(config.embeddingDimensions, DEFAULT_EMBEDDING_DIMENSIONS)
  assert.equal(config.embeddingBatchSize, DEFAULT_EMBEDDING_BATCH_SIZE)

  const validation = validateIngestionConfig(config)
  assert.equal(validation.valid, true)
  assert.equal(validation.errors.length, 0)
})

test('validateIngestionConfig blocks live mode when required credentials are missing', () => {
  const invalidLiveConfig = loadIngestionConfig({
    dryRun: false, // Live mode requested
    accountId: '',
    apiToken: '',
    d1DatabaseId: '',
  })

  const validation = validateIngestionConfig(invalidLiveConfig)
  assert.equal(validation.valid, false)
  assert.ok(validation.errors.some((e) => e.includes('CLOUDFLARE_ACCOUNT_ID')))
  assert.ok(validation.errors.some((e) => e.includes('CLOUDFLARE_API_TOKEN')))
  assert.ok(validation.errors.some((e) => e.includes('CLOUDFLARE_D1_DATABASE_ID')))
})

test('validateIngestionConfig catches invalid dimensions and excessive batch sizes', () => {
  const invalidConfig = loadIngestionConfig({
    embeddingDimensions: 512, // BGE base is 768
    embeddingBatchSize: 100, // Exceeds max 50
    dryRun: true,
  })

  const validation = validateIngestionConfig(invalidConfig)
  assert.equal(validation.valid, false)
  assert.ok(validation.errors.some((e) => /Expected 768/i.test(e)))
  assert.ok(validation.errors.some((e) => /between 1 and 50/i.test(e)))
})

test('validateIngestionConfig never includes secret tokens in error messages', () => {
  const secretToken = 'secret-token-super-sensitive-12345'
  const config = loadIngestionConfig({
    accountId: 'valid-account',
    apiToken: secretToken,
    d1DatabaseId: 'valid-d1',
    embeddingModel: 'unsupported-model',
    dryRun: false,
  })

  const validation = validateIngestionConfig(config)
  assert.equal(validation.valid, false)
  for (const err of validation.errors) {
    assert.equal(err.includes(secretToken), false, 'Secret token leaked in error message')
  }
})
