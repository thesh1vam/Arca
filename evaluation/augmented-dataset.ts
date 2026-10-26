/**
 * Arca Augmented Evaluation Dataset (Phase 10.2)
 *
 * Extends the Phase 10.1 canonical dataset (40 queries) with 10 challenging queries:
 * - 5 Natural Paraphrases (eval-p01 to eval-p05): Rephrase technical questions using varied conceptual
 *   language without verbatim lexical overlap, testing semantic generalization.
 * - 5 Hard Distractors (eval-d01 to eval-d05): Target closely adjacent distributed systems concepts
 *   (e.g., Spanner TrueTime, Cassandra Phi Accrual, Raft Joint Consensus, Kafka EOS 2PC, PostgreSQL WAL)
 *   that share architectural terminology with the 16 corpus chunks but are absent from the literature.
 *
 * Total Queries in Verified Live Evaluation: 50
 * - Answerable: 40 (35 canonical + 5 natural paraphrases)
 * - Unanswerable: 10 (5 canonical + 5 hard distractors)
 *
 * In addition, 8 proposed hardening queries (eval-p06..eval-p10, eval-d06..eval-d08) are documented
 * below as source-grounded candidates for subsequent retrieval hardening experiments.
 */

import { ARCA_EVALUATION_QUERIES } from './dataset.ts'
import type { EvalDataset, EvalQuery } from './types.ts'

export const ARCA_AUGMENTED_QUERIES: readonly EvalQuery[] = [
  ...ARCA_EVALUATION_QUERIES,

  // ============================================================================
  // NATURAL PARAPHRASES (5 Queries) - Semantic generalization without verbatim overlap
  // ============================================================================
  {
    id: 'eval-p01',
    query: 'How does distributed ring placement route keys without shuffling the entire dataset when nodes join or leave?',
    category: 'partitioning',
    intent: 'factual',
    targetDomain: 'key-value-stores',
    expectedChunkIds: ['chk-amazon-dynamo-2007-partitioning-consistent-hashing-2e362466'],
    isUnanswerable: false,
    rationale:
      'Dynamo consistent hashing details MD5 ring partitioning, token allocation, and minimal key migration upon node changes, without relying on the verbatim phrase "consistent hashing".',
  },
  {
    id: 'eval-p02',
    query: 'What distinct operational states can a cluster participant cycle between during consensus leadership shifts?',
    category: 'consensus',
    intent: 'factual',
    targetDomain: 'consensus',
    expectedChunkIds: ['chk-raft-consensus-2014-state-transitions-server-roles-29e96af6'],
    isUnanswerable: false,
    rationale:
      'Raft server roles chunk describes follower, candidate, and leader states and transition triggers without repeating the verbatim title phrase.',
  },
  {
    id: 'eval-p03',
    query: 'How do replica nodes verify that a prospective leader possesses all committed historical entries before granting approval?',
    category: 'consensus',
    intent: 'factual',
    targetDomain: 'consensus',
    expectedChunkIds: ['chk-raft-consensus-2014-log-replication-safety-invarian-e651e9ae'],
    isUnanswerable: false,
    rationale:
      'Raft log replication safety invariant covers voting restrictions based on log term and index completeness before casting votes.',
  },
  {
    id: 'eval-p04',
    query: 'Why do in-place page update storage engines suffer under heavy write traffic compared to append-only structures?',
    category: 'storage',
    intent: 'design_tradeoff',
    targetDomain: 'storage-engines',
    expectedChunkIds: ['chk-ddia-kleppmann-2017-storage-engines-b-trees-vs-lsm--bcdacfa3'],
    isUnanswerable: false,
    rationale:
      'DDIA storage engines chunk contrasts random page overwrite write amplification in B-Trees against sequential append-only SSTable/LSM-Tree logs.',
  },
  {
    id: 'eval-p05',
    query: 'How can an operating system stream disk blocks directly to network sockets without crossing into user-space memory buffers?',
    category: 'caching_networking',
    intent: 'factual',
    targetDomain: 'event-streaming',
    expectedChunkIds: ['chk-apache-kafka-design--zero-copy-network-transfer-pag-726572ca'],
    isUnanswerable: false,
    rationale:
      'Kafka zero-copy chunk details the sendfile system call, DMA data path, and eliminating intermediate user-space buffer copies.',
  },

  // ============================================================================
  // HARD DISTRACTORS (5 Queries) - Closely related concepts absent from the curated corpus
  // ============================================================================
  {
    id: 'eval-d01',
    query: 'How does Google Spanner utilize atomic TrueTime hardware clocks to enforce external consistency in multi-region transactions?',
    category: 'unanswerable',
    intent: 'unanswerable',
    targetDomain: 'out-of-domain',
    expectedChunkIds: [],
    isUnanswerable: true,
    ambiguityNotes: 'TrueTime atomic clocks and external consistency are absent from the 4 curated landmark documents.',
    rationale:
      'Hard distractor testing that the retriever rejects Google Spanner TrueTime questions despite dense semantic proximity to distributed consistency.',
  },
  {
    id: 'eval-d02',
    query: 'How does the Cassandra cluster gossip system calculate phi accrual failure detector thresholds under fluctuating network latencies?',
    category: 'unanswerable',
    intent: 'unanswerable',
    targetDomain: 'out-of-domain',
    expectedChunkIds: [],
    isUnanswerable: true,
    ambiguityNotes: 'Phi accrual failure detection is absent; Dynamo seed covers gossip membership but not Hayashibara phi accrual math.',
    rationale:
      'Hard distractor testing whether the retriever incorrectly associates Cassandra phi accrual with Dynamo gossip membership.',
  },
  {
    id: 'eval-d03',
    query: 'How does Raft execute two-phase joint consensus configuration changes when adding or removing multiple servers simultaneously?',
    category: 'unanswerable',
    intent: 'unanswerable',
    targetDomain: 'out-of-domain',
    expectedChunkIds: [],
    isUnanswerable: true,
    ambiguityNotes: 'Raft joint consensus (C_old,new) cluster membership reconfiguration is not included in the 4 approved Raft chunks in seeds.ts.',
    rationale:
      'Hard distractor verifying whether advanced Raft joint consensus configuration queries are rejected or wrongly matched to leader election.',
  },
  {
    id: 'eval-d04',
    query: 'How does Kafka implement transactional message delivery and idempotent producers using a two-phase commit coordinator?',
    category: 'unanswerable',
    intent: 'unanswerable',
    targetDomain: 'out-of-domain',
    expectedChunkIds: [],
    isUnanswerable: true,
    ambiguityNotes: 'Kafka transactional coordinators and Exactly-Once Semantics (EOS) are omitted from the design excerpt chunks.',
    rationale:
      'Hard distractor testing rejection of Kafka transactional 2PC questions that share terminology with Kafka log partitioning.',
  },
  {
    id: 'eval-d05',
    query: 'How does PostgreSQL manage WAL checkpointing and buffer cache dirty page flushing to bound crash recovery replay duration?',
    category: 'unanswerable',
    intent: 'unanswerable',
    targetDomain: 'out-of-domain',
    expectedChunkIds: [],
    isUnanswerable: true,
    ambiguityNotes: 'Relational WAL checkpointing algorithms are absent from the DDIA educational excerpt in seeds.ts.',
    rationale:
      'Hard distractor verifying that the retriever does not match relational WAL recovery queries against commit logs or storage engines.',
  },
] as const

