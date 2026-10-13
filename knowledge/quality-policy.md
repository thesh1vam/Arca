# Arca Knowledge Base — Source Quality & Usage Policy

This policy governs the acquisition, evaluation, licensing compliance, and maintenance of all technical knowledge sources in the Arca RAG visualizer ecosystem.

---

## 1. Source Selection & Ingestion Criteria

Arca is designed to model, synthesize, and reason about distributed systems architectures. Every candidate knowledge source must satisfy four core pillars:

### A. Proven Authority
- **First-Party Engineering Publications**: Prioritize official engineering blogs and whitepapers published by organizations operating at global scale (e.g., Google Research, Amazon AWS, Netflix TechBlog, Uber Engineering, Meta Engineering, Discord Engineering).
- **Landmark Peer-Reviewed Papers**: Foundational literature presented at Tier-1 systems conferences (ACM SOSP, USENIX OSDI, USENIX ATC, VLDB, SIGMOD).
- **Official Protocol & System Documentation**: Authoritative specifications maintained by open-source foundations (Apache Software Foundation, CNCF, Linux Foundation) or vendor engineering teams (Redis Ltd, Cloudflare).
- **Exclusion of Unsourced Summaries**: Generic third-party blog posts, SEO-optimized aggregation articles, and anonymous cheat-sheets are strictly disqualified.

### B. High Technical Depth
- Sources must explain *why* architectural trade-offs exist (e.g. why consistent hashing with virtual nodes avoids hot spots; why LSM-tree compaction causes read amplification).
- Pure marketing materials, vendor feature checklists, and surface-level tutorials without trade-off analysis are rejected.

### C. Architectural Relevance to Arca V1
- Must directly ground one or more topics in `ARCA_TAXONOMY_TOPICS` (distributed systems, database storage engines, caching, networking/gateways, event streaming, reliability patterns).
- Must inform canonical system archetypes (e.g., high-throughput URL shorteners, real-time chat, event-driven dispatch networks, globally replicated caches).

### D. Freshness & Architectural Longevity
- Classical fundamentals (CAP theorem, Paxos, Raft, B-Trees vs. LSM) retain indefinite value.
- Modern cloud infrastructure patterns must reflect current production realities (e.g. edge workers, serverless databases, Anycast routing). Stale patterns (e.g., manual MySQL master-master replication setups from 2008 without consensus) are deprioritized or flagged.

---

## 2. Copyright, Licensing & Fair Use Compliance

Arca strictly prohibits bulk redistribution or wholesale scraping of copyrighted text into the source code repository.

### Tiered Licensing Matrix

| Tier | Description | Permitted Storage | Attribution Requirement |
|---|---|---|---|
| **Open Access** (`open-access`) | Academic papers under arXiv, ACM Open Access, or USENIX permissive terms. | Full text in offline extraction; chunk snippets in Vectorize/D1 index. | Standard formal academic citation with paper title, authors, conference, and year. |
| **Public Documentation** (`public-documentation`) | Official documentation from Apache, CNCF, AWS, Cloudflare, Redis. | Extracted section excerpts and code snippets within index. | Link to canonical documentation URL with publisher attribution. |
| **Permissive License** (`permissive-license`) | Technical content explicitly licensed under CC-BY, MIT, or Apache 2.0. | Chunk excerpts in vector index. | Notice of license and original author attribution. |
| **Fair Use Excerpt Only** (`fair-use-excerpt-only`) | Copyrighted books (e.g., O'Reilly Media *Designing Data-Intensive Applications*). | **Strictly short, transformative excerpts (1–3 sentences / <150 words)** for grounding citations. **NO full chapters or large text blocks.** | Full bibliographic citation with title, author, publisher, year, and copyright notice. |
| **Reference Only** (`reference-only`) | Proprietary or paywalled content. | Metadata only (title, authors, DOI). No text chunks stored. | Citation of reference only. |

---

## 3. Maintenance & Deprecation Policy

### Inaccessible or Dead URLs
- When a canonical URL returns HTTP 404 or becomes paywalled:
  1. Attempt to resolve via the publisher's official permanent DOI or archive.org permanent snapshot.
  2. If the canonical source is completely lost or behind an ungrounded paywall, update status to `rejected` with explanation in `notes`.

### Outdated Architectural Guidance
- When an architecture pattern is superseded (e.g., Zookeeper-based Kafka metadata superseded by KRaft consensus in Apache Kafka 3.0+):
  - Do not silently delete the historical context; document the architectural transition in chunk metadata so the visualizer can explain the trade-offs historically and currently.

### Deduplication
- Multiple sources covering identical concepts (e.g., five tutorials on consistent hashing):
  - Retain the landmark originating publication (e.g., Karger et al. 1997 or Amazon Dynamo 2007) and one authoritative official documentation reference (e.g., Redis Cluster hashing). Reject derivative duplicates.

### Source Verification Workflow
```
[ Proposed ] ──► [ Technical Review ] ──► [ Chunking & Ingestion ] ──► [ Verified ]
                       │
                       └──► If low signal / paywall / copyright conflict ──► [ Rejected ]
```
Every source begins with status `'proposed'`. No source may transition to `'reviewed'` or `'verified'` until Phase 4's extraction and verification pipeline inspects the content.
