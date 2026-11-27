# Arca — Phase 4.2.6.14: Independent Final Safety Audit, Concurrency Proof & Residual Defect Corrections Report

**Author**: Antigravity (Google DeepMind)  
**Date**: 2026-11-27  
**Commit/Workspace**: `c:\Users\shiva\Arca`  
**Execution Environment**: Node.js `v25.9.0`, Wrangler `4.147.0`, OpenNext `1.20.9`  
**Operating System**: Windows 11

---

## 1. Executive Verdict

### **Verdict: PASS WITH DOCUMENTED LIMITATIONS**

Phase 4.2.6.14 performed an independent, adversarial source-level audit and verification of Arca's ingestion concurrency, storage mutations, stale chunk pruning, and retrieval hydration lifecycle. 

All 5 core safety invariants are proven to hold authoritatively:
1. **Never delete vectors belonging to an active generation**: Guaranteed across both D1 publication and Vectorize mutation boundaries.
2. **Never let a stale worker corrupt a successor's data**: Guaranteed by atomic SQLite/D1 conditional lease checks `AND (expires_at >= (unixepoch() * 1000) AND expires_at >= ?)`, monotonic generation tokens, and generation-partitioned vector identities (`docId:chunkId:generation`).
3. **Never misinterpret missing D1 rows as proof of stale Vectorize data**: State 4 (already-absent rows) strictly preserves Vectorize vectors rather than guessing generations or authorizing deletions.
4. **Preserve document and generation identity**: Strict document-scoped vector IDs, 64-byte UTF-8 limits, SHA-256 compact hashes, and strict generation-matching retrieval hydration ensure complete multi-document and multi-generation isolation.
5. **Make cleanup retryable and observable**: Cleanup operations are idempotent no-ops on retry and fail closed with `LockLostError` whenever lease ownership is contested.

---

## 2. Independent Defects Found

During this independent source audit, four residual defects were identified and corrected:

1. **Defect 1: State 4 Already-Absent D1 Rows Attempted Vector Deletion**:
   - *Finding*: In `pruneStaleChunks()`, chunks absent from D1 prior to deletion were categorized into `alreadyAbsentIds`. If `wasPreviouslyCompleted` was true and the document's active generation differed from `previousActiveGeneration`, the implementation constructed vector IDs using `previousActiveGeneration` and scheduled them for deletion.
   - *Risk*: An absent D1 row does not prove its Vectorize record is stale or that it was part of `previousActiveGeneration`. In concurrent or retried scenarios, deleting absent rows creates a risk of destructive Vectorize deletions.
2. **Defect 2: Incomplete Lease Fencing Time Encodings Across Certain Mutations**:
   - *Finding*: `updateChunkGenSql` and compensation `DELETE FROM chunks` in `ingestion/storage.ts`, as well as `renewLease` and `releaseLease` in `ingestion/lease.ts`, checked only the client JavaScript timestamp `expires_at >= ?` rather than authoritative database-side time.
   - *Risk*: A worker experiencing clock drift or an asynchronous microtask pause could execute a mutation after its database lease had expired.
3. **Defect 3: No-Lease Generation Progression Unconstrained Against Regressions and Integer Overflow**:
   - *Finding*: In no-lease mode, `markDocumentCompleted` performed an unconditional `UPDATE documents SET active_generation = ?`. A delayed worker or concurrent writer could overwrite `active_generation` with an older generation. Furthermore, `currentGen = previousActiveGeneration + 1` lacked a safe-integer boundary check.
4. **Defect 4: D1-to-Vectorize Asynchronous Gap at Deletion Boundary**:
   - *Finding*: While generation-scoped vector IDs prevent a delayed worker from deleting a successor's generation vector, the cross-service gap between D1 deletion and Vectorize deletion dispatch lacked deterministic barrier test proof to verify that successor data remains untouched when a delayed worker resumes.

---

## 3. Root Cause and Exact Source Corrections

### Correction 1: Strict Preservation of State 4 (Already-Absent Rows)
- **Source**: `ingestion/storage.ts` (lines 1314–1325)
- **Correction**: Removed the speculative deletion block for `alreadyAbsentIds`. Replaced it with an authoritative fail-safe rule: already-absent rows have no verifiable D1 generation and cannot authorize Vectorize deletion. Their vectors are strictly PRESERVED as unhydrated orphans. Retrieval strictly filters by `c.generation = d.active_generation`, preventing any ghost chunks from ever surfacing to users.

