/**
 * Arca Ingestion Document Parser & Normalizer (Phase 4)
 *
 * Extracts hierarchical sections from Markdown, HTML, and text sources.
 * Preserves heading hierarchies (e.g. ["Chapter 5", "Replication", "Quorums"]),
 * code blocks, and technical terms while normalizing whitespace and paragraph boundaries.
 */

import { createHash } from 'node:crypto'
import { ARCA_KNOWLEDGE_MAP } from '../knowledge/catalogue.ts'
import type { ParsedDocument, ParsedSection, RawSourceInput } from './types.ts'

/**
 * Computes SHA-256 hash of a string.
 */
export function computeSha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

/**
 * Parses raw document input into a structured ParsedDocument with heading hierarchies.
 */
export function parseSourceDocument(input: RawSourceInput): ParsedDocument {
  const source = ARCA_KNOWLEDGE_MAP[input.sourceId]
  if (!source) {
    throw new Error(`Cannot parse document: unknown source ID "${input.sourceId}".`)
  }

  const rawText = input.content.trim()
  if (!rawText) {
    throw new Error(`Cannot parse document: content for source "${input.sourceId}" is empty.`)
  }

  const format = input.format ?? detectFormat(rawText)
  const normalizedText = normalizeRawText(rawText, format)

  if (!normalizedText.trim()) {
    throw new Error(`Normalization produced empty content for source "${input.sourceId}".`)
  }

  const sections = extractSections(normalizedText, source.title)
  const contentHash = computeSha256(normalizedText)
  const documentId = `doc-${source.id.replace(/^src-/, '')}`
  if (/:/.test(documentId) || /:/.test(source.id)) {
    throw new Error(
      `Invalid source ID '${source.id}': source IDs and document IDs must not contain colons.`
    )
  }

  return {
    documentId,
    sourceId: source.id,
    title: input.title ?? source.title,
    canonicalUrl: input.canonicalUrl ?? source.canonicalUrl,
    publisher: source.publisher,
    sourceType: source.sourceType,
    topics: source.topics,
    licensingTier: source.licensingTier,
    sections,
    rawContent: normalizedText,
    contentHash,
  }
}

/**
 * Infers document format from text signature.
 */
export function detectFormat(content: string): 'markdown' | 'html' | 'text' {
  const sample = content.slice(0, 1000).toLowerCase()
  if (sample.includes('<!doctype html') || sample.includes('<html') || sample.includes('<body')) {
    return 'html'
  }
  if (/#+\s+\w+/.test(sample) || /```[\s\S]*?```/.test(sample)) {
    return 'markdown'
  }
  return 'markdown'
}

/**
 * Normalizes text while preserving code blocks and meaningful punctuation.
 */
export function normalizeRawText(text: string, format: 'markdown' | 'html' | 'text'): string {
  let content = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')

  if (format === 'html') {
    content = stripHtmlBoilerplate(content)
  }

  // Preserve code blocks during whitespace normalization
  const codeBlocks: string[] = []
  content = content.replace(/```[\s\S]*?```/g, (match) => {
    codeBlocks.push(match)
    return `__CODE_BLOCK_${codeBlocks.length - 1}__`
  })

  // Normalize multiple blank lines (max 2 consecutive newlines)
  content = content.replace(/[ \t]+/g, ' ')
  content = content.replace(/\n{3,}/g, '\n\n')

  // Restore code blocks
  content = content.replace(/__CODE_BLOCK_(\d+)__/g, (_, indexStr) => {
    const idx = Number.parseInt(indexStr, 10)
    return codeBlocks[idx] ?? ''
  })

  return content.trim()
}

/**
 * Strips HTML boilerplate and extracts content with headings intact.
 */
function stripHtmlBoilerplate(html: string): string {
  // Remove script and style tags completely
  let text = html.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
  text = text.replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
  text = text.replace(/<nav\b[^<]*(?:(?!<\/nav>)<[^<]*)*<\/nav>/gi, '')
  text = text.replace(/<header\b[^<]*(?:(?!<\/header>)<[^<]*)*<\/header>/gi, '')
  text = text.replace(/<footer\b[^<]*(?:(?!<\/footer>)<[^<]*)*<\/footer>/gi, '')

  // Convert headings to Markdown equivalents
  text = text.replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, '\n\n# $1\n\n')
  text = text.replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, '\n\n## $1\n\n')
  text = text.replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, '\n\n### $1\n\n')
  text = text.replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, '\n\n#### $1\n\n')

  // Convert paragraph and break tags
  text = text.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, '\n\n$1\n\n')
  text = text.replace(/<br\s*\/?>/gi, '\n')

  // Strip remaining HTML tags
  text = text.replace(/<[^>]+>/g, ' ')

  // Unescape basic HTML entities
  text = text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')

  return text
}

/**
 * Extracts sections from Markdown text, maintaining hierarchical breadcrumbs.
 */
export function extractSections(markdown: string, documentTitle: string): ParsedSection[] {
  const lines = markdown.split('\n')
  const sections: ParsedSection[] = []

  interface HeadingBreadcrumb {
    readonly level: number
    readonly title: string
  }

  const breadcrumbs: HeadingBreadcrumb[] = [{ level: 0, title: documentTitle }]
  let currentHeading = 'Overview'
  let currentLevel = 1
  let currentLines: string[] = []
  let inCodeBlock = false

  function flushCurrentSection(): void {
    const text = currentLines.join('\n').trim()
    if (text) {
      sections.push({
        heading: currentHeading,
        hierarchy: breadcrumbs.map((b) => b.title),
        level: currentLevel,
        content: text,
      })
    }
    currentLines = []
  }

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      inCodeBlock = !inCodeBlock
      currentLines.push(line)
      continue
    }

    if (!inCodeBlock) {
      const headingMatch = line.match(/^(#{1,6})\s+(.+)$/)
      if (headingMatch && headingMatch[1] && headingMatch[2]) {
        flushCurrentSection()

        const level = headingMatch[1].length
        const headingText = headingMatch[2].trim().replace(/\s+#+$/, '')

        // Unwind hierarchy stack to parent level
        while (breadcrumbs.length > 1) {
          const last = breadcrumbs[breadcrumbs.length - 1]
          if (last && last.level >= level) {
            breadcrumbs.pop()
          } else {
            break
          }
        }

        breadcrumbs.push({ level, title: headingText })
        currentHeading = headingText
        currentLevel = level
        continue
      }
    }

    currentLines.push(line)
  }

  flushCurrentSection()

  // If document had no headings at all, return full content under document title
  if (sections.length === 0 && markdown.trim()) {
    sections.push({
      heading: documentTitle,
      hierarchy: [documentTitle],
      level: 1,
      content: markdown.trim(),
    })
  }

  return sections
}
