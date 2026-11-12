/**
 * Curated Knowledge Source Catalogue (Phase 3)
 *
 * Traceable inventory of authoritative system-design literature, papers,
 * architectural guides, and official engineering case studies for Arca V1.
 *
 * NOTE: All sources in this initial catalogue have status 'proposed'.
 * Content retrieval, text extraction, and vector verification will take place
 * under the Phase 4 ingestion pipeline.
 */

import type { KnowledgeSource } from './types'

/**
 * Curated catalogue of authoritative knowledge sources.
 */
export const ARCA_KNOWLEDGE_CATALOGUE: readonly KnowledgeSource[] = [
  // ==========================================================================
  // LANDMARK DISTRIBUTED SYSTEMS PAPERS
  // ==========================================================================
  {
    id: 'src-amazon-dynamo-2007',
    title: "Dynamo: Amazon's Highly Available Key-value Store",
    canonicalUrl: 'https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf',
    publisher: 'Amazon / ACM SOSP',
    sourceType: 'paper',
    authors: [
      'Giuseppe DeCandia',
      'Deniz Hastorun',
      'Madan Jampani',
      'G Kakulapati',
      'Alex Lakshman',
      'Alex Pilchin',
      'Swaminathan Sivasubramanian',
      'Peter Vosshall',
      'Werner Vogels',
    ],
    publicationYear: 2007,
    topics: ['consistent-hashing', 'leaderless-replication', 'cap-pacelc-tradeoffs'],
    relevantTechnologies: ['Amazon Dynamo', 'Cassandra', 'ScyllaDB'],
    status: 'proposed',
    licensingTier: 'open-access',
    attribution: {
      citationText: 'DeCandia et al., "Dynamo: Amazon\'s Highly Available Key-value Store", SOSP 2007.',
      copyrightHolder: 'ACM / Amazon',
      allowExcerptQuotation: true,
    },
    summary:
      'Seminal paper on highly available, partitioned key-value storage combining consistent hashing with virtual nodes, vector clocks, quorum reads/writes, and hinted handoff.',
    keyArchitecturalPrinciples: [
      'Eventual consistency for always-writable shopping carts',
      'Decentralized peer-to-peer ring membership via gossip',
      'Configurable quorum parameters (N, R, W) trading off latency and consistency',
    ],
  },
  {
    id: 'src-google-gfs-2003',
    title: 'The Google File System',
    canonicalUrl: 'https://research.google/pubs/the-google-file-system/',
    publisher: 'Google Research / ACM SOSP',
    sourceType: 'paper',
    authors: ['Sanjay Ghemawat', 'Howard Gobioff', 'Shun-Tak Leung'],
    publicationYear: 2003,
    topics: ['leader-follower-replication', 'lsm-trees-nosql'],
    relevantTechnologies: ['Google File System (GFS)', 'Hadoop HDFS'],
    status: 'proposed',
    licensingTier: 'open-access',
    attribution: {
      citationText: 'Ghemawat et al., "The Google File System", SOSP 2003.',
      copyrightHolder: 'ACM / Google',
      allowExcerptQuotation: true,
    },
    summary:
      'Design of a scalable distributed file system for large distributed data-intensive applications running on commodity hardware.',
    keyArchitecturalPrinciples: [
      'Single master coordinating metadata while chunkservers handle direct streaming data IO',
      'Optimization for large append-only streaming writes over random overwrites',
      'Separation of control flow from data transport flow to maximize network pipe utilization',
    ],
  },
  {
    id: 'src-raft-consensus-2014',
    title: 'In Search of an Understandable Consensus Algorithm (Extended Version)',
    canonicalUrl: 'https://raft.github.io/raft.pdf',
    publisher: 'Stanford University / USENIX ATC',
    sourceType: 'paper',
    authors: ['Diego Ongaro', 'John Ousterhout'],
    publicationYear: 2014,
    topics: ['consensus-raft-paxos', 'leader-follower-replication'],
    relevantTechnologies: ['etcd', 'Consul', 'TiKV', 'CockroachDB'],
    status: 'proposed',
    licensingTier: 'open-access',
    attribution: {
      citationText: 'Ongaro & Ousterhout, "In Search of an Understandable Consensus Algorithm", USENIX ATC 2014.',
      copyrightHolder: 'USENIX / Stanford',
      allowExcerptQuotation: true,
    },
    summary:
      'Practical consensus algorithm designed for state machine replication with clear decomposition into leader election, log replication, and safety.',
    keyArchitecturalPrinciples: [
      'Strong leader role concentrating decisions and client request dispatch',
      'Randomized election timers preventing vote splits in distributed groups',
      'Log matching invariants ensuring committed entries remain immutable across terms',
    ],
  },
  {
    id: 'src-google-spanner-2012',
    title: "Spanner: Google's Globally-Distributed Database",
    canonicalUrl: 'https://research.google/pubs/spanner-googles-globally-distributed-database/',
    publisher: 'Google Research / USENIX OSDI',
    sourceType: 'paper',
    authors: [
      'James C. Corbett',
      'Jeffrey Dean',
      'Michael Epstein',
      'Andrew Fikes',
      'Christopher Frost',
      'J. J. Furman',
      'Sanjay Ghemawat',
      'Andrey Gubarev',
      'Christopher Heiser',
      'Peter Hochschild',
      'Wilson Hsieh',
      'Sebastian Kanthak',
      'Eugene Kogan',
      'Hongyi Li',
      'Alexander Moshchuk',
      'David Nagle',
      'Sean Quinlan',
      'Rajesh Rao',
      'Lindsay Rolig',
      'Yasushi Saito',
      'Michal Szymaniak',
      'Christopher Taylor',
      'Ruth Wang',
      'Dale Woodford',
    ],
    publicationYear: 2012,
    topics: ['relational-acid', 'consensus-raft-paxos', 'database-sharding'],
    relevantTechnologies: ['Google Cloud Spanner', 'CockroachDB', 'YugabyteDB'],
    status: 'proposed',
    licensingTier: 'open-access',
    attribution: {
      citationText: 'Corbett et al., "Spanner: Google\'s Globally-Distributed Database", USENIX OSDI 2012.',
      copyrightHolder: 'USENIX / Google',
      allowExcerptQuotation: true,
    },
    summary:
      'First globally-distributed database providing external consistency for multi-region distributed transactions using TrueTime GPS/atomic clock hardware synchronization.',
    keyArchitecturalPrinciples: [
      'Strict serializability at global scale without centralized lock managers',
      'Paxos replication groups per shard with two-phase locking for cross-shard commit',
      'TrueTime bounded uncertainty intervals allowing lock-free snapshot isolation reads',
    ],
  },

  // ==========================================================================
  // FOUNDATIONAL TECHNICAL REFERENCE LITERATURE
  // ==========================================================================
  {
    id: 'src-ddia-kleppmann-2017',
    title: 'Designing Data-Intensive Applications: The Big Ideas Behind Reliable, Scalable, and Maintainable Systems',
    canonicalUrl: 'https://dataintensive.net/',
    publisher: "O'Reilly Media",
    sourceType: 'book',
    authors: ['Martin Kleppmann'],
    publicationYear: 2017,
    topics: [
      'leaderless-replication',
      'leader-follower-replication',
      'consistent-hashing',
      'relational-acid',
      'lsm-trees-nosql',
      'database-sharding',
      'caching-strategies',
      'event-streaming-log',
      'cqrs-event-sourcing',
      'rpc-vs-rest-protocols',
    ],
    relevantTechnologies: ['PostgreSQL', 'Redis', 'Kafka', 'Cassandra', 'Elasticsearch'],
    status: 'proposed',
    licensingTier: 'fair-use-excerpt-only',
    attribution: {
      citationText: 'Kleppmann, Martin. "Designing Data-Intensive Applications", O\'Reilly Media, 2017.',
      copyrightHolder: 'Martin Kleppmann / O\'Reilly Media',
      allowExcerptQuotation: true,
      licenseNotice: 'All rights reserved by copyright holder. Citations limited to short transformative educational excerpts.',
    },
    summary:
      'The definitive architectural reference text covering reliable storage, replication, partitioning, distributed transactions, and stream processing.',
    keyArchitecturalPrinciples: [
      'Storage engine tradeoffs between read-optimized B-trees and write-optimized LSM-trees',
      'Anatomy of distributed consensus and failure detection in asynchronous networks',
      'Dual-write race condition hazards and the necessity of log-based change data capture (CDC)',
    ],
  },
  {
    id: 'src-google-sre-book-2016',
    title: 'Site Reliability Engineering: How Google Runs Production Systems',
    canonicalUrl: 'https://sre.google/sre-book/table-of-contents/',
    publisher: "Google / O'Reilly Media",
    sourceType: 'book',
    authors: ['Betsy Beyer', 'Chris Jones', 'Jennifer Petoff', 'Niall Richard Murphy'],
    publicationYear: 2016,
    topics: [
      'circuit-breakers-fallbacks',
      'rate-limiting-throttling',
      'load-balancing-algorithms',
      'stateless-service-scaling',
    ],
    relevantTechnologies: ['Envoy', 'Borg', 'Stubby / gRPC'],
    status: 'proposed',
    licensingTier: 'public-documentation',
    attribution: {
      citationText: 'Beyer et al., "Site Reliability Engineering", Google & O\'Reilly Media, 2016.',
      copyrightHolder: 'Google Inc.',
      allowExcerptQuotation: true,
    },
    summary:
      'Google\'s foundational operational engineering principles for building, scaling, and maintaining massively resilient distributed infrastructure.',
    keyArchitecturalPrinciples: [
      'Managing cascading failures with exponential backoff and jittered retries',
      'Client-side throttling and graceful shedding of non-critical RPC traffic',
      'Handling cross-datacenter load balancing with smooth subsetting and healthy target pools',
    ],
  },

  // ==========================================================================
  // OFFICIAL ENGINEERING ARCHITECTURE & PROTOCOL DOCUMENTATION
  // ==========================================================================
  {
    id: 'src-aws-well-architected-reliability',
    title: 'AWS Well-Architected Framework: Reliability Pillar',
    canonicalUrl: 'https://docs.aws.amazon.com/wellarchitected/latest/reliability-pillar/welcome.html',
    publisher: 'Amazon Web Services',
    sourceType: 'documentation',
    publicationYear: 2024,
    topics: [
      'circuit-breakers-fallbacks',
      'stateless-service-scaling',
      'database-sharding',
      'idempotency-deduplication',
    ],
    relevantTechnologies: ['AWS DynamoDB', 'AWS SQS', 'AWS Lambda', 'AWS CloudFront'],
    status: 'proposed',
    licensingTier: 'public-documentation',
    attribution: {
      citationText: 'AWS Documentation: "Reliability Pillar - AWS Well-Architected Framework", Amazon Web Services, 2024.',
      copyrightHolder: 'Amazon Web Services, Inc.',
      allowExcerptQuotation: true,
    },
    summary:
      'Official architectural guidance on designing distributed workloads that prevent, mitigate, and quickly recover from failures.',
    keyArchitecturalPrinciples: [
      'Fault isolation zones through cells and independent blast-radius boundaries',
      'Idempotent APIs to allow safe automatic client retries without side-effects',
      'Loose coupling via asynchronous message queues absorbing peak write bursts',
    ],
  },
  {
    id: 'src-cloudflare-reference-architecture-cdn',
    title: 'Cloudflare Reference Architecture: Multi-Vendor Edge Delivery & Global Caching',
    canonicalUrl: 'https://developers.cloudflare.com/reference-architecture/',
    publisher: 'Cloudflare',
    sourceType: 'documentation',
    publicationYear: 2024,
    topics: ['cdn-edge-acceleration', 'api-gateway-patterns', 'rate-limiting-throttling'],
    relevantTechnologies: ['Cloudflare Workers', 'Cloudflare CDN', 'Anycast'],
    status: 'proposed',
    licensingTier: 'public-documentation',
    attribution: {
      citationText: 'Cloudflare Documentation: "Cloudflare Reference Architecture", Cloudflare, 2024.',
      copyrightHolder: 'Cloudflare, Inc.',
      allowExcerptQuotation: true,
    },
    summary:
      'Edge architecture guide for multi-region acceleration, Anycast traffic routing, origin shield caching, and distributed edge rate limiting.',
    keyArchitecturalPrinciples: [
      'Edge termination of TLS and TCP handshakes close to clients',
      'Origin shielding to consolidate cache misses and prevent database thrashing',
      'Programmable edge compute executing authorization before hitting core infrastructure',
    ],
  },
  {
    id: 'src-apache-kafka-design-docs',
    title: 'Apache Kafka Design & Architecture Documentation',
    canonicalUrl: 'https://kafka.apache.org/documentation/#design',
    publisher: 'Apache Software Foundation',
    sourceType: 'documentation',
    publicationYear: 2024,
    topics: ['event-streaming-log', 'message-queues-competing-consumers'],
    relevantTechnologies: ['Apache Kafka', 'KRaft', 'Zookeeper'],
    status: 'proposed',
    licensingTier: 'public-documentation',
    attribution: {
      citationText: 'Apache Kafka Project: "Kafka Design Documentation", Apache Software Foundation, 2024.',
      copyrightHolder: 'Apache Software Foundation',
      allowExcerptQuotation: true,
    },
    summary:
      'Official documentation on the architectural design of distributed append-only commit logs, pagecache utilization, zero-copy transfers, and partition replication.',
    keyArchitecturalPrinciples: [
      'Zero-copy network transfers via OS pagecache sendfile system calls',
      'Partitioning as the core unit of parallel consumer group processing',
      'Decoupling message production from consumption through persistent immutable logs',
    ],
  },
  {
    id: 'src-redis-caching-reference',
    title: 'Redis Architecture & Client-Side Caching Reference',
    canonicalUrl: 'https://redis.io/docs/latest/develop/reference/client-side-caching/',
    publisher: 'Redis Ltd',
    sourceType: 'documentation',
    publicationYear: 2024,
    topics: ['caching-strategies', 'cache-stampede-eviction', 'consistent-hashing'],
    relevantTechnologies: ['Redis', 'Redis Cluster', 'Memcached'],
    status: 'proposed',
    licensingTier: 'public-documentation',
    attribution: {
      citationText: 'Redis Documentation: "Client-side caching in Redis", "Redis Cluster Specification", and "Key eviction", Redis Ltd, 2024.',
      copyrightHolder: 'Redis Ltd',
      allowExcerptQuotation: true,
    },
    summary:
      'Official documentation on distributed caching patterns, RESP3/RESP2 client-side caching invalidation, Cluster hash slot partitioning (16,384 slots), and sampled LRU/LFU memory eviction algorithms.',
    keyArchitecturalPrinciples: [
      'Two-tier caching utilizing local process memory synchronized via Redis RESP3 push or RESP2 pub/sub invalidation tracking',
      'Probabilistic early expiration and distributed mutex locking to eliminate cache stampedes on hot keys',
      'Cluster slot hashing (16,384 slots) distributing keys across masters with sampled memory eviction',
    ],
  },

  // ==========================================================================
  // HIGH-SIGNAL ENGINEERING CASE STUDIES
  // ==========================================================================
  {
    id: 'src-netflix-fault-tolerance-hystrix',
    title: 'Fault Tolerance in a High Volume, Distributed System',
    canonicalUrl: 'https://netflixtechblog.com/fault-tolerance-in-a-high-volume-distributed-system-91ecd4dd4e3b',
    publisher: 'Netflix Technology Blog',
    sourceType: 'case-study',
    authors: ['Ben Christensen'],
    publicationYear: 2012,
    topics: ['circuit-breakers-fallbacks', 'stateless-service-scaling'],
    relevantTechnologies: ['Netflix Hystrix / Resilience4j', 'Eureka', 'Zuul'],
    status: 'proposed',
    licensingTier: 'public-documentation',
    attribution: {
      citationText: 'Christensen, Ben. "Fault Tolerance in a High Volume, Distributed System", Netflix TechBlog, 2012.',
      copyrightHolder: 'Netflix, Inc.',
      allowExcerptQuotation: true,
    },
    summary:
      'Case study on handling latency spikes and partial dependency failures across hundreds of microservices using thread pools, semaphores, and circuit breakers.',
    keyArchitecturalPrinciples: [
      'Isolate failure domains using bulkhead thread pools per remote service',
      'Trip circuit breakers when error rate crosses thresholds to allow downstream recovery',
      'Provide fallback responses (cached or static) rather than propagating exceptions to end users',
    ],
  },
  {
    id: 'src-uber-docstore-architecture',
    title: "Docstore: Designing Uber's Next-Gen Distributed Datastore",
    canonicalUrl: 'https://www.uber.com/blog/uber-docstore-architecture/',
    publisher: 'Uber Engineering',
    sourceType: 'case-study',
    authors: ['Uber Engineering Team'],
    publicationYear: 2022,
    topics: ['database-sharding', 'lsm-trees-nosql', 'consistent-hashing'],
    relevantTechnologies: ['Uber Docstore', 'MySQL InnoDB', 'M3DB'],
    status: 'proposed',
    licensingTier: 'public-documentation',
    attribution: {
      citationText: 'Uber Engineering, "Docstore: Designing Uber\'s Next-Gen Distributed Datastore", Uber Blog, 2022.',
      copyrightHolder: 'Uber Technologies, Inc.',
      allowExcerptQuotation: true,
    },
    summary:
      'Engineering case study detailing how Uber built a high-throughput, horizontally partitioned document store atop sharded MySQL clusters with materialized query engines.',
    keyArchitecturalPrinciples: [
      'Layered architecture separating stateless query planning from stateful storage engines',
      'Partition keys dictating co-located partition locality to preserve atomic partition writes',
      'Change data capture (CDC) tailing transaction logs to keep auxiliary search indexes in sync',
    ],
  },
  {
    id: 'src-discord-billions-messages',
    title: 'How Discord Stores Billions of Messages',
    canonicalUrl: 'https://discord.com/blog/how-discord-stores-billions-of-messages',
    publisher: 'Discord Engineering Blog',
    sourceType: 'case-study',
    authors: ['Mark Smith'],
    publicationYear: 2017,
    topics: ['lsm-trees-nosql', 'caching-strategies', 'database-sharding'],
    relevantTechnologies: ['Apache Cassandra', 'ScyllaDB', 'Rust', 'Elixir'],
    status: 'proposed',
    licensingTier: 'public-documentation',
    attribution: {
      citationText: 'Smith, Mark. "How Discord Stores Billions of Messages", Discord Engineering Blog, 2017.',
      copyrightHolder: 'Discord Inc.',
      allowExcerptQuotation: true,
    },
    summary:
      'Evolution from MongoDB to Apache Cassandra and ScyllaDB to store billions of chat messages with consistent low latency and write throughput.',
    keyArchitecturalPrinciples: [
      'Partitioning by bucketed time window and channel ID to enforce bounded partition sizes',
      'Avoiding read-before-write updates by designing append-only immutable message storage',
      'In-memory read caches absorbing rapid successive message queries in active channels',
    ],
  },

  // ==========================================================================
  // SECURITY & IDENTITY
  // ==========================================================================
  {
    id: 'src-oauth2-oidc-security-architecture',
    title: 'OAuth 2.0, OpenID Connect & Modern Application Security Architecture',
    canonicalUrl: 'https://datatracker.ietf.org/doc/html/rfc6749',
    publisher: 'IETF / OpenID Foundation',
    sourceType: 'documentation',
    publicationYear: 2024,
    topics: ['auth-oauth-tokens', 'rbac-secrets-encryption', 'api-gateway-patterns'],
    relevantTechnologies: ['OAuth 2.0', 'OpenID Connect', 'JWT', 'mTLS', 'HashiCorp Vault'],
    status: 'proposed',
    licensingTier: 'public-documentation',
    attribution: {
      citationText: 'IETF & OpenID Foundation: RFC 6749 (OAuth 2.0), RFC 7636 (PKCE), RFC 7519 (JWT), RFC 7515 (JWS), RFC 7516 (JWE), RFC 7517 (JWK), RFC 7662 (Introspection), RFC 8705 (mTLS), RFC 8725 (JWT BCP), RFC 9449 (DPoP), RFC 9700 (OAuth 2.0 Security BCP), OpenID Connect Core 1.0, 2012-2024.',
      copyrightHolder: 'IETF Trust / OpenID Foundation',
      allowExcerptQuotation: true,
    },
    summary:
      'Authoritative standards governing OAuth 2.0 authorization delegation, OpenID Connect Core 1.0 authentication, RFC 7519/7515/7516/7517/8725 cryptographic token security, RFC 7636 PKCE, RFC 9700 refresh-token protection (rotation and RFC 8705/9449 sender-constraining), and replay detection.',
    keyArchitecturalPrinciples: [
      'Separation of identity authentication (OIDC ID tokens) from authorization delegation (OAuth 2.0 access tokens)',
      'Stateless asymmetric token verification via public JWKS endpoints with short lifespans and RFC 9700 refresh token rotation',
      'Least privilege access control enforcing fine-grained scopes, role-based boundaries, and mutual TLS (mTLS) service identities',
    ],
  },

  // ==========================================================================
  // OBSERVABILITY & OPERATIONS
  // ==========================================================================
  {
    id: 'src-opentelemetry-observability-architecture',
    title: 'OpenTelemetry Architecture & Observability Specifications',
    canonicalUrl: 'https://opentelemetry.io/docs/specs/otel/overview/',
    publisher: 'Cloud Native Computing Foundation (CNCF)',
    sourceType: 'documentation',
    publicationYear: 2024,
    topics: ['distributed-tracing-context', 'metrics-slos-observability', 'api-gateway-patterns'],
    relevantTechnologies: ['OpenTelemetry', 'W3C Trace Context', 'Prometheus', 'Jaeger'],
    status: 'proposed',
    licensingTier: 'permissive-license',
    attribution: {
      citationText: 'Cloud Native Computing Foundation (CNCF): "OpenTelemetry Specification", 2024; supplemented with Site Reliability Engineering (SRE) operational concepts (Beyer et al., Google SRE, 2016).',
      copyrightHolder: 'Cloud Native Computing Foundation (CNCF)',
      licenseNotice: 'Apache License 2.0',
      allowExcerptQuotation: true,
    },
    summary:
      'CNCF standard unifying distributed tracing, W3C Trace Context propagation, metrics, and structured logs, supplemented by Google SRE principles for Service Level Indicators (SLIs), Service Level Objectives (SLOs), and Error Budgets.',
    keyArchitecturalPrinciples: [
      'W3C traceparent context injection and extraction preserving causality across asynchronous distributed services',
      'Unified correlation linking distributed trace IDs directly to structured machine-readable log events and latency histograms',
      'Decoupled telemetry ingestion pipelines utilizing out-of-process OpenTelemetry Collectors with head/tail sampling strategies',
    ],
  },
]

/**
 * Catalogue lookup map by source ID.
 */
export const ARCA_KNOWLEDGE_MAP: Readonly<Record<string, KnowledgeSource>> =
  Object.fromEntries(ARCA_KNOWLEDGE_CATALOGUE.map((src) => [src.id, src]))
