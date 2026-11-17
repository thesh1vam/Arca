/**
 * Arca Evaluation Corpus Fixture (Phase 10.1)
 *
 * Implements a deterministic, zero-network corpus retriever fixture for offline
 * evaluation and reproducible baseline testing.
 *
 * Grounded in the 16 verified chunks parsed from ARCA_APPROVED_SEEDS.
 * Provides an exact vocabulary TF-IDF embedding provider mapped to 768 dimensions
 * so that cosine similarity accurately ranks term-relevant literature without
 * network requests, Cloudflare credentials, or external model dependencies.
 */

import { parseSourceDocument } from '../ingestion/parser.ts'
import { chunkDocument, CANONICAL_CHUNK_OPTIONS } from '../ingestion/chunker.ts'
import { ARCA_APPROVED_SEEDS } from '../ingestion/seeds.ts'
import type { IngestionChunk, RawSourceInput } from '../ingestion/types.ts'

/**
 * Internal generator building bounded chunks from raw seed inputs deterministically.
 */
function generateChunksForSeeds(seeds: readonly RawSourceInput[]): IngestionChunk[] {
  const chunks: IngestionChunk[] = []
  for (const seed of seeds) {
    const doc = parseSourceDocument(seed)
    const docChunks = chunkDocument(doc, CANONICAL_CHUNK_OPTIONS)
    chunks.push(...docChunks)
  }
  return chunks
}

/**
 * Baseline source IDs grounding the 16-chunk evaluation dataset fixture.
 */
export const BASELINE_CORPUS_SOURCE_IDS = new Set<string>([
  'src-amazon-dynamo-2007',
  'src-raft-consensus-2014',
  'src-apache-kafka-design-docs',
  'src-ddia-kleppmann-2017',
])

/**
 * Builds the verified 16 chunks from the baseline ARCA_APPROVED_SEEDS.
 * Strictly restricted to the 4 baseline sources in BASELINE_CORPUS_SOURCE_IDS.
 */
export function getVerifiedCorpusChunks(): readonly IngestionChunk[] {
  const baselineSeeds = ARCA_APPROVED_SEEDS.filter((s) => BASELINE_CORPUS_SOURCE_IDS.has(s.sourceId))
  return generateChunksForSeeds(baselineSeeds)
}

/**
 * Builds all 40 chunks from all 10 ARCA_APPROVED_SEEDS (baseline + expanded).
 * Opt-in helper for expanded evaluation and corpus testing across all approved sources.
 */
export function getExpandedCorpusChunks(): readonly IngestionChunk[] {
  return generateChunksForSeeds(ARCA_APPROVED_SEEDS)
}
import type { EmbeddingProvider } from '../ingestion/embeddings.ts'
import { MockChunkHydrationProvider } from '../retrieval/hydration.ts'
import { MockVectorSearchProvider } from '../retrieval/vector-search.ts'
import { SemanticRetriever } from '../retrieval/retriever.ts'
import type { CitationSourceType } from '../domain/citation.ts'

const STOP_WORDS = new Set([
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'am', 'an', 'and', 'any', 'are', 'aren',
  'as', 'at', 'be', 'because', 'been', 'before', 'being', 'below', 'between', 'both', 'but', 'by',
  'can', 'could', 'did', 'do', 'does', 'doing', 'down', 'during', 'each', 'few', 'for', 'from',
  'further', 'had', 'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'herself', 'him', 'himself',
  'his', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its', 'itself', 'just', 'me', 'more', 'most',
  'my', 'myself', 'no', 'nor', 'not', 'now', 'of', 'off', 'on', 'once', 'only', 'or', 'other', 'our',
  'ours', 'ourselves', 'out', 'over', 'own', 'same', 'she', 'should', 'so', 'some', 'such', 'than',
  'that', 'the', 'their', 'theirs', 'them', 'themselves', 'then', 'there', 'these', 'they', 'this',
  'those', 'through', 'to', 'too', 'under', 'until', 'up', 'very', 'was', 'we', 'were', 'what',
  'when', 'where', 'which', 'while', 'who', 'whom', 'why', 'will', 'with', 'would', 'you', 'your',
  'difference', 'using', 'used', 'use', 'across',
])

/**
 * Extracts normalized tokens from technical text, stripping punctuation and stop words.
 */
export function tokenizeTechnicalText(text: string): readonly string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length > 2 && !STOP_WORDS.has(w))
}

/**
 * Deterministic Semantic Embedding Provider using exact corpus vocabulary and TF-IDF weights.
 * Maps technical vocabulary to 768-dimensional normalized unit vectors with zero hash collisions.
 */
