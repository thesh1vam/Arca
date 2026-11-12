/**
 * Knowledge Base Taxonomy (Phase 3)
 *
 * Canonical system-design topic and domain taxonomy for Arca V1.
 * Provides structured classification to guide RAG retrieval across
 * architecture synthesis, component explanations, trade-off reasoning,
 * reliability assessments, and Q&A.
 */

import type { TaxonomyTopic } from './types'

/**
 * Curated list of foundational system-design topics for Arca V1.
 */
export const ARCA_TAXONOMY_TOPICS: readonly TaxonomyTopic[] = [
  // ==========================================================================
  // 1. DISTRIBUTED SYSTEMS FUNDAMENTALS
  // ==========================================================================
  {
    id: 'consistent-hashing',
    domain: 'distributed-systems',
    name: 'Consistent Hashing & Virtual Nodes',
    description:
      'Distribution of keys across dynamic node rings minimizing reassignment during scaling, utilizing virtual nodes for uniform balance.',
    relevantComponentTypes: ['cache', 'database', 'gateway', 'load-balancer'],
    relevantProtocols: ['tcp', 'custom'],
    relevantRiskCategories: ['bottleneck', 'scalability'],
  },
  {
    id: 'leaderless-replication',
    domain: 'distributed-systems',
    name: 'Leaderless Replication & Quorum Consensus',
    description:
      'Decentralized read/write quorums (R + W > N) with sloppy quorums, hinted handoff, and anti-entropy background repair.',
    relevantComponentTypes: ['database', 'storage'],
    relevantRiskCategories: ['consistency', 'failure-mode', 'data-loss'],
  },
  {
    id: 'leader-follower-replication',
    domain: 'distributed-systems',
    name: 'Leader-Follower Replication & Failover',
    description:
      'Single-leader or primary-replica topologies with asynchronous or semi-synchronous replication, failover orchestration, and replication lag handling.',
    relevantComponentTypes: ['database'],
    relevantProtocols: ['sql', 'tcp'],
    relevantRiskCategories: ['single-point-of-failure', 'latency', 'consistency'],
  },
  {
    id: 'consensus-raft-paxos',
    domain: 'distributed-systems',
    name: 'Distributed Consensus (Raft & Paxos)',
    description:
      'State-machine replication, leader election rounds, quorum log append operations, and split-brain prevention.',
    relevantComponentTypes: ['service', 'database'],
    relevantProtocols: ['grpc', 'tcp'],
    relevantRiskCategories: ['single-point-of-failure', 'latency'],
  },
  {
    id: 'cap-pacelc-tradeoffs',
    domain: 'distributed-systems',
    name: 'CAP & PACELC Trade-off Dynamics',
    description:
      'Formal trade-offs between consistency, availability, partition tolerance, and latency under normal operation and partitions.',
    relevantComponentTypes: ['database', 'cache', 'storage'],
    relevantRiskCategories: ['consistency', 'latency', 'failure-mode'],
  },

  // ==========================================================================
  // 2. STORAGE & DATABASES
  // ==========================================================================
  {
    id: 'relational-acid',
    domain: 'storage-databases',
    name: 'Relational Databases & ACID Guarantees',
    description:
      'B-Tree indexed relational models, strict serializable/read-committed transaction isolation, Write-Ahead Logging (WAL), and referential integrity.',
    relevantComponentTypes: ['database'],
    relevantProtocols: ['sql'],
    relevantRiskCategories: ['bottleneck', 'scalability', 'single-point-of-failure'],
  },
  {
    id: 'lsm-trees-nosql',
    domain: 'storage-databases',
    name: 'LSM-Trees & Append-Only Storage',
    description:
      'High-throughput write optimization via Memtables, Commit Logs, SSTables, Bloom filters, and background compaction tiers.',
    relevantComponentTypes: ['database', 'storage'],
    relevantRiskCategories: ['latency', 'bottleneck'],
  },
  {
    id: 'database-sharding',
    domain: 'storage-databases',
    name: 'Horizontal Database Sharding',
    description:
      'Partitioning database datasets across independent nodes by shard keys, addressing cross-shard queries and re-sharding migrations.',
    relevantComponentTypes: ['database', 'storage'],
    relevantRiskCategories: ['bottleneck', 'scalability', 'consistency'],
  },
  {
    id: 'cqrs-event-sourcing',
    domain: 'storage-databases',
    name: 'CQRS & Event Sourcing',
    description:
      'Separation of command write paths from query read representations using immutable event streams and asynchronous projection rebuilds.',
    relevantComponentTypes: ['service', 'database', 'event-stream'],
    relevantRiskCategories: ['consistency', 'latency'],
  },

  // ==========================================================================
  // 3. CACHING & MEMORY TIERS
  // ==========================================================================
  {
    id: 'caching-strategies',
    domain: 'caching',
    name: 'Caching Strategies (Cache-Aside & Write-Through)',
    description:
      'Application-tier cache-aside, write-through, write-behind, and refresh-ahead patterns for read and write acceleration.',
    relevantComponentTypes: ['cache', 'service', 'database'],
    relevantProtocols: ['redis', 'tcp'],
    relevantRiskCategories: ['consistency', 'latency'],
  },
  {
    id: 'cache-stampede-eviction',
    domain: 'caching',
    name: 'Cache Eviction, Invalidation & Stampede Mitigation',
    description:
      'LRU/LFU cache eviction policies, proactive TTL jitter, probabilistic early recomputation (XFetch), and mutex locking to stop thundering herds.',
    relevantComponentTypes: ['cache', 'cdn'],
    relevantProtocols: ['redis'],
    relevantRiskCategories: ['bottleneck', 'failure-mode', 'latency'],
  },

  // ==========================================================================
  // 4. NETWORKING, GATEWAYS & COMMUNICATION
  // ==========================================================================
  {
    id: 'api-gateway-patterns',
    domain: 'networking-communication',
    name: 'API Gateway Routing, Auth & Aggregation',
    description:
      'Edge ingress boundary managing reverse proxying, TLS termination, token verification, rate limiting, and request fan-out aggregation.',
    relevantComponentTypes: ['gateway', 'load-balancer'],
    relevantProtocols: ['https', 'http', 'grpc', 'websocket'],
    relevantRiskCategories: ['single-point-of-failure', 'bottleneck', 'security'],
  },
  {
    id: 'load-balancing-algorithms',
    domain: 'networking-communication',
    name: 'Layer 4/7 Load Balancing & Health Probing',
    description:
      'Traffic distribution via Round-Robin, Least Connections, IP Hash, and active health checks with graceful target draining.',
    relevantComponentTypes: ['load-balancer', 'gateway'],
    relevantProtocols: ['https', 'tcp', 'udp'],
    relevantRiskCategories: ['single-point-of-failure', 'bottleneck'],
  },
  {
    id: 'rpc-vs-rest-protocols',
    domain: 'networking-communication',
    name: 'Inter-Service Communication (gRPC vs REST)',
    description:
      'Synchronous RPC transport tradeoffs comparing HTTP/JSON REST contracts with compact binary serialization via gRPC/Protobuf over HTTP/2.',
    relevantComponentTypes: ['service', 'client', 'gateway'],
    relevantProtocols: ['grpc', 'https', 'http'],
    relevantRiskCategories: ['latency', 'bottleneck'],
  },

  // ==========================================================================
  // 5. EVENT-DRIVEN ARCHITECTURE & MESSAGING
  // ==========================================================================
  {
    id: 'message-queues-competing-consumers',
    domain: 'event-driven-messaging',
    name: 'Message Queues & Competing Consumers',
    description:
      'Point-to-point asynchronous buffering, worker pool scaling, Dead-Letter Queues (DLQ), and retry backoff mechanics.',
    relevantComponentTypes: ['queue', 'worker', 'service'],
    relevantProtocols: ['amqp', 'tcp'],
    relevantRiskCategories: ['bottleneck', 'failure-mode'],
  },
  {
    id: 'event-streaming-log',
    domain: 'event-driven-messaging',
    name: 'Distributed Commit Logs & Event Streams',
    description:
      'Append-only partitioned event logs (Kafka/Redpanda style) with consumer groups, offset management, and time-travel replayability.',
    relevantComponentTypes: ['event-stream', 'worker', 'service'],
    relevantProtocols: ['kafka', 'tcp'],
    relevantRiskCategories: ['scalability', 'bottleneck', 'data-loss'],
  },

  // ==========================================================================
  // 6. RELIABILITY & RESILIENCE
  // ==========================================================================
  {
    id: 'circuit-breakers-fallbacks',
    domain: 'reliability-resilience',
    name: 'Circuit Breakers, Bulkheads & Graceful Fallbacks',
    description:
      'Protection against cascading failures via closed/open/half-open circuit breakers, process pool isolation, and degraded static responses.',
    relevantComponentTypes: ['service', 'gateway'],
    relevantRiskCategories: ['failure-mode', 'single-point-of-failure'],
  },
  {
    id: 'rate-limiting-throttling',
    domain: 'reliability-resilience',
    name: 'Distributed Rate Limiting & Token Buckets',
    description:
      'Abuse prevention and tier quotas utilizing Token Bucket, Leaky Bucket, and sliding window log algorithms over distributed key-value stores.',
    relevantComponentTypes: ['gateway', 'cache'],
    relevantProtocols: ['redis', 'https'],
    relevantRiskCategories: ['bottleneck', 'security'],
  },
  {
    id: 'idempotency-deduplication',
    domain: 'reliability-resilience',
    name: 'Idempotency Keys & Request Deduplication',
    description:
      'Ensuring exact-once execution semantics across network retries using unique idempotency tokens, atomic status locks, and result caching.',
    relevantComponentTypes: ['service', 'database', 'queue'],
    relevantRiskCategories: ['data-loss', 'failure-mode', 'consistency'],
  },

  // ==========================================================================
  // 7. SCALABILITY & EDGE ACCELERATION
  // ==========================================================================
  {
    id: 'stateless-service-scaling',
    domain: 'scalability-patterns',
    name: 'Stateless Service Tier & Horizontal Autoscaling',
    description:
      'Decoupled compute scaling where session data and state are externalized to distributed caches and primary storage.',
    relevantComponentTypes: ['service', 'worker'],
    relevantRiskCategories: ['scalability', 'bottleneck'],
  },
  {
    id: 'cdn-edge-acceleration',
    domain: 'scalability-patterns',
    name: 'CDN Edge Caching & Anycast Routing',
    description:
      'Global low-latency content distribution, Anycast BGP routing, and origin shield clustering for high-throughput static and dynamic workloads.',
    relevantComponentTypes: ['cdn', 'gateway'],
    relevantProtocols: ['https'],
    relevantRiskCategories: ['latency', 'bottleneck'],
  },

  // ==========================================================================
  // 8. SECURITY & IDENTITY
  // ==========================================================================
  {
    id: 'auth-oauth-tokens',
    domain: 'security-identity',
    name: 'OAuth 2.0, OpenID Connect & Token Architectures',
    description:
      'Identity verification, delegated authorization, PKCE flows, asymmetric JWT signature validation, and refresh token rotation mechanics.',
    relevantComponentTypes: ['gateway', 'service', 'client'],
    relevantProtocols: ['https'],
    relevantRiskCategories: ['security', 'single-point-of-failure'],
  },
  {
    id: 'rbac-secrets-encryption',
    domain: 'security-identity',
    name: 'Role-Based Access Control & Service Security',
    description:
      'Least privilege authorization enforcement, centralized secrets management, mutual TLS (mTLS) transport security, and machine identities.',
    relevantComponentTypes: ['service', 'gateway', 'database'],
    relevantProtocols: ['https', 'tcp'],
    relevantRiskCategories: ['security', 'data-loss'],
  },

  // ==========================================================================
  // 9. OBSERVABILITY & OPERATIONS
  // ==========================================================================
  {
    id: 'distributed-tracing-context',
    domain: 'observability-operations',
    name: 'Distributed Tracing & Context Propagation',
    description:
      'End-to-end request tracing using W3C Trace Context headers, span hierarchy causality, trace context injection/extraction, and sampling strategies.',
    relevantComponentTypes: ['gateway', 'service', 'worker'],
    relevantProtocols: ['https', 'grpc'],
    relevantRiskCategories: ['latency', 'failure-mode'],
  },
  {
    id: 'metrics-slos-observability',
    domain: 'observability-operations',
    name: 'Metrics, Structured Logs, SLIs & Error Budgets',
    description:
      'Unified telemetry schemas, correlation IDs linking logs to traces, latency percentile histograms, SLI/SLO measurement, and error budgets.',
    relevantComponentTypes: ['service', 'worker', 'gateway'],
    relevantRiskCategories: ['failure-mode', 'bottleneck'],
  },
]

/**
 * Topic index lookup by slug.
 */
export const ARCA_TAXONOMY_MAP: Readonly<Record<string, TaxonomyTopic>> =
  Object.fromEntries(ARCA_TAXONOMY_TOPICS.map((topic) => [topic.id, topic]))
