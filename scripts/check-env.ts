/**
 * Arca Pre-Deployment Environment & Secret Readiness CLI (Stage 5 PR 3)
 *
 * Usage:
 *   npm run check:env
 *   node --experimental-strip-types scripts/check-env.ts
 *
 * Validates required production secrets, recommended origin config, and
 * Cloudflare bindings/REST credentials without printing secret values.
 * Exits 0 when ready, or 1 when required configuration is missing/invalid.
 */

import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  resolveCloudflareEnv,
  validateProductionReadiness,
  type CloudflareEnv,
  type ProductionReadinessReport,
} from '../generation/env.ts'

export async function runCheckEnvCli(
  explicitEnv?: CloudflareEnv,
  io: { log: (msg: string) => void; error: (msg: string) => void } = console
): Promise<{ readonly exitCode: number; readonly report: ProductionReadinessReport }> {
  const env = explicitEnv ? await resolveCloudflareEnv(explicitEnv) : await resolveCloudflareEnv()
  const report = validateProductionReadiness(env)

  if (report.warnings.length > 0) {
    io.log('Production Readiness Warnings:')
    for (const warning of report.warnings) {
      io.log(`  - [WARN] ${warning}`)
    }
  }

  if (report.ready) {
    io.log('Production readiness check PASSED: all required secrets and infrastructure configurations are valid.')
    return { exitCode: 0, report }
  }

  io.error('Production readiness check FAILED:')
  for (const err of report.errors) {
    io.error(`  - [ERROR] ${err}`)
  }
  return { exitCode: 1, report }
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  typeof process.argv?.[1] === 'string' &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (isDirectExecution) {
  runCheckEnvCli()
    .then(({ exitCode }) => {
      process.exit(exitCode)
    })
    .catch((err) => {
      console.error(
        `Production readiness check encountered an unexpected error: ${err instanceof Error ? err.message : String(err)}`
      )
      process.exit(1)
    })
}
