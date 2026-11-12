/**
 * Arca Curated Ingestion Seed Documents (Phase 4)
 *
 * Provides approved, structured Markdown technical documents representing landmark
 * literature in ARCA_KNOWLEDGE_CATALOGUE. Enables safe offline ingestion without
 * arbitrary internet crawling or paywall scraping.
 *
 * Strictly adheres to licensing tiers in knowledge/quality-policy.md:
 * - Landmark papers: synthesized technical architecture specifications
 * - Open documentation: official design sections
 * - Books (DDIA): strictly transformative short educational excerpts under fair use
 */

import type { RawSourceInput } from './types.ts'

export const ARCA_APPROVED_SEEDS: readonly RawSourceInput[] = [
  // ==========================================================================
  // 1. AMAZON DYNAMO (src-amazon-dynamo-2007)
  // ==========================================================================
  {
    sourceId: 'src-amazon-dynamo-2007',
    format: 'markdown',
    title: "Dynamo: Amazon's Highly Available Key-value Store",
    canonicalUrl: 'https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf',
    content: `# Dynamo: Amazon's Highly Available Key-value Store

## System Core Architecture

Dynamo is a highly available distributed key-value storage system designed to scale across thousands of commodity servers. Dynamo sacrifices strong ACID consistency under network partitions to guarantee always-writable shopping cart availability. The system relies on a decentralized peer-to-peer ring architecture with no central coordinator or master node.

### Partitioning & Consistent Hashing

Dynamo uses consistent hashing to distribute keys across physical storage nodes. The output range of the MD5 hash function is treated as a fixed circular ring from 0 to 2^128 - 1. Each physical node is assigned multiple virtual nodes (tokens) distributed uniformly around the ring.

Virtual nodes solve three fundamental distributed systems problems:
1. Heterogeneity: powerful server hardware can be assigned more virtual nodes proportional to its capacity.
2. Uniform key distribution: random token placement mitigates hotspots and non-uniform data skew.
3. Node join and leave: when a node fails or enters the ring, key reassignment load is shared equally across all existing peer nodes.

### Replication & Quorum Consensus

Every data item is replicated across N distinct physical storage nodes, where N is a configurable replication factor. The node responsible for a key coordinates writes to the first N healthy physical nodes following its position clockwise on the ring, known as the preference list.

To maintain tunable consistency, Dynamo employs configurable quorum parameters (N, R, W):
- R: minimum number of nodes that must respond to a read request before returning success to the client.
- W: minimum number of nodes that must acknowledge a write request before returning success.
- When R + W > N, a quorum condition is established, guaranteeing that read sets intersect with write sets.

### Sloppy Quorums & Hinted Handoff

During transient network partitions or server outages, Dynamo utilizes sloppy quorums. If preferred replica nodes are unreachable, writes are accepted by healthy alternate nodes on the hash ring. The alternate node stores the object locally with a special hint metadata tag indicating the intended destination. Once network gossip detects that the primary node has recovered, the hinted handoff mechanism forwards the updates back to the primary.

### Versioning & Vector Clocks

Dynamo treats update conflicts through vector clocks. Each vector clock is an array of (node, counter) pairs associated with every version of an object. When concurrent writes occur in isolated partitions, the versions branch. Upon reading, Dynamo surfaces divergent vector clock siblings to the application client for business-logic reconciliation.
`,
  },

  // ==========================================================================
  // 2. RAFT CONSENSUS (src-raft-consensus-2014)
  // ==========================================================================
  {
    sourceId: 'src-raft-consensus-2014',
    format: 'markdown',
    title: 'In Search of an Understandable Consensus Algorithm',
    canonicalUrl: 'https://raft.github.io/raft.pdf',
    content: `# In Search of an Understandable Consensus Algorithm

## Consensus Decomposition & The Raft Model

Raft is a distributed consensus algorithm designed for state machine replication that decomposes consensus into three independent subproblems: leader election, log replication, and safety. A Raft cluster consists of a fixed odd number of servers (typically 5 nodes), allowing the cluster to tolerate up to (N - 1)/2 failures without losing availability.

### State Transitions & Server Roles

At any point in time, each Raft server resides in one of three mutually exclusive roles:
1. Leader: handles all client requests, coordinates log appending, and replicates entries to followers.
2. Follower: passive role responding to incoming AppendEntries and RequestVote RPCs from candidates and leaders.
3. Candidate: active state assumed during an election round to gather majority votes.

Time is divided into discrete terms of arbitrary length, numbered with consecutive integers. Each term begins with an election. If a candidate wins the election, it serves as leader for the remainder of that term.

### Leader Election Mechanics

Raft uses heartbeat timeouts to trigger elections. Leaders send periodic empty AppendEntries heartbeats to all followers. If a follower receives no heartbeat within its randomized election timeout (typically between 150ms and 300ms), it assumes the leader has failed, increments its current term, transitions to candidate state, votes for itself, and broadcasts RequestVote RPCs.

Randomized election timeouts solve split-vote scenarios:
- Randomization ensures that one candidate usually times out before others, winning majority votes before peers can split the election.
- A candidate wins if it receives affirmative votes from a strict majority (N/2 + 1) of cluster members for that term.

### Log Replication & Safety Invariants

Once a leader is established, it accepts client command proposals. The leader appends each command to its log as a new entry containing the term number and an index. It then broadcasts AppendEntries RPCs in parallel to all followers. When an entry is replicated on a majority of followers, the leader marks the entry committed and applies it to its local state machine before responding to the client.

Raft enforces the Election Safety Invariant:
- A voter denies its vote if the candidate's log is less up-to-date than the voter's own log.
- Up-to-date status is determined by comparing the term and index of the last log entries.
- This invariant guarantees that any elected leader already contains all committed entries from all prior terms, eliminating the need to ever overwrite or rollback leader logs.
`,
  },

  // ==========================================================================
  // 3. APACHE KAFKA (src-apache-kafka-design-docs)
  // ==========================================================================
  {
    sourceId: 'src-apache-kafka-design-docs',
    format: 'markdown',
    title: 'Apache Kafka Design & Architecture Documentation',
    canonicalUrl: 'https://kafka.apache.org/documentation/#design',
    content: `# Apache Kafka Design & Architecture Documentation

## Distributed Commit Log & Event Streaming Architecture

Apache Kafka is a distributed event streaming platform built on the abstraction of an append-only, partitioned commit log. Unlike traditional message brokers that maintain complex in-memory index structures and delete messages immediately upon consumption, Kafka retains immutable sequential logs on disk, decoupling high-throughput producers from independent consumer groups.

### Log Partitioning & Parallelism

A Kafka topic is divided into one or more partitions distributed across broker nodes. A partition is an ordered, immutable sequence of messages that is continually appended to. Each message within a partition is assigned a sequential monotonic integer identifier called an offset.

Partitions serve as the fundamental unit of parallelism and horizontal scaling:
- Within a single partition, message ordering is strictly guaranteed.
- Across multiple partitions, messages are processed in parallel by competing consumers.
- Producers determine partition assignment via hashing message keys (e.g., hash(customerId) % numPartitions), ensuring that events for a specific business entity land on the same partition in sequential order.

### Zero-Copy Network Transfer & Pagecache Utilization

Kafka avoids maintaining separate caching layers inside JVM heap memory. Instead, it relies on the operating system's native pagecache:
1. Write paths append sequential records to disk using standard OS filesystem buffering.
2. The operating system automatically caches active log segments in unused physical RAM.
3. Read paths utilize the sendfile system call, executing zero-copy data transfers directly from OS pagecache into the network socket buffer without copying bytes into user-space JVM memory.

Zero-copy transfer eliminates garbage collection pauses, lowers memory overhead, and allows Kafka to saturate 10Gbps+ network interfaces at near line speed.

### Consumer Groups & Offset Management

Kafka decouples consumer processing speed from broker storage through Consumer Groups. Each consumer within a group is assigned a distinct subset of topic partitions. Consumers track their progress independently by storing their current read offset.

Key architectural advantages:
- Replayability: consumers can rewind offsets to re-process historical event streams after fixing software bugs or training new analytics models.
- Independent velocities: batch analytics jobs can process millions of events hours behind real-time notification microservices without degrading broker performance.
`,
  },

  // ==========================================================================
  // 4. DESIGNING DATA-INTENSIVE APPLICATIONS (src-ddia-kleppmann-2017)
  //    (Strictly short transformative educational excerpt under fair use)
  // ==========================================================================
  {
    sourceId: 'src-ddia-kleppmann-2017',
    format: 'markdown',
    title: 'Designing Data-Intensive Applications: Architectural Synthesis Excerpts',
    canonicalUrl: 'https://dataintensive.net/',
    content: `# Designing Data-Intensive Applications: Architectural Synthesis Excerpts

## Storage Engines: B-Trees vs. LSM-Trees

Storage engines represent a core trade-off between write amplification and read latency. Traditional relational databases use B-Trees, which organize disk blocks into hierarchical pages (typically 4KB) with in-place updates. B-trees provide fast point lookups because keys can be resolved with O(log N) page traversals, but random write workloads suffer from write amplification due to Write-Ahead Logging (WAL) and partial-page flushes.

In contrast, Log-Structured Merge-Trees (LSM-Trees) optimize for write-heavy workloads by buffering all incoming writes in an in-memory sorted structure called a Memtable while appending to an immutable commit log. When the Memtable reaches a threshold, it is flushed to disk as an immutable Sorted String Table (SSTable). Background compaction merges SSTables to discard superseded versions and tombstone markers. Bloom filters are applied to SSTables to avoid unnecessary disk seeks for absent keys.

## RPC vs. REST Protocols

Synchronous inter-service communication involves trade-offs between schema rigor and transport efficiency. REST over HTTP/1.1 provides human-readable JSON payloads, loose coupling, and universal tooling support. However, JSON encoding suffers from textual verbosity, inefficient float/integer serialization, and high CPU parsing overhead.

Binary RPC frameworks such as gRPC over HTTP/2 utilize Protocol Buffers with typed schema definitions, backward/forward compatibility rules through tag numbers, and binary compact serialization. HTTP/2 multiplexing allows multiple concurrent requests over a single TCP connection, eliminating head-of-line blocking and reducing connection handshake overhead.

## CQRS & Event Sourcing Patterns

Command Query Responsibility Segregation (CQRS) separates the data model for mutating commands from the read model for queries. In systems with disparate read and write performance requirements, a single relational schema cannot optimize for both fast transaction commits and denormalized analytical reporting. By pairing CQRS with Event Sourcing, state mutations are stored as an immutable sequence of events, and specialized read views (projections) are rebuilt asynchronously via stream processors.
`,
  },

  // ==========================================================================
  // 5. REDIS ARCHITECTURE & CLIENT-SIDE CACHING (src-redis-caching-reference)
  // ==========================================================================
  {
    sourceId: 'src-redis-caching-reference',
    format: 'markdown',
    title: 'Redis Architecture & Client-Side Caching Reference',
    canonicalUrl: 'https://redis.io/docs/latest/develop/reference/client-side-caching/',
    content: `# Redis Architecture & Client-Side Caching Reference

## Cache Topologies & Access Patterns

Caching accelerates read-heavy workloads by storing precomputed or hot data in low-latency memory tiers (e.g., Redis or Memcached):
- Cache-Aside (Lazy Loading): The application queries cache first; on a miss, reads from database, writes to cache with a TTL, and returns. Tolerates cache failure gracefully but introduces miss latency and dual-write race conditions.
- Read-Through & Write-Through: Treats cache as primary datastore. Cache infrastructure synchronously reads from or writes to backing database before acknowledging, ensuring read/write consistency at higher write latency.
- Write-Behind (Write-Back): Application writes to cache, which acknowledges immediately and asynchronously drains batched updates to database via queues. Maximizes write throughput and absorbs bursts, but risks permanent data loss on crash before disk persistence, dirty reads during queue drainage lag, and out-of-order write conflicts on retries.

Two-tier client-side caching maintains an in-process memory cache synchronized with Redis via tracking invalidation messages. Under RESP3, invalidation push messages multiplex out-of-band directly on query connections (using CLIENT TRACKING on). Under legacy RESP2, invalidation messages cannot multiplex on command connections and are redirected (using CLIENT TRACKING on REDIRECT <client-id>) to a secondary connection subscribed via the Pub/Sub subprotocol.

## Eviction Policies, TTL & Memory Management

When cache memory reaches its configured maximum limit (maxmemory), Redis employs eviction algorithms to reclaim space:
- Volatile-LRU / AllKeys-LRU: Evicts Least Recently Used keys, either among keys with an active TTL or across the entire keyspace. Approximates true LRU using random sample sets to avoid linked-list memory overhead.
- Volatile-LFU / AllKeys-LFU: Evicts Least Frequently Used keys using logarithmic access counters and decay intervals, protecting long-standing popular items from sudden transient bursts.
- Volatile-TTL: Evicts keys with the shortest remaining Time-To-Live.
- NoEviction: Returns Out-Of-Memory (OOM) errors on write commands while serving reads safely.

Active and passive expiration mechanisms delete stale keys: passive expiration removes keys upon access, while active expiration periodically samples keys to delete expired records in the background.

## Cache Stampede, Penetration & Hot-Key Mitigation

Distributed caches face critical operational edge cases that can saturate downstream databases:
- Cache Stampede (Thundering Herd): Occurs when an intensely queried key expires or is invalidated, causing thousands of concurrent requests to experience simultaneous cache misses and flood the database. Mitigated via:
  1. Distributed mutex locks: Only the first request acquires a lock to recompute the value, while concurrent requests wait or read stale data.
  2. Probabilistic early recomputation (XFetch): Clients probabilistically recompute and refresh keys prior to official TTL expiration based on access frequency and computation time: -beta * delta * ln(rand()) > expiry - now.
- Cache Penetration: Occurs when requests query non-existent keys, consistently bypassing the cache to hit the database. Mitigated by caching negative/null results with short TTLs or evaluating incoming keys against a Bloom filter.
- Hot-Key Saturation: Occurs when a single key receives disproportionate traffic exceeding network interface bandwidth. Mitigated by replicating hot keys with random suffix sharding (e.g., key:1, key:2) or utilizing in-process local memory caches.

## Cluster Sharding & Distributed Consistency

Redis Cluster distributes data across physical masters using a fixed keyspace of 16,384 logical hash slots. Keys are assigned to slots using CRC16 checksums: CRC16(key) % 16384. Hash tags (e.g., {user100}:profile) force related multi-key operations onto identical slots.

Cluster consistency trade-offs:
- Asynchronous replication: Master nodes acknowledge client writes immediately after writing to local memory and replicate asynchronously to replicas. During network partitions or sudden master crashes, failover may result in lost writes that were not yet acknowledged by replicas.
- Split-Brain avoidance: Replicas require majority node agreement from cluster masters to execute failover and promote a new master, preventing split-brain in isolated minority network partitions.
`,
  },

  // ==========================================================================
  // 6. AWS WELL-ARCHITECTED RELIABILITY PILLAR (src-aws-well-architected-reliability)
  // ==========================================================================
  {
    sourceId: 'src-aws-well-architected-reliability',
    format: 'markdown',
    title: 'AWS Well-Architected Framework: Reliability Pillar',
    canonicalUrl: 'https://docs.aws.amazon.com/wellarchitected/latest/reliability-pillar/welcome.html',
    content: `# AWS Well-Architected Framework: Reliability Pillar

## Circuit Breakers, Bulkheads & Graceful Fallbacks

Distributed architectures must prevent local component faults from cascading into systemic outages:
- Circuit Breaker Pattern: Wraps remote service calls with a state machine monitoring error rates.
  1. Closed State: Normal operation; requests pass through. Failures increment a rolling window counter.
  2. Open State: Tripped when the failure rate exceeds a threshold (e.g., 50% errors over 10 seconds). All outbound requests fail immediately without invoking the remote dependency, protecting downstream services from overload.
  3. Half-Open State: After a cooldown timeout (sleep window), a limited trial batch of requests is permitted through. If successful, the circuit resets to Closed; if failures persist, it reverts to Open.
- Bulkhead Pattern: Isolates critical system resources into independent compartments (e.g., dedicated thread pools, connection pools, or container clusters per downstream client). A collapse or slow response in one third-party service consumes only its dedicated pool, preventing thread starvation across unrelated operations.
- Graceful Fallback: Delivers degraded or cached responses (e.g., static product catalogs, stale recommendations) when primary dependencies are unavailable, preserving partial user functionality.

## Exponential Backoff, Jitter & Retry Storm Prevention

When transient network glitches or rate limits occur, immediate retries synchronize clients and generate catastrophic retry storms that prevent failing systems from recovering:
- Exponential Backoff: Progressively increases delay between consecutive retries: t_wait = base * 2^attempt.
- Jittered Randomization: Adding randomness prevents synchronized burst pulses from concurrent clients.
  - Full Jitter: Sleep duration is uniformly distributed between 0 and the calculated exponential cap: t = random(0, base * 2^attempt). Full Jitter minimizes total server load and eliminates client synchronization.
  - Equal Jitter: Preserves a guaranteed baseline sleep while randomizing the remainder: t = 0.5 * t_backoff + random(0, 0.5 * t_backoff).
- Retry Budgets & Non-Retryable Errors: Systems must enforce a global retry budget (e.g., retries cannot exceed 10% of total outbound requests) and fail immediately on client errors (HTTP 4xx) or authentication rejections.

## Timeouts, Deadlines & Load Shedding

Latency spikes are contagious in microservice call trees. Unbounded waiting ties up upstream resources and causes cascading timeouts:
- End-to-End Deadlines: Propagate explicit deadline timestamps across RPC boundaries (e.g., using grpc-timeout headers or context deadlines). Downstream services verify remaining budget and immediately drop incoming requests if the deadline has already expired.
- Client and Socket Timeouts: Connect timeouts (e.g., 200-500ms) detect network deadlocks quickly; read timeouts prevent threads from hanging on unresponsive backends.
- Load Shedding: When CPU, memory, or queue depths exceed safe operating thresholds, edge gateways and service layers proactively reject lower-priority traffic (returning HTTP 503 Service Unavailable or 429 Too Many Requests) to ensure critical transactions complete within SLAs.

## Fault Containment & Cell-Based Architecture

Minimizing blast radius limits the scope of outages caused by unexpected software bugs or infrastructure failure:
- Cell-Based Architecture: Deconstructs large monolithic systems into independent, self-contained functional units called cells. Each cell serves a dedicated subset of customers (e.g., partitioned by tenant ID or account range). A complete failure within one cell cannot compromise the availability of other cells.
- Availability Zone (AZ) Independence: Workloads are deployed across distinct Availability Zones with independent power, cooling, and network fabric. Inter-service traffic is routed within the local AZ wherever possible to prevent cross-zone latency dependencies.
- Health Probing vs. Death Spirals: Health checks must assess shallow component responsiveness without executing heavy database joins. Deep health checks during partial outages can overload struggling databases, triggering cascading instance terminations and cluster death spirals.
`,
  },

  // ==========================================================================
  // 7. CLOUDFLARE REFERENCE ARCHITECTURE: EDGE DELIVERY (src-cloudflare-reference-architecture-cdn)
  // ==========================================================================
  {
    sourceId: 'src-cloudflare-reference-architecture-cdn',
    format: 'markdown',
    title: 'Cloudflare Reference Architecture: Multi-Vendor Edge Delivery & Global Caching',
    canonicalUrl: 'https://developers.cloudflare.com/reference-architecture/',
    content: `# Cloudflare Reference Architecture: Multi-Vendor Edge Delivery & Global Caching

## Anycast Routing, Edge Termination & Latency Optimization

Content Delivery Networks (CDNs) and modern edge delivery platforms intercept client requests at geographically distributed Points of Presence (PoPs) close to end users:
- BGP Anycast Routing: Advertises identical IP addresses from hundreds of edge data centers worldwide. Internet routers automatically steer user packets to the topologically closest PoP via Border Gateway Protocol (BGP) routing policies, distributing traffic naturally across global capacity.
- Client Handshake Termination vs. Origin Connection Reuse: Terminating client TCP and TLS handshakes (such as TLS 1.3 1-RTT full handshakes and 0-RTT session resumption) at the nearest Anycast edge PoP eliminates cross-continent round-trip latencies for client connection setup. Toward the origin, connections are created on demand. When available, the edge reuses persistent idle connections via HTTP keep-alive and multiplexes concurrent requests over existing HTTP/2 streams. If no reusable connection is available, existing connections reach concurrency limits, or connections close after idle timeouts, new connections are negotiated on demand, amortizing rather than universally eliminating origin connection setup latency.
- Edge DDoS Mitigation: High-capacity Anycast edge tiers absorb volumetric DDoS attacks (e.g., SYN floods, UDP amplification, HTTP request floods) by dispersing attack traffic across the entire edge network without allowing malicious traffic to reach the origin.

## Multi-Tier Edge Caching & Origin Shielding

Modern CDN architectures utilize tiered caching topologies to maximize cache hit ratios and insulate backend origins from traffic spikes:
- Hierarchical Edge Caching: Edge PoPs cache static assets (HTML, CSS, JS, images, video segments) locally. When an edge node experiences a cache miss, it routes to an intermediate regional Tier-2 caching layer rather than directly contacting origin servers.
- Origin Shielding: Designates a dedicated, high-capacity centralized cache cluster positioned close to the customer origin datacenters. All regional edge misses funnel through the origin shield.
- Request Coalescing (Collapsing): If multiple concurrent client requests miss the cache for an identical URI, the edge coalesces them into a single backend request to the origin shield while streaming the resulting response to all waiting clients, eliminating origin thundering herds.

## Cache Invalidation, Dynamic Acceleration & Edge Rules

Managing dynamic cache freshness requires deterministic invalidation and header controls:
- Surrogate Keys / Cache-Tags: Origin servers assign tag identifiers to HTTP responses via Cache-Tag or Surrogate-Key headers. When entities update (e.g., product inventory changes), the application issues atomic tag purge requests to invalidate all related cached pages globally within milliseconds.
- Stale-While-Revalidate: Serves stale cached content immediately while asynchronously triggering an origin refresh in the background (Cache-Control: max-age=600, stale-while-revalidate=60). Eliminates user-facing latency spikes during cache expiration.
- Edge Rate Limiting: Tracks client request counts using distributed sliding-window counters at edge ingress, enforcing tier quotas and rejecting malicious scrapers before hitting backend compute.

## Edge Compute vs. Origin Execution Trade-offs

Programmable edge compute (such as Cloudflare Workers or V8 isolates) shifts business logic from centralized data centers to the network perimeter:
- Edge Execution Suitability: Ideal for lightweight, stateless tasks: JWT authentication validation, A/B test variant routing, geolocation redirects, response header manipulation, and edge HTML rewriting.
- Origin Execution Necessity: Heavy transactional business logic, distributed ACID database operations, large memory joins, and compute-intensive batch processing remain at origin core services.
- Data Gravity & Egress: Reading large volumes of state across wide-area networks from edge nodes introduces cross-region latency and significant egress bandwidth fees. State must be cached at the edge or retained at origin datacenters.
`,
  },

  // ==========================================================================
  // 8. GOOGLE SPANNER GLOBALLY DISTRIBUTED DATABASE (src-google-spanner-2012)
  // ==========================================================================
  {
    sourceId: 'src-google-spanner-2012',
    format: 'markdown',
    title: "Spanner: Google's Globally-Distributed Database",
    canonicalUrl: 'https://research.google/pubs/spanner-googles-globally-distributed-database/',
    content: `# Spanner: Google's Globally-Distributed Database

## Distributed Transactions & External Consistency

Google Spanner is a globally distributed, synchronously replicated database engineered to deliver external consistency (strict serializability: serializability respecting real-time ordering) for multi-region ACID transactions at planetary scale. While linearizability applies to single operations on individual registers or objects, external consistency extends this real-time ordering guarantee to arbitrary multi-object distributed transactions.
- External Consistency (Strict Serializability): Ensures that transactions execute with serializable isolation, and the transaction serialization order corresponds to real-world wall-clock order: if transaction T2 begins in real time after transaction T1 commits anywhere in the world, T2's commit timestamp is strictly greater than T1's (s(T2) > s(T1)).
- Multi-Version Concurrency Control (MVCC): Data items are stored as immutable timestamped versions. Read-only transactions and historical queries read consistent snapshots without acquiring locks or blocking concurrent write transactions.

## Two-Phase Locking, Two-Phase Commit & Paxos Consensus

Spanner structures data across a layered architecture separating consensus replication from transactional coordination:
- Paxos Replication Groups: Data is partitioned into sets of rows called tablets. Each tablet is replicated across multiple datacenters via a Paxos consensus group. A single Paxos leader handles writes and maintains a lock table for concurrency control.
- Two-Phase Locking (2PL): Read-write transactions acquire shared read locks and exclusive write locks on the Paxos leader of each relevant tablet. Long-running transactions avoid deadlocks using wound-wait deadlock prevention.
- Two-Phase Commit (2PC) over Paxos: When a transaction spans multiple Paxos groups (shards), the client selects a coordinator Paxos group. The participant Paxos leaders execute a distributed Two-Phase Commit protocol. Because each participant and the coordinator are fault-tolerant Paxos groups rather than single nodes, 2PC in Spanner avoids traditional single-coordinator blocking failures.

## The TrueTime API & Bounded Clock Uncertainty

Distributed consensus systems traditionally struggle with physical clock skew. Spanner resolves this by explicitly modeling clock drift using the TrueTime API:
- TrueTime Architecture: Employs dual hardware timing references-GPS receivers and atomic rubidium clocks-within every datacenter cluster. GPS and atomic clocks fail independently, providing resilient time synchronization.
- Uncertainty Interval (epsilon): TrueTime surfaces time via TT.now() as an interval [t_earliest, t_latest] where the true absolute time is guaranteed to reside, with bounded uncertainty radius epsilon = (t_latest - t_earliest) / 2 (typically 1 to 7 ms under healthy operating conditions).
- Commit Wait Rule: To guarantee external consistency, a read-write transaction's coordinator Paxos leader picks a commit timestamp s >= TT.now().latest. The coordinator delays releasing commit locks and exposing data to clients until TT.now().earliest > s. While the worst-case wait bound is 2 * epsilon (if Paxos consensus completes instantaneously after timestamp assignment), time spent in Paxos consensus communication between picking s and releasing locks overlaps with the commit-wait window, reducing the required actual pause to max(0, s - TT.now().earliest). This commit wait ensures no subsequent transaction anywhere in the world can be assigned a timestamp <= s, enabling lock-free snapshot reads across global regions.

## Horizontal Sharding, Multi-Region Replication & Locality

Spanner dynamically balances storage and compute across global clusters:
- Splits & Merges: Tablets automatically split when their size exceeds thresholds (typically several gigabytes) or when key ranges experience extreme read/write hotspotting.
- Directories & Bucketing: Applications can specify directory locality rules, forcing co-located child records (e.g., all customer orders for customerId) into identical Paxos tablets to guarantee single-shard low-latency transactions.
- Multi-Region Placement: Replica types include Read-Write replicas (participate in Paxos voting and serve reads/writes), Read-Only replicas (serve local read snapshots without WAN voting overhead), and Witness replicas (participate in Paxos voting without storing full data).
`,
  },

  // ==========================================================================
  // 9. OAUTH 2.0 & OPENID CONNECT APPLICATION SECURITY (src-oauth2-oidc-security-architecture)
  // ==========================================================================
  {
    sourceId: 'src-oauth2-oidc-security-architecture',
    format: 'markdown',
    title: 'OAuth 2.0, OpenID Connect & Modern Application Security Architecture',
    canonicalUrl: 'https://datatracker.ietf.org/doc/html/rfc6749',
    content: `# OAuth 2.0, OpenID Connect & Modern Application Security Architecture

## Authentication vs. Authorization & Token Delegation

Modern distributed architectures separate identity verification from access control to eliminate sharing raw user passwords with downstream applications:
- Authentication (AuthN): Verifies the identity of an entity (who you are). OpenID Connect (OIDC Core 1.0) is a dedicated authentication identity layer built on top of OAuth 2.0. It delivers a cryptographically signed Identity Token (ID Token formatted as a JSON Web Signature) issued by an Identity Provider (IdP) containing standardized identity claims (sub, iss, aud, exp, auth_time), along with standardized UserInfo and discovery endpoints.
- Authorization (AuthZ): Governs permissions and resource access delegation (what a client application is allowed to do on behalf of a resource owner). The OAuth 2.0 framework (RFC 6749) defines authorization delegation via scoped Access Tokens intended for consumption by protected Resource Servers, not for proving user identity.
- Authorization Code Flow with PKCE: The standard grant flow for single-page applications (SPAs), mobile apps, and server-rendered clients. Proof Key for Code Exchange (PKCE, RFC 7636) prevents authorization code interception and injection attacks on public clients by dynamically generating a cryptographic code_verifier and derived code_challenge (using SHA-256).

## Token Architectures: JWTs, Opaque Tokens & Revocation

Distributed services evaluate credentials via stateless structured tokens or stateful reference tokens:
- JSON Web Tokens (JWT, RFC 7519) & JOSE Suite: Compact claims containers. Integrity is governed by JSON Web Signature (JWS, RFC 7515) or JSON Web Encryption (JWE, RFC 7516), following JWT BCP (RFC 8725). Public keys are fetched from JWKS endpoints (RFC 7517). Enables stateless verification without per-request auth calls. Immediate revocation is difficult because tokens remain valid until expiration (exp); mitigated by short lifespans (5-15 min) and refresh protection.
- Opaque (Reference) Tokens: Random strings without internal payloads. Resource servers validate tokens via introspection against the auth server (RFC 7662) or shared cache, providing instant revocation at the cost of introspection latency.
- Refresh Token Protection & Replay Detection (RFC 9700): For public clients, RFC 9700 (Sections 2.2.2 and 4.14.2) requires authorization servers to enforce either sender-constrained refresh tokens (such as mTLS via RFC 8705 or DPoP via RFC 9449) or refresh-token rotation. Rotation is thus one compliant approach rather than an exclusive universal requirement. When rotation is used, each refresh issues a new token and invalidates the prior token. If an invalidated token is replayed, the auth server detects reuse and MUST invalidate the active refresh token within that token family, forcing re-authentication. Revoking associated access tokens or the wider grant remains implementation-dependent. Client-initiated token invalidation uses RFC 7009 revocation endpoints.

## Role-Based Access Control (RBAC) & Least Privilege

Authorizing actions across APIs requires structured permission boundaries:
- Principle of Least Privilege: Every service, worker, and user must be granted only the minimum permissions required to perform their discrete function.
- Role-Based Access Control (RBAC): Users are assigned roles (e.g., editor, billing-admin), and roles are mapped to fine-grained scopes or permissions (e.g., documents:read, invoices:create). API gateways or service middlewares inspect scopes embedded within access tokens before forwarding requests.
- Attribute-Based Access Control (ABAC): Evaluates contextual attributes (e.g., user department, resource ownership, time of day, client IP) at runtime when static RBAC roles provide insufficient granularity.

## Secrets Management & Service-to-Service Security

Protecting backend systems from credential leakage and internal lateral movement:
- Secrets Management: Hardcoded API keys and database credentials must never reside in source code or client bundles. Secrets must be stored in centralized secrets managers (e.g., HashiCorp Vault, AWS Secrets Manager, Cloudflare Secrets) with automated rotation, audit logging, and runtime injection via environment variables.
- Mutual TLS (mTLS): Secures internal communication between microservices by requiring both client and server to authenticate each other using X.509 certificates. mTLS prevents man-in-the-middle sniffing, guarantees transport encryption, and enforces zero-trust service identity.
- Service Identities: Services authenticate to peers using short-lived machine tokens (e.g., SPIFFE/SPIRE IDs or OAuth 2.0 Client Credentials Grant) rather than permanent shared secrets.
`,
  },

  // ==========================================================================
  // 10. OPENTELEMETRY OBSERVABILITY SPECIFICATIONS (src-opentelemetry-observability-architecture)
  // ==========================================================================
  {
    sourceId: 'src-opentelemetry-observability-architecture',
    format: 'markdown',
    title: 'OpenTelemetry Architecture & Observability Specifications',
    canonicalUrl: 'https://opentelemetry.io/docs/specs/otel/overview/',
    content: `# OpenTelemetry Architecture & Observability Specifications

## Distributed Tracing & W3C Trace Context Propagation

In distributed microservices, a single user interaction traverses dozens of independent processes and network hops. Distributed tracing reconstructs the full end-to-end execution path:
- Traces and Spans: A trace represents a directed acyclic graph (DAG) of spans tracking the journey of a request. A span represents a discrete timed unit of work (e.g., an HTTP handler, database query, or cache lookup), capturing start/end timestamps, status codes, error events, and key-value attributes.
- W3C Trace Context Standard: Propagates tracing metadata across HTTP and gRPC network boundaries using standardized headers:
  - traceparent: Encodes version, 16-byte global trace_id, 8-byte parent span_id, and trace flags (e.g., whether the request is sampled: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01).
  - tracestate: Transports vendor-specific or application routing metadata across multi-tenant boundaries.
- Context Injection & Extraction: Senders inject the active trace context into outbound network request metadata; receivers extract the context to initialize downstream child spans, preserving parent-child causality without tight service coupling.

## Unified Telemetry: Traces, Metrics & Structured Logging

OpenTelemetry provides a vendor-neutral standard unifying the three fundamental observability telemetry signals:
- Structured Logging with Context Correlation: Log entries must be formatted in machine-readable JSON containing standardized attributes. Injecting the active trace_id and span_id into every log line allows operators to jump instantly from high-level trace visualizations directly to relevant debug log entries across distributed hosts.
- Metrics Aggregation: Numeric measurements captured over time (Counters, UpDownCounters, Gauges, and Histograms). Histograms record latency distributions (e.g., p50, p95, p99 percentiles) to detect long-tail degradation without storing high-cardinality individual transactions.
- High-Cardinality Management: Metrics must avoid incorporating unbounded dimensions (such as user IDs, email addresses, or UUIDs) as label keys. Label cardinality multiplies combinatorially across dimensions (the Cartesian product of unique label values), which can produce an explosive number of unique time-series streams in TSDB storage. Unbounded, high-cardinality data belongs in distributed trace span attributes or structured logs.

## Sampling Strategies & Telemetry Pipelines

Tracing every request across large distributed systems incurs unsustainable network and storage overhead:
- Head-Based Sampling: Sampling decisions occur at root ingress before request execution (e.g., probabilistic 1% rate). Offers low CPU overhead and simple stateless execution, but cannot guarantee capturing rare downstream errors or tail-latency outliers.
- Tail-Based Sampling: Collectors evaluate configurable sampling rules over completed traces after all spans arrive. Operators configure policies to prioritize retaining traces with errors (e.g., HTTP 5xx or span Error status), latency outliers, or high-value customer routes. Retention is a configurable policy rather than an unconditional guarantee, bounded by collector memory limits.
  - Operational Trade-offs: Requires stateful buffering in Collector memory for a trace collection window (e.g., 5-30s), consuming significant memory under load. Furthermore, all spans for a given trace_id must reach the same Collector instance, requiring a tiered proxy layer with trace-ID consistent-hashing routing (such as the OpenTelemetry load-balancing exporter).
- OpenTelemetry Collector: Out-of-process proxy that receives, filters, batches, and exports telemetry over OTLP (gRPC or HTTP) to storage backends (e.g., Prometheus, Jaeger, ClickHouse), decoupling applications from vendor SDKs.

## Service Health, SLIs, SLOs & Error Budgets

While the OpenTelemetry specification defines vendor-neutral telemetry APIs, data models (OTLP), and collectors, operational reliability relies on Site Reliability Engineering (SRE) frameworks (pioneered by Google) to interpret these telemetry streams:
- Service Level Indicators (SLIs): A carefully defined quantitative metric measuring service performance derived from telemetry streams (e.g., the proportion of successful HTTP requests completed in under 200ms: SLI = (successful fast requests / total requests) * 100%).
- Service Level Objectives (SLOs): A target reliability percentage agreed upon by engineering and product teams over a defined rolling window (e.g., 99.9% of requests successful over a 30-day window).
- Error Budgets: The permissible headroom for unreliability (100% - SLO = 0.1%). When the error budget is consumed by outages or regressions, feature releases are paused to prioritize reliability and architectural hardening.
`,
  },
]