/**
 * Proposed Hardening Queries (Phase 10.2.3 Extension)
 * Documented candidate queries for subsequent retrieval calibration experiments.
 */
export const ARCA_PROPOSED_HARDENING_QUERIES: readonly EvalQuery[] = [
  {
    id: 'eval-p06',
    query: 'How do decentralized replicas detect when two concurrent updates have conflicting branch histories?',
    category: 'replication',
    intent: 'factual',
    targetDomain: 'key-value-stores',
    expectedChunkIds: ['chk-amazon-dynamo-2007-versioning-vector-clocks-6f4e6293'],
    isUnanswerable: false,
    rationale:
      'Dynamo versioning and vector clocks chunk details detecting concurrent update branches and surfacing divergent siblings to clients for reconciliation.',
  },
  {
    id: 'eval-p07',
    query: 'How can a distributed store accept writes when preferred replica nodes are unreachable, and how are updates routed home later?',
    category: 'replication',
    intent: 'design_tradeoff',
    targetDomain: 'key-value-stores',
    expectedChunkIds: ['chk-amazon-dynamo-2007-sloppy-quorums-hinted-handoff-26af30d1'],
    isUnanswerable: false,
    rationale:
      'Dynamo sloppy quorums and hinted handoff chunk details routing writes to alternate nodes during network partitions and forwarding updates back once primary recovers.',
  },
  {
    id: 'eval-p08',
    query: 'How do distributed state machines prevent split votes when multiple nodes simultaneously attempt to seize leadership?',
    category: 'consensus',
    intent: 'factual',
    targetDomain: 'consensus',
    expectedChunkIds: ['chk-raft-consensus-2014-leader-election-mechanics-66bf9a1d'],
    isUnanswerable: false,
    rationale:
      'Raft leader election mechanics chunk details randomized election timeouts ensuring split votes are rare and quickly resolved.',
  },
  {
    id: 'eval-p09',
    query: 'How do event brokers divide message streams to allow horizontal scale across separate workers while maintaining sequence within each stream?',
    category: 'messaging',
    intent: 'factual',
    targetDomain: 'event-streaming',
    expectedChunkIds: ['chk-apache-kafka-design--log-partitioning-parallelism-5d788d7d'],
    isUnanswerable: false,
    rationale:
      'Kafka log partitioning chunk details dividing topics into partitions to enable parallel processing by competing consumers while guaranteeing sequential message order per partition.',
  },
  {
    id: 'eval-p10',
    query: 'Why does separating write mutation logs from read-optimized query views solve performance bottlenecks in data-intensive systems?',
    category: 'architecture_patterns',
    intent: 'design_tradeoff',
    targetDomain: 'event-driven-architecture',
    expectedChunkIds: ['chk-ddia-kleppmann-2017-cqrs-event-sourcing-patterns-747d2476'],
    isUnanswerable: false,
    rationale:
      'DDIA CQRS & Event Sourcing chunk details separating write mutation commands from read queries and rebuilding denormalized query views via stream processors.',
  },
  {
    id: 'eval-d06',
    query: 'How does the Chandy-Lamport algorithm record consistent global state across distributed processes using marker messages without stopping execution?',
    category: 'unanswerable',
    intent: 'unanswerable',
    targetDomain: 'out-of-domain',
    expectedChunkIds: [],
    isUnanswerable: true,
    ambiguityNotes: 'Chandy-Lamport distributed snapshotting algorithm is absent from the 4 curated landmark documents.',
    rationale:
      'Hard distractor testing whether distributed checkpointing questions are mistakenly retrieved against state machine consensus or commit log chunks.',
  },
  {
    id: 'eval-d07',
    query: 'How does Raft implement snapshotting and state machine log compaction to reclaim disk space without blocking ongoing client proposals?',
    category: 'unanswerable',
    intent: 'unanswerable',
    targetDomain: 'out-of-domain',
    expectedChunkIds: [],
    isUnanswerable: true,
    ambiguityNotes: 'Raft log compaction and InstallSnapshot RPC are omitted from the 4 curated Raft chunks in seeds.ts.',
    rationale:
      'Hard distractor testing whether advanced Raft snapshotting questions mistakenly match Raft log replication chunks.',
  },
  {
    id: 'eval-d08',
    query: 'How does latch crabbing synchronize concurrent index page traversals and splits in multi-threaded B-Tree implementations?',
    category: 'unanswerable',
    intent: 'unanswerable',
    targetDomain: 'out-of-domain',
    expectedChunkIds: [],
    isUnanswerable: true,
    ambiguityNotes: 'Concurrency control algorithms (latch crabbing) for B-Tree pages are absent from the short DDIA educational excerpt in seeds.ts.',
    rationale:
      'Hard distractor testing whether internal B-Tree latch synchronization questions match DDIA storage engines.',
  },
] as const