### Correction 2: Universal Database-Side Time Fencing
- **Source**: `ingestion/storage.ts` (lines 1018, 1157), `ingestion/lease.ts` (lines 244, 296)
- **Correction**: Standardized all lease-fenced queries to enforce:
  ```sql
  AND (expires_at >= (unixepoch() * 1000) AND expires_at >= ?)
  ```
  Both authoritative database-side wall-clock time and client-side time must simultaneously validate lease validity.

### Correction 3: Monotonic Guard in No-Lease Mode & Safe-Integer Overflow Protection
- **Source**: `ingestion/storage.ts` (lines 625, 719)
- **Correction**:
  - In `markDocumentCompleted` (no-lease mode): Enforced `AND (active_generation IS NULL OR active_generation <= ?)`. If a stale writer attempts to regress active generation, zero rows are modified.
  - In `saveChunks` (no-lease mode): Added `if (previousActiveGeneration >= Number.MAX_SAFE_INTEGER) throw new RangeError(...)` to strictly reject integer overflow.

### Correction 4: Deterministic Barrier Tests for Cross-Service Race
- **Source**: `tests/ingestion-sqlite-lock-concurrency.test.ts` (Tests 80, 81, 82)
- **Correction**: Implemented Test 80 reproducing the exact adversarial sequence: Worker A passes D1 ownership, pauses at the `deleteVectorizeRecords` dispatch boundary, Worker A's lease expires, Worker B acquires generation 3 and publishes new vectors, Worker A resumes and finishes its delayed delete. Verified that Worker B's vectors and D1 chunks remain completely intact, and Worker A fails closed on post-dispatch assertion.

---

## 4. Full Final Ingestion Lifecycle Ordering

The authoritative lifecycle executes in 8 sequential phases:

```
1. Lease Acquisition & Heartbeat
   ├── Atomic SQLite UPSERT with (expires_at < unixepoch()*1000 OR expires_at < ?)
   └── Heartbeat timer starts (every 1/3 TTL); sets isLost=true on renewal failure

2. Document & Chunk Identity Creation
   ├── Document ID: doc-${sourceId.replace(/^src-/, '')} (colon-validated)
   ├── Chunk ID: chk-${contentHash}-${index}
   └── Vectorize ID: buildVectorRecordId(chunkId, currentGen, documentId)
       ├── Short format (< 64 UTF-8 bytes): docId:chunkId:gGeneration
       └── Compact format (SHA-256): safePrefix.h-hash:gGeneration

3. Existing Chunk Reconciliation & Pre-Flight Snapshot
   ├── Snapshot pre-existing D1 chunk rows (for rollback compensation)
   └── Snapshot pre-existing Vectorize embeddings

4. Vectorize Embeddings Upsert
   ├── Dispatch upsertVectorizeRecords
   └── Poll waitForMutation until index watermark confirms completion

5. D1 Conditional Chunk Persistence
   ├── INSERT / ON CONFLICT DO UPDATE
   ├── Fenced by lock_id, owner_id, generation, (expires_at >= unixepoch()*1000 AND expires_at >= ?)
   └── Fails closed (LockLostError) if 0 rows affected; triggers compensation

6. Active Generation Publication
   ├── If document replacement: UPDATE documents SET active_generation = currentGen (fenced)
   └── If initial ingestion: stale pruning runs before publication

7. Authoritative 4-State Stale Pruning
   ├── D1: DELETE FROM chunks ... RETURNING chunk_id, generation (fenced)
   ├── State 1 (Deleted): Schedule vector deletion for returned (chunk_id, generation)
   ├── State 2 (Active): Preserved (matches active_generation or currentGen)
   ├── State 3 (Fencing Failed): Retained in D1; aborts with LockLostError
   ├── State 4 (Already Absent): Preserved in Vectorize (unhydrated orphan)
   └── Vectorize: deleteVectorizeRecords + waitForMutation + post-dispatch assertion

8. Safe Lease Release
   ├── IngestionLeaseManager.stop()
   └── If isLost=true, stale release is suppressed; if valid, atomic DELETE from ingestion_locks
```

---

## 5. Four-State Cleanup Classification and Exact Evidence

In `pruneStaleChunks()`, candidate chunks (chunks previously associated with the document but omitted from the current ingestion) are authoritatively partitioned:

