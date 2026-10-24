/**
 * Arca Evaluation Dataset (Phase 10.1)
 *
 * Grounded benchmark dataset containing 40 queries across the 16 verified chunks
 * in the Arca knowledge corpus (Amazon Dynamo 2007, Raft 2014, Apache Kafka, DDIA 2017).
 *
 * Query composition:
 * - Total Queries: 40
 * - Answerable Queries: 35
 * - Unanswerable / Out-of-Domain Queries: 5
 * - Factual Queries: 25
 * - Design Trade-Off Queries: 10
 * - Multi-label queries included where questions span multiple architectural concepts.
 */

import type { EvalDataset, EvalQuery } from './types.ts'

export const VERIFIED_CORPUS_CHUNK_IDS: readonly string[] = [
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
] as const

export const ARCA_EVALUATION_QUERIES: readonly EvalQuery[] = [
  // ============================================================================
  // 1. PARTITIONING (5 Queries)
  // ============================================================================
  {
    id: 'eval-01',
    query: 'How does consistent hashing distribute keys and handle node failures without rehashing all data?',
    category: 'partitioning',
    intent: 'factual',
    targetDomain: 'key-value-stores',
    expectedChunkIds: ['chk-amazon-dynamo-2007-partitioning-consistent-hashing-2e362466'],
    isUnanswerable: false,
    rationale:
      'Dynamo consistent hashing details MD5 ring partitioning, token allocation, and minimal key migration upon node changes.',
  },
  {
    id: 'eval-02',
    query: 'What distributed systems problems do virtual nodes or tokens solve on a hash ring?',
    category: 'partitioning',
    intent: 'factual',
    targetDomain: 'key-value-stores',
    expectedChunkIds: ['chk-amazon-dynamo-2007-partitioning-consistent-hashing-2e362466'],
    isUnanswerable: false,
    rationale:
      'Directly answers the three problems solved by virtual nodes: heterogeneity, uniform distribution, and balanced join/leave load.',
  },
  {
    id: 'eval-03',
    query: 'How does Kafka partition topics and use message keys to preserve sequential order?',
    category: 'partitioning',
    intent: 'factual',
    targetDomain: 'event-streaming',
    expectedChunkIds: ['chk-apache-kafka-design--log-partitioning-parallelism-5d788d7d'],
    isUnanswerable: false,
    rationale:
      'Kafka log partitioning chunk explains partition assignment via hash(customerId) % numPartitions and strict intra-partition order.',
  },
  {
    id: 'eval-04',
    query: 'How do Kafka partitions act as the unit of parallelism for competing consumers?',
    category: 'partitioning',
    intent: 'design_tradeoff',
    targetDomain: 'event-streaming',
    expectedChunkIds: [
      'chk-apache-kafka-design--log-partitioning-parallelism-5d788d7d',
      'chk-apache-kafka-design--consumer-groups-offset-managem-6c11e856',
    ],
    isUnanswerable: false,
    rationale:
      'Consumer groups map partitions to distinct consumers, establishing the partition as the unit of parallel consumption.',
  },
  {
    id: 'eval-05',
    query: 'Comparing data partitioning strategies: consistent hashing ring vs monotonic partitioned commit logs',
    category: 'partitioning',
    intent: 'design_tradeoff',
    targetDomain: 'distributed-data',
    expectedChunkIds: [
      'chk-amazon-dynamo-2007-partitioning-consistent-hashing-2e362466',
      'chk-apache-kafka-design--log-partitioning-parallelism-5d788d7d',
    ],
    isUnanswerable: false,
    rationale:
      'Cross-cutting design comparison between hash-ring token partitioning (Dynamo) and ordered append-log partitioning (Kafka).',
  },

  // ============================================================================
  // 2. REPLICATION & QUORUMS (7 Queries)
  // ============================================================================
  {
    id: 'eval-06',
    query: 'How does Dynamo configure tunable quorum consistency using N, R, and W parameters?',
    category: 'replication',
    intent: 'factual',
    targetDomain: 'key-value-stores',
    expectedChunkIds: ['chk-amazon-dynamo-2007-replication-quorum-consensus-66745b7a'],
    isUnanswerable: false,
    rationale:
      'Specifies replication factor N, minimum read responses R, and minimum write acknowledgments W.',
  },
  {
    id: 'eval-07',
    query: 'What condition guarantees that read sets intersect with write sets in a quorum-based store?',
    category: 'replication',
    intent: 'factual',
    targetDomain: 'key-value-stores',
    expectedChunkIds: ['chk-amazon-dynamo-2007-replication-quorum-consensus-66745b7a'],
    isUnanswerable: false,
    rationale:
      'States the quorum condition R + W > N ensuring read and write overlap.',
  },
  {
    id: 'eval-08',
    query: 'How do sloppy quorums maintain write availability during network partitions?',
    category: 'replication',
    intent: 'design_tradeoff',
    targetDomain: 'key-value-stores',
    expectedChunkIds: ['chk-amazon-dynamo-2007-sloppy-quorums-hinted-handoff-26af30d1'],
    isUnanswerable: false,
    rationale:
      'Explains sloppy quorums routing writes to alternate healthy nodes when preferred nodes are partitioned.',
  },
  {
    id: 'eval-09',
    query: 'What is hinted handoff and how does it deliver updates back after a node recovers?',
    category: 'replication',
    intent: 'factual',
    targetDomain: 'key-value-stores',
    expectedChunkIds: ['chk-amazon-dynamo-2007-sloppy-quorums-hinted-handoff-26af30d1'],
    isUnanswerable: false,
    rationale:
      'Explains hint metadata tagging and gossip-driven handoff back to the restored primary node.',
  },
  {
    id: 'eval-10',
    query: 'How do vector clocks represent concurrent versions and detect divergent branches in Dynamo?',
    category: 'replication',
    intent: 'factual',
    targetDomain: 'key-value-stores',
    expectedChunkIds: ['chk-amazon-dynamo-2007-versioning-vector-clocks-6f4e6293'],
    isUnanswerable: false,
    rationale:
      'Covers vector clock (node, counter) pairs and divergent branch generation during network partitions.',
  },
  {
    id: 'eval-11',
    query: 'Why does Dynamo surface sibling vector clock conflicts to the client application instead of resolving them silently?',
    category: 'replication',
    intent: 'design_tradeoff',
    targetDomain: 'key-value-stores',
    expectedChunkIds: ['chk-amazon-dynamo-2007-versioning-vector-clocks-6f4e6293'],
    isUnanswerable: false,
    rationale:
      'Discusses surfacing siblings for business-logic reconciliation (e.g. shopping cart merges) over automated last-write-wins data loss.',
  },
  {
    id: 'eval-12',
    query: 'How does Dynamo sacrifice ACID consistency under network partitions to guarantee always-writable shopping carts?',
    category: 'replication',
    intent: 'design_tradeoff',
    targetDomain: 'key-value-stores',
    expectedChunkIds: ['chk-amazon-dynamo-2007-system-core-architecture-92bca666'],
    isUnanswerable: false,
    rationale:
      'Dynamo core architecture chunk details sacrificing strong consistency for always-writable availability.',
  },

  // ============================================================================
  // 3. CONSENSUS (7 Queries)
  // ============================================================================
  {
    id: 'eval-13',
    query: 'How does Raft decompose the consensus problem into independent subproblems?',
    category: 'consensus',
    intent: 'factual',
    targetDomain: 'consensus',
    expectedChunkIds: ['chk-raft-consensus-2014-consensus-decomposition-the-raf-cff4822f'],
    isUnanswerable: false,
    rationale:
      'Raft consensus decomposition covers leader election, log replication, and safety subproblems.',
  },
  {
    id: 'eval-14',
    query: 'How many server failures can a Raft cluster of N nodes tolerate while remaining available?',
    category: 'consensus',
    intent: 'factual',
    targetDomain: 'consensus',
    expectedChunkIds: ['chk-raft-consensus-2014-consensus-decomposition-the-raf-cff4822f'],
    isUnanswerable: false,
    rationale:
      'Identifies the fault tolerance formula: tolerates up to (N - 1)/2 failures with odd node counts.',
  },
  {
    id: 'eval-15',
    query: 'What are the three mutually exclusive server roles and transitions in Raft?',
    category: 'consensus',
    intent: 'factual',
    targetDomain: 'consensus',
    expectedChunkIds: ['chk-raft-consensus-2014-state-transitions-server-roles-29e96af6'],
    isUnanswerable: false,
    rationale:
      'Details Leader, Follower, and Candidate states and discrete term numbers.',
  },
  {
    id: 'eval-16',
    query: 'How do randomized election timeouts in Raft prevent split-vote scenarios?',
    category: 'consensus',
    intent: 'design_tradeoff',
    targetDomain: 'consensus',
    expectedChunkIds: ['chk-raft-consensus-2014-leader-election-mechanics-66bf9a1d'],
    isUnanswerable: false,
    rationale:
      'Explains randomized timeouts (150ms-300ms) ensuring one candidate times out and wins a majority before others split.',
  },
  {
    id: 'eval-17',
    query: 'What causes a follower in Raft to increment its term and transition into candidate state?',
    category: 'consensus',
    intent: 'factual',
    targetDomain: 'consensus',
    expectedChunkIds: [
      'chk-raft-consensus-2014-leader-election-mechanics-66bf9a1d',
      'chk-raft-consensus-2014-state-transitions-server-roles-29e96af6',
    ],
    isUnanswerable: false,
    rationale:
      'Heartbeat timeout expiration without AppendEntries leads to term increment and transition to candidate role.',
  },
  {
    id: 'eval-18',
    query: 'How does Raft enforce the Election Safety Invariant when voters evaluate RequestVote RPCs?',
    category: 'consensus',
    intent: 'factual',
    targetDomain: 'consensus',
    expectedChunkIds: ['chk-raft-consensus-2014-log-replication-safety-invarian-e651e9ae'],
    isUnanswerable: false,
    rationale:
      'Voters reject candidates whose last log entry term and index are less up-to-date than the voter.',
  },
  {
    id: 'eval-19',
    query: 'When does a Raft leader consider a proposed log command committed to apply to state machines?',
    category: 'consensus',
    intent: 'factual',
    targetDomain: 'consensus',
    expectedChunkIds: ['chk-raft-consensus-2014-log-replication-safety-invarian-e651e9ae'],
    isUnanswerable: false,
    rationale:
      'A command is committed once replicated across a strict majority of follower nodes.',
  },

  // ============================================================================
  // 4. STORAGE ENGINES (5 Queries)
  // ============================================================================
  {
    id: 'eval-20',
    query: 'What is the architectural trade-off between B-Trees and LSM-Trees regarding write amplification and read latency?',
    category: 'storage',
    intent: 'design_tradeoff',
    targetDomain: 'storage-engines',
    expectedChunkIds: ['chk-ddia-kleppmann-2017-storage-engines-b-trees-vs-lsm--bcdacfa3'],
    isUnanswerable: false,
    rationale:
      'Examines B-Trees in-place updates vs LSM-Trees sequential append, Memtable buffering, and SSTable compaction.',
  },
  {
    id: 'eval-21',
    query: 'Why do traditional B-Trees suffer from write amplification under random write workloads?',
    category: 'storage',
    intent: 'factual',
    targetDomain: 'storage-engines',
    expectedChunkIds: ['chk-ddia-kleppmann-2017-storage-engines-b-trees-vs-lsm--bcdacfa3'],
    isUnanswerable: false,
    rationale:
      'WAL overhead and 4KB partial page rewrites cause write amplification during random modifications.',
  },
  {
    id: 'eval-22',
    query: 'How do Memtables and immutable SSTables optimize write throughput in LSM-Trees?',
    category: 'storage',
    intent: 'factual',
    targetDomain: 'storage-engines',
    expectedChunkIds: ['chk-ddia-kleppmann-2017-storage-engines-b-trees-vs-lsm--bcdacfa3'],
    isUnanswerable: false,
    rationale:
      'Buffering in an in-memory sorted Memtable with commit log appending, flushed sequentially to SSTables on disk.',
  },
  {
    id: 'eval-23',
    query: 'Why do LSM storage engines apply Bloom filters to SSTables?',
    category: 'storage',
    intent: 'factual',
    targetDomain: 'storage-engines',
    expectedChunkIds: ['chk-ddia-kleppmann-2017-storage-engines-b-trees-vs-lsm--bcdacfa3'],
    isUnanswerable: false,
    rationale:
      'Bloom filters prevent costly random disk seeks for keys absent from an SSTable segment.',
  },
  {
    id: 'eval-24',
    query: 'How do background compaction processes in LSM-Trees discard tombstones and superseded keys?',
    category: 'storage',
    intent: 'factual',
    targetDomain: 'storage-engines',
    expectedChunkIds: ['chk-ddia-kleppmann-2017-storage-engines-b-trees-vs-lsm--bcdacfa3'],
    isUnanswerable: false,
    rationale:
      'Merge-sort compaction reads multiple SSTables and writes merged outputs, pruning deleted tombstone markers.',
  },

  // ============================================================================
  // 5. MESSAGING & COMMIT LOGS (5 Queries)
  // ============================================================================
  {
    id: 'eval-25',
    query: 'How does an append-only commit log differ from traditional message brokers that delete consumed messages?',
    category: 'messaging',
    intent: 'design_tradeoff',
    targetDomain: 'event-streaming',
    expectedChunkIds: ['chk-apache-kafka-design--distributed-commit-log-event-s-d4c6092c'],
    isUnanswerable: false,
    rationale:
      'Kafka retains immutable sequential logs on disk, decoupling high-throughput producers from consumer groups.',
  },
  {
    id: 'eval-26',
    query: 'How do consumer groups track progress independently using sequential offsets?',
    category: 'messaging',
    intent: 'factual',
    targetDomain: 'event-streaming',
    expectedChunkIds: ['chk-apache-kafka-design--consumer-groups-offset-managem-6c11e856'],
    isUnanswerable: false,
    rationale:
      'Consumer groups maintain independent read offsets, decoupling reader velocities.',
  },
  {
    id: 'eval-27',
    query: 'Why is offset rewindability valuable for event reprocessing and analytics models?',
    category: 'messaging',
    intent: 'design_tradeoff',
    targetDomain: 'event-streaming',
    expectedChunkIds: ['chk-apache-kafka-design--consumer-groups-offset-managem-6c11e856'],
    isUnanswerable: false,
    rationale:
      'Enables historical stream reprocessing after bug fixes or training new machine learning models.',
  },
  {
    id: 'eval-28',
    query: 'How does Kafka guarantee message ordering within a single partition while scaling horizontally?',
    category: 'messaging',
    intent: 'factual',
    targetDomain: 'event-streaming',
    expectedChunkIds: ['chk-apache-kafka-design--log-partitioning-parallelism-5d788d7d'],
    isUnanswerable: false,
    rationale:
      'Guarantees strict monotonic order inside an individual partition, while horizontal scaling occurs across partitions.',
  },
  {
    id: 'eval-29',
    query: 'What role do monotonic integer offsets play in Kafka partition indexing?',
    category: 'messaging',
    intent: 'factual',
    targetDomain: 'event-streaming',
    expectedChunkIds: ['chk-apache-kafka-design--log-partitioning-parallelism-5d788d7d'],
    isUnanswerable: false,
    rationale:
      'Sequential monotonic integer offset acts as the deterministic address of each message in a partition.',
  },

  // ============================================================================
  // 6. CACHING, NETWORKING & PROTOCOLS (3 Queries)
  // ============================================================================
  {
    id: 'eval-30',
    query: 'Why does Kafka avoid maintaining in-memory cache structures in JVM heap memory?',
    category: 'caching_networking',
    intent: 'design_tradeoff',
    targetDomain: 'event-streaming',
    expectedChunkIds: ['chk-apache-kafka-design--zero-copy-network-transfer-pag-726572ca'],
    isUnanswerable: false,
    rationale:
      'Zero-copy design relies on OS pagecache, avoiding GC pauses and JVM heap duplication.',
  },
  {
    id: 'eval-31',
    query: 'How does the sendfile system call enable zero-copy network transfer from OS pagecache in Kafka?',
    category: 'caching_networking',
    intent: 'factual',
    targetDomain: 'event-streaming',
    expectedChunkIds: ['chk-apache-kafka-design--zero-copy-network-transfer-pag-726572ca'],
    isUnanswerable: false,
    rationale:
      'sendfile transfers data directly from pagecache into network socket buffer without copying to user-space.',
  },
  {
    id: 'eval-32',
    query: 'What are the CPU and payload serialization trade-offs between REST JSON and binary Protocol Buffers?',
    category: 'caching_networking',
    intent: 'design_tradeoff',
    targetDomain: 'networking-protocols',
    expectedChunkIds: ['chk-ddia-kleppmann-2017-rpc-vs-rest-protocols-3581f50e'],
    isUnanswerable: false,
    rationale:
      'Examines textual verbosity and CPU parsing overhead of JSON vs compact binary tag encoding of Protobuf.',
  },

  // ============================================================================
  // 7. ARCHITECTURE PATTERNS (3 Queries)
  // ============================================================================
  {
    id: 'eval-33',
    query: 'Why does CQRS separate mutating command models from read query models?',
    category: 'architecture_patterns',
    intent: 'design_tradeoff',
    targetDomain: 'event-driven-architecture',
    expectedChunkIds: ['chk-ddia-kleppmann-2017-cqrs-event-sourcing-patterns-747d2476'],
    isUnanswerable: false,
    rationale:
      'Explains disparate read vs write workloads where a single relational schema cannot satisfy both.',
  },
  {
    id: 'eval-34',
    query: 'How are asynchronous read projections rebuilt using stream processors in Event Sourcing?',
    category: 'architecture_patterns',
    intent: 'factual',
    targetDomain: 'event-driven-architecture',
    expectedChunkIds: ['chk-ddia-kleppmann-2017-cqrs-event-sourcing-patterns-747d2476'],
    isUnanswerable: false,
    rationale:
      'Describes consuming immutable event logs with stream processors to build denormalized query views.',
  },
  {
    id: 'eval-35',
    query: 'Combining Event Sourcing with an append-only distributed commit log for event-driven architectures',
    category: 'architecture_patterns',
    intent: 'design_tradeoff',
    targetDomain: 'event-driven-architecture',
    expectedChunkIds: [
      'chk-ddia-kleppmann-2017-cqrs-event-sourcing-patterns-747d2476',
      'chk-apache-kafka-design--distributed-commit-log-event-s-d4c6092c',
    ],
    isUnanswerable: false,
    rationale:
      'Cross-cutting design pairing DDIA CQRS/Event Sourcing with Kafka distributed append-only commit logs.',
  },

  // ============================================================================
  // 8. UNANSWERABLE / OUT-OF-DOMAIN / AMBIGUOUS (5 Queries)
  // ============================================================================
  {
    id: 'eval-36',
    query: 'How does the Paxos Synod algorithm assign proposal ballot numbers to avoid livelock?',
    category: 'unanswerable',
    intent: 'unanswerable',
    targetDomain: 'out-of-domain',
    expectedChunkIds: [],
    isUnanswerable: true,
    ambiguityNotes:
      'Paxos Synod multi-decree ballot numbering is not in the curated 4 landmark documents. Raft is the sole consensus literature.',
    rationale:
      'Intentionally negative query to measure false-positive retrieval rate on unindexed consensus literature.',
  },
  {
    id: 'eval-37',
    query: 'How does Twitter Snowflake generate 64-bit k-sorted unique IDs using machine IDs and sequence numbers?',
    category: 'unanswerable',
    intent: 'unanswerable',
    targetDomain: 'out-of-domain',
    expectedChunkIds: [],
    isUnanswerable: true,
    ambiguityNotes:
      'Snowflake 64-bit ID generation algorithms are absent from the approved seed documents.',
    rationale:
      'Tests that the retriever does not hallucinate false positive matches for distributed ID generators.',
  },
  {
    id: 'eval-38',
    query: 'How does Redis Cluster migrate hash slots across master nodes during live resharding?',
    category: 'unanswerable',
    intent: 'unanswerable',
    targetDomain: 'out-of-domain',
    expectedChunkIds: [],
    isUnanswerable: true,
    ambiguityNotes:
      'Redis Cluster 16384 slot migration is not in the approved seed documents (Dynamo MD5 consistent hashing is present).',
    rationale:
      'Discerning slot-based resharding (Redis) vs consistent hashing tokens (Dynamo). Must return zero relevant matches.',
  },
  {
    id: 'eval-39',
    query: 'What is the difference between Two-Phase Locking (2PL) and Two-Phase Commit (2PC) in distributed transactions?',
    category: 'unanswerable',
    intent: 'unanswerable',
    targetDomain: 'out-of-domain',
    expectedChunkIds: [],
    isUnanswerable: true,
    ambiguityNotes:
      'Two-Phase Commit distributed atomic commitment protocols are absent from the short DDIA educational excerpt.',
    rationale:
      'Tests whether the system avoids returning RPC or storage chunks for concurrency control and 2PC queries.',
  },
  {
    id: 'eval-40',
    query: 'How does Apollo Federation stitch GraphQL schemas across distributed subgraphs with @key directives?',
    category: 'unanswerable',
    intent: 'unanswerable',
    targetDomain: 'out-of-domain',
    expectedChunkIds: [],
    isUnanswerable: true,
    ambiguityNotes:
      'GraphQL schema federation and @key directives are not covered in the knowledge base.',
    rationale:
      'Tests out-of-domain query handling for modern API gateway / federation patterns.',
  },
] as const

/**
 * Complete machine-readable evaluation dataset.
 */
export const ARCA_EVALUATION_DATASET: EvalDataset = {
  name: 'arca-rag-evaluation-dataset-v1',
  version: '1.0.0',
  description:
    'Authoritative evaluation dataset for Arca RAG retrieval pipeline grounded in the 16 verified corpus chunks.',
  corpusSummary: {
    documentsCount: 4,
    chunksCount: 16,
    chunkIds: VERIFIED_CORPUS_CHUNK_IDS,
  },
  queries: ARCA_EVALUATION_QUERIES,
}