export const ARCA_AUGMENTED_EVALUATION_DATASET: EvalDataset = {
  name: 'arca-rag-evaluation-dataset-v2-augmented',
  version: '2.0.0',
  description:
    'Augmented 50-query evaluation dataset for Arca RAG retrieval pipeline: 35 canonical queries, 5 natural paraphrases, 5 canonical unanswerable queries, and 5 hard conceptual distractors.',
  corpusSummary: {
    documentsCount: 4,
    chunksCount: 16,
    chunkIds: [
      'chk-amazon-dynamo-2007-system-core-architecture-92bca666',
      'chk-amazon-dynamo-2007-partitioning-consistent-hashing-2e362466',
      'chk-amazon-dynamo-2007-replication-quorum-consensus-66745b7a',
      'chk-amazon-dynamo-2007-sloppy-quorums-hinted-handoff-26af30d1',
      'chk-amazon-dynamo-2007-versioning-vector-clocks-6f4e6293',
      'chk-raft-consensus-2014-consensus-decomposition-the-raf-cff4822f',
      'chk-raft-consensus-2014-state-transitions-server-roles-29e96af6',
      'chk-raft-consensus-2014-leader-election-mechanics-66bf9a1d',
      'chk-raft-consensus-2014-log-replication-safety-invarian-e651e9ae',
      'chk-apache-kafka-design--distributed-commit-log-event-s-d4c6092c',
      'chk-apache-kafka-design--log-partitioning-parallelism-5d788d7d',
      'chk-apache-kafka-design--zero-copy-network-transfer-pag-726572ca',
      'chk-apache-kafka-design--consumer-groups-offset-managem-6c11e856',
      'chk-ddia-kleppmann-2017-storage-engines-b-trees-vs-lsm--bcdacfa3',
      'chk-ddia-kleppmann-2017-rpc-vs-rest-protocols-3581f50e',
      'chk-ddia-kleppmann-2017-cqrs-event-sourcing-patterns-747d2476',
    ],
  },
  queries: ARCA_AUGMENTED_QUERIES,
}