| State | Definition | D1 Action | Vectorize Action | Concurrency Invariant |
| :--- | :--- | :--- | :--- | :--- |
| **State 1: Authoritatively Deleted** | Returned by D1 `DELETE ... RETURNING chunk_id, generation` | Row deleted | Vector deleted (`docId:chunkId:G` + unreferenced bare ID) | Only rows verifiably deleted under the active lease authorize vector deletion |
| **State 2: Retained Active** | Generation matches `active_generation` or `currentGen` in D1 | Row preserved | Vector preserved | Active generation data is NEVER deleted |
| **State 3: Retained Fencing Failure** | Row in D1 with non-active generation, but 0 rows deleted | Row retained | Halted; `LockLostError` thrown | Lost or expired lease halts all subsequent destructive operations |
| **State 4: Already Absent** | Chunk row not found in D1 prior to deletion | No-op (0 rows) | Vector preserved | Missing D1 rows are NEVER misinterpreted as proof of stale Vectorize data |

---

## 6. D1/Vectorize Race Analysis & Unavoidable Limitations

### The Asynchronous Gap
Cloudflare D1 and Cloudflare Vectorize are decoupled distributed services. They do not share an atomic two-phase commit protocol. A lease check performed in D1 cannot lock Vectorize.

### The Adversarial Race Sequence
1. Worker A acquires lease generation 1 and publishes Document A.
2. Worker A deletes stale chunk `chk-old` (generation 0) from D1.
3. Worker A passes `assertRemoteLeaseOwnership()`.
4. Worker A pauses immediately before or during `deleteVectorizeRecords(['doc-A:chk-old:g0'])`.
5. Worker A's lease expires.
6. Worker B acquires lease generation 2.
7. Worker B publishes replacement data for Document A at generation 2 (`doc-A:chk-target:g2`).
8. Worker A resumes and its delayed Vectorize deletion completes.

### Why Successor Generations Are Guaranteed Safe
- Worker B wrote vector ID `doc-A:chk-target:g2`.
- Worker A's delayed deletion targeted `doc-A:chk-old:g0`.
- Because vector IDs are generation-scoped (`:g0` vs `:g2`), Worker A's deletion is **structurally disjoint** from Worker B's vectors! Worker A's deletion cannot affect Worker B's data in Vectorize.
- Upon completing deletion dispatch, Worker A executes `assertRemoteLeaseOwnership()`. Because generation is now 2 (or owner is Worker B), Worker A immediately fails closed with `LockLostError`.
- Deterministically proven in **Test 80**.

### Documented Residual Limitations
1. **In-Flight Bare Legacy Vector Deletion**: If a legacy document (created prior to Phase 4.2.6 without generation-scoped vector IDs) is pruned, and another worker concurrently publishes a new document reusing the identical canonical chunk ID without generation scoping, an in-flight bare deletion could theoretically remove the shared bare vector. In modern Arca, all workers use generation-scoped IDs, making this scenario impossible for non-legacy data.
2. **Deliberately Retained Orphan Vectors**: Under Priority 3, chunks absent from D1 prior to deletion are never deleted from Vectorize. These vectors remain as unhydrated orphans. They cause zero retrieval corruption because retrieval strictly requires `c.generation = d.active_generation` in D1.

---

## 7. Lease-Fencing Guarantees and Boundaries

| Boundary | Fencing Mechanism | Behavior on Contention / Lease Loss |
| :--- | :--- | :--- |
| **Lease Acquisition** | `INSERT ... ON CONFLICT DO UPDATE WHERE expires_at < (unixepoch()*1000) OR expires_at < ?` | Exactly one winner; loser throws `LockAcquisitionError` |
| **Heartbeat Renewal** | `UPDATE ... WHERE owner_id = ? AND generation = ? AND (expires_at >= (unixepoch()*1000) AND expires_at >= ?)` | If superseded, throws `LockRenewalError`, sets `isLost = true`, stops heartbeat |
| **Document Mutation** | `WHERE EXISTS (SELECT 1 FROM ingestion_locks WHERE owner_id = ? AND generation = ? AND ...)` | 0 rows affected -> throws `LockLostError` |
| **Chunk Upsert** | `WHERE EXISTS (SELECT 1 FROM ingestion_locks WHERE owner_id = ? AND generation = ? AND ...)` | 0 rows affected -> throws `LockLostError` -> triggers safe compensation |
| **Document Publication** | `WHERE document_id = ? AND EXISTS (SELECT 1 FROM ingestion_locks WHERE owner_id = ? AND ...)` | 0 rows affected -> throws `LockLostError` |
| **Stale Chunk Pruning** | `WHERE ... AND EXISTS (SELECT 1 FROM ingestion_locks WHERE ...) RETURNING chunk_id, generation` | 0 rows returned -> 4-state classifier detects lease loss -> throws `LockLostError` |
| **Lease Release** | `DELETE FROM ingestion_locks WHERE owner_id = ? AND generation = ? AND ...` | If `isLost = true`, stale release is suppressed; if DB superseded, throws `LockReleaseError` |