export class DeterministicCorpusEmbeddingProvider implements EmbeddingProvider {
  readonly modelId = 'deterministic-corpus-tf-idf-768'
  readonly dimensions = 768
  private readonly vocab = new Map<string, number>()
  private readonly idfMap = new Map<string, number>()

  constructor(corpusChunks: readonly IngestionChunk[]) {
    this.buildVocabulary(corpusChunks)
  }

  private buildVocabulary(chunks: readonly IngestionChunk[]): void {
    const docFreq = new Map<string, number>()
    const totalDocs = Math.max(1, chunks.length)

    for (const chunk of chunks) {
      const fullText = `${chunk.sectionTitle ?? ''} ${chunk.sectionHierarchy.join(' ')} ${chunk.topics.join(' ')} ${chunk.content}`
      const tokens = new Set(tokenizeTechnicalText(fullText))
      for (const t of tokens) {
        if (!this.vocab.has(t) && this.vocab.size < this.dimensions) {
          this.vocab.set(t, this.vocab.size)
        }
        docFreq.set(t, (docFreq.get(t) ?? 0) + 1)
      }
    }

    for (const [token, freq] of docFreq.entries()) {
      // Standard smooth inverse document frequency
      const idf = Math.log(1 + totalDocs / freq)
      this.idfMap.set(token, idf)
    }
  }

  async generateEmbeddings(texts: readonly string[]): Promise<readonly number[][]> {
    return texts.map((text) => this.embedText(text))
  }

  embedText(text: string): number[] {
    const vector = new Array<number>(this.dimensions).fill(0)
    const tokens = tokenizeTechnicalText(text)
    if (tokens.length === 0) {
      return vector
    }

    // Compute token term frequencies
    const tfMap = new Map<string, number>()
    for (const t of tokens) {
      tfMap.set(t, (tfMap.get(t) ?? 0) + 1)
    }

    // Accumulate weighted vocabulary coordinates
    for (const [token, count] of tfMap.entries()) {
      const idx = this.vocab.get(token)
      if (idx !== undefined) {
        const tf = 1 + Math.log(count)
        const idf = this.idfMap.get(token) ?? 1.0
        vector[idx] = tf * idf
      }
    }

    // L2 Normalize to unit vector
    let norm = 0
    for (let i = 0; i < this.dimensions; i++) {
      const val = vector[i] ?? 0
      norm += val * val
    }

    if (norm > 0) {
      const length = Math.sqrt(norm)
      for (let i = 0; i < this.dimensions; i++) {
        vector[i] = Math.round(((vector[i] ?? 0) / length) * 100000) / 100000
      }
    }

    return vector
  }
}


/**
 * Creates an in-memory SemanticRetriever seeded with the 16 verified corpus chunks
 * using the deterministic TF-IDF embedding provider.
 * Guarantees zero network calls and full reproducibility.
 */
export function createDeterministicCorpusRetriever(): {
  readonly retriever: SemanticRetriever
  readonly chunks: readonly IngestionChunk[]
  readonly embeddingProvider: DeterministicCorpusEmbeddingProvider
  readonly vectorSearchProvider: MockVectorSearchProvider
  readonly hydrationProvider: MockChunkHydrationProvider
} {
  const chunks = getVerifiedCorpusChunks()
  const embeddingProvider = new DeterministicCorpusEmbeddingProvider(chunks)
  const vectorSearchProvider = new MockVectorSearchProvider()
  const hydrationProvider = new MockChunkHydrationProvider()

  // Seed vector search and hydration records
  for (const chunk of chunks) {
    const chunkFullText = `${chunk.sectionTitle ?? ''} ${chunk.sectionHierarchy.join(' ')} ${chunk.topics.join(' ')} ${chunk.content}`
    const vector = embeddingProvider.embedText(chunkFullText)

    vectorSearchProvider.registerRecord(chunk.chunkId, vector, {
      sourceId: chunk.sourceId,
      documentId: chunk.documentId,
    })

    hydrationProvider.registerChunk({
      chunkId: chunk.chunkId,
      documentId: chunk.documentId,
      sourceId: chunk.sourceId,
      sourceTitle: chunk.sectionHierarchy[0] ?? chunk.sourceId,
      canonicalUrl: 'https://example.com/literature/' + chunk.sourceId,
      publisher: 'Arca Technical Literature Catalogue',
      sourceType: 'paper' as CitationSourceType,
      sectionTitle: chunk.sectionTitle,
      sectionHierarchy: chunk.sectionHierarchy,
      topics: chunk.topics,
      content: chunk.content,
      contentHash: chunk.contentHash,
      charCount: chunk.charCount,
      tokenCount: chunk.tokenCount,
    })
  }

  const retriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })

  return {
    retriever,
    chunks,
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  }
}
