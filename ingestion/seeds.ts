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
]