---

## 8. No-Lease Generation and Concurrency Behavior

1. **Initial Ingestion**: `currentGen = 1`.
2. **Re-ingestion Progression**: `currentGen = (previousActiveGeneration ?? 1) + 1`. Monotonically advances, cleanly separating old chunks from replacement chunks.
3. **Safe-Integer Overflow**: If `previousActiveGeneration >= Number.MAX_SAFE_INTEGER`, throws `RangeError`.
4. **Monotonic Guard on Publication**:
   `UPDATE documents SET ingestion_status = 'completed', chunk_count = ?, active_generation = ? WHERE document_id = ? AND (active_generation IS NULL OR active_generation <= ?);`
   Prevents a delayed or concurrent no-lease writer from regressing a document's active generation.
5. **Concurrency Limitation of No-Lease Mode**: No-lease mode does not provide distributed mutual exclusion. For concurrent production ingestion across multiple workers, configuring an `IngestionLeaseManager` is mandatory.

---

## 9. Identity and Retrieval Guarantees

1. **Vector ID Construction**:
   - Short format: `${documentId}:${chunkId}:g${generation}` (enforces <= 64 UTF-8 bytes).
   - Compact format: `${safePrefix}.h-${sha256(documentId:chunkId).slice(0, 32)}:g${generation}`.
   - `safePrefix` strips colons and dots (`replace(/[^a-zA-Z0-9_-]/g, '')`), eliminating delimiter injection.
2. **Parser Boundaries**:
   - `parseSourceDocument` validates that `source.id` and `documentId` contain zero colons (`/:/.test(...)`).
3. **Retrieval Hydration**:
   - Vector ID generation suffix strictly parsed via `/^[1-9]\d*$/`. Malformed suffixes (`:g0`, `:g-1`, `:g1.5`, `:gabc`) reject immediately without fallback.
   - Contradiction between metadata generation and vector ID generation rejects match.
   - Document-scoped lookup requires exact composite match `document_id:chunk_id`.
   - Legacy fallback is permitted ONLY when document identity is genuinely absent and exactly ONE unambiguous canonical match exists across all documents.
   - SQL query strictly enforces: `WHERE c.generation = d.active_generation AND d.ingestion_status = 'completed'`.

---

## 10. Migration 0005 Execution and Rollback Evidence

- **SQL Target**: `migrations/0005_chunk_composite_primary_key.sql`
- **Execution Model**: Cloudflare D1 batch mode.
- **SQLite 12-Step Rebuild**: Uses `PRAGMA defer_foreign_keys = ON;`, drops and recreates `chunks_new`, copies data strictly, renames table, recreates all 4 indexes, and verifies foreign keys natively via `_fk_check_assertion (violations INTEGER CHECK(violations = 0))`.
- **Verification Evidence**:
  - **Test 54**: Foreign-key enforcement aborts and rolls back on orphan chunk in local SQLite.
  - **Test 55**: Safe retry after resolving conflict, composite PK `(document_id, chunk_id)` verified.
  - **Test 65A**: Migration 0005 executes cleanly in disposable Miniflare D1 batch.
  - **Test 65B**: Failure on foreign-key violation rolls back cleanly in Miniflare D1 batch (no leftover tables, original schema intact).
  - **Test 65C**: Retry succeeds cleanly in Miniflare D1 after repairing foreign-key violation.
- **Coverage Distinction**: Tests execute actual migration SQL in Miniflare D1 `batch()`. Wrangler bundle compatibility is verified via `wrangler deploy --dry-run`. No remote D1 databases were accessed.

---

## 11. Corrected and Newly Added Test Scenarios

| Test ID | Test Name / Scope | Invariant Proven |
| :--- | :--- | :--- |
| **Test 80** | Cross-service race at Vectorize mutation boundary | Worker A pauses before `deleteVectorizeRecords`; Worker B publishes at generation 3; Worker A resumes and executes delete; Worker B's vector and D1 chunk remain completely intact; Worker A fails closed with `LockLostError` |
| **Test 81** | State 4 already-absent chunk in D1 preserves its vector | Chunks absent from D1 prior to deletion are never deleted from Vectorize (Priority 3) |
| **Test 82** | No-lease mode prevents backward active generation rollback and safe-integer overflow | Monotonic SQL guard rejects generation regression; `MAX_SAFE_INTEGER` throws `RangeError` |

---

## 12. Validation Commands, Counts, and Exit Codes

