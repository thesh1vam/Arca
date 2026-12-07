/**
 * Arca Security Phase 5 — Client Bundle & Repository Hygiene Regression Tests
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

function collectSourceFiles(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) return []
  const entries = fs.readdirSync(dirPath, { withFileTypes: true })
  const files: string[] = []

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(fullPath))
    } else if (entry.isFile() && /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) {
      files.push(fullPath)
    }
  }

  return files
}

function isClientModule(source: string): boolean {
  const withoutLeadingComments = source.replace(/^(?:\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/))*/g, '')
  return /^['"]use client['"]/.test(withoutLeadingComments)
}

test('No NEXT_PUBLIC_* secret leaks or raw process.env reads exist inside use-client files', () => {
  const root = process.cwd()
  const files = [
    ...collectSourceFiles(path.join(root, 'components')),
    ...collectSourceFiles(path.join(root, 'app')),
  ]

  assert.ok(files.length > 0, 'Expected source files in components/ and app/')

  for (const filePath of files) {
    const content = fs.readFileSync(filePath, 'utf8')
    const relPath = path.relative(root, filePath)

    assert.equal(
      /NEXT_PUBLIC_[A-Z0-9_]*(SECRET|TOKEN|PASSWORD|ACCOUNT_ID|CLIENT_SECRET)/i.test(content),
      false,
      `Sensitive NEXT_PUBLIC_* identifier found in ${relPath}`
    )

    if (isClientModule(content)) {
      assert.equal(
        /\bNEXT_PUBLIC_/.test(content),
        false,
        `Unexpected NEXT_PUBLIC_* env reference inside 'use client' module ${relPath}`
      )
      assert.equal(
        /\bprocess\.env\b/.test(content),
        false,
        `Raw process.env read inside 'use client' module ${relPath}`
      )
    }
  }
})

test('.gitignore explicitly excludes .env*, .dev.vars, and .wrangler/ local state', () => {
  const gitignorePath = path.resolve(process.cwd(), '.gitignore')
  const raw = fs.readFileSync(gitignorePath, 'utf8')
  const patterns = new Set(
    raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'))
  )

  assert.ok(
    patterns.has('.env') && (patterns.has('.env.local') || patterns.has('.env*')),
    '.gitignore must exclude .env and .env.local / .env* files'
  )
  assert.ok(patterns.has('.dev.vars'), '.gitignore must exclude .dev.vars')
  assert.ok(patterns.has('.wrangler/') || patterns.has('.wrangler'), '.gitignore must exclude .wrangler/')
})

test('ingestion/config.ts contains zero hardcoded 32-hex Cloudflare Account ID literals', () => {
  const configPath = path.resolve(process.cwd(), 'ingestion/config.ts')
  const content = fs.readFileSync(configPath, 'utf8')

  assert.equal(
    content.includes('4ac971b3753625c5d33dc597a81132e5'),
    false,
    'Hardcoded Cloudflare Account ID literal must not exist in ingestion/config.ts'
  )
  assert.equal(
    /['"][0-9a-f]{32}['"]/i.test(content),
    false,
    '32-hex Cloudflare Account ID literal must not exist in ingestion/config.ts'
  )
})

test('wrangler.jsonc does not embed plaintext secrets in vars or anywhere in config', () => {
  const wranglerPath = path.resolve(process.cwd(), 'wrangler.jsonc')
  const raw = fs.readFileSync(wranglerPath, 'utf8')
  const sanitized = raw.replace(/\/\/.*$/gm, '')
  const parsed = JSON.parse(sanitized) as { vars?: Record<string, unknown>; account_id?: string }

  const forbiddenVars = [
    'CRON_SECRET',
    'BETTER_AUTH_SECRET',
    'GOOGLE_CLIENT_SECRET',
    'CLOUDFLARE_API_TOKEN',
  ]

  for (const key of forbiddenVars) {
    assert.equal(
      Boolean(parsed.vars && Object.prototype.hasOwnProperty.call(parsed.vars, key)),
      false,
      `wrangler.jsonc vars must never embed ${key}`
    )
    assert.equal(
      raw.includes(key),
      false,
      `wrangler.jsonc must not embed plaintext secret key ${key}`
    )
  }

  assert.equal(parsed.account_id, undefined, 'wrangler.jsonc must not hardcode account_id')
})