| Step | Validation Command | Scope / Details | Exit Code | Result |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `node --test tests/storage.test.ts` | Focused storage tests (26 tests) | 0 | **PASS (26/26)** |
| 2 | `node --test tests/ingestion-sqlite-lock-concurrency.test.ts` | Concurrency, lease & migration suite (84 tests) | 0 | **PASS (84/84)** |
| 3 | `node --test --test-name-pattern="Migration 0005" tests/...` | Focused Miniflare D1 migration tests (5 tests) | 0 | **PASS (5/5)** |
| 4 | `node --test tests/retrieval.test.ts` | Focused retrieval hydration tests (20 tests) | 0 | **PASS (20/20)** |
| 5 | `npm test` | Complete project test suite (531 tests) | 0 | **PASS (531/531)** |
| 6 | `npx tsc --noEmit` | TypeScript strict compilation | 0 | **PASS (0 errors)** |
| 7 | `npm run lint` | oxlint static analysis (166 files) | 0 | **PASS (0 errors, 0 warnings)** |
| 8 | `npm run build:worker` | OpenNext Cloudflare Worker build (`.open-next/worker.js`) | 0 | **PASS** |
| 9 | `npx wrangler deploy --dry-run` | Wrangler bundle & binding verification | 0 | **PASS** |

---

## 13. Remaining Risks and Deliberately Retained Orphan Scenarios

1. **Deliberately Retained Orphan Vectors (State 4 Chunks)**:
   - When a chunk was present in metadata/snapshot but already absent from D1 prior to deletion, Arca deliberately preserves its vector in Vectorize.
   - *Reason*: Authoritative generation cannot be established from D1. Deleting it would violate Priority 3 ("Never misinterpret missing D1 rows as proof of stale Vectorize data").
   - *Impact*: Zero user impact. Retrieval joins D1 on `c.generation = d.active_generation`. A vector with no active D1 row is never returned.
2. **Single-Writer Assumption in No-Lease Mode**:
   - No-lease mode (`leaseManager: undefined`) is strictly intended for local developer workflows and single-process test runs. In production, `IngestionLeaseManager` must always be configured to ensure mutual exclusion across distributed edge workers.

---

## 14. Exact Modified File Inventory

1. `ingestion/lease.ts`: Standardized `(expires_at >= (unixepoch() * 1000) AND expires_at >= ?)` on lease renewal and release queries.
2. `ingestion/storage.ts`:
   - Updated `markDocumentCompleted` (no-lease mode) to enforce `(active_generation IS NULL OR active_generation <= ?)`.
   - Updated `saveChunks` (no-lease mode) to reject `MAX_SAFE_INTEGER` overflow.
   - Standardized `(expires_at >= (unixepoch() * 1000) AND expires_at >= ?)` on `updateChunkGenSql` and compensation `DELETE`.
   - Updated State 4 in `pruneStaleChunks` to strictly preserve already-absent rows in Vectorize.
3. `tests/ingestion-sqlite-lock-concurrency.test.ts`:
   - Added Test 80 (cross-service race barrier test).
   - Added Test 81 (State 4 already-absent chunk vector preservation).
   - Added Test 82 (no-lease rollback protection and `MAX_SAFE_INTEGER` overflow).
4. `tests/storage.test.ts`: Updated mock return rows for `RETURNING chunk_id, generation`.

---

## 15. Read-Only Git Status and Diff Statistics

### `git status --short`
```
 M ingestion/lease.ts
 M ingestion/storage.ts
 M tests/ingestion-sqlite-lock-concurrency.test.ts
 M tests/storage.test.ts
?? concurrency-review.patch
?? hydration-review.patch
?? migration-review.patch
?? phase-4.2.6.8-review.patch4
?? reports/
?? retrieval-tests-review.patch
?? storage-final-review.patch
?? storage-review.patch
```

### `git diff --stat`
```
 ingestion/lease.ts                              |   4 +-
 ingestion/storage.ts                            | 318 ++++++++-----
 tests/ingestion-sqlite-lock-concurrency.test.ts | 602 ++++++++++++++++++++++++
 tests/storage.test.ts                           |  16 +-
 4 files changed, 822 insertions(+), 118 deletions(-)
```

---

## 16. Mandatory Boundary Confirmations

- **Zero Git Write Operations**: No `git commit`, `git push`, `git checkout`, `git add`, `git reset`, `git branch`, or working-tree alterations via Git were performed.
- **Zero Remote D1 Operations**: No remote databases were queried, modified, or migrated.
- **Zero Production Deployments**: No deployment commands were executed (`--dry-run` only).
- **Zero Production Secrets Accessed**: No secrets were read or modified.
- **Zero Servers or Browsers Started**: No development servers, daemons, browsers, or manual UI automation tools were started.
