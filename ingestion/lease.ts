/**
 * Arca Ingestion Mutual Exclusion Lease (Phase 4.2.5)
 *
 * Implements a D1-backed distributed lease to enforce single-writer execution
 * for Arca-managed knowledge ingestion processes.
 *
 * Architectural & Fencing Limitations:
 * - A D1 lease prevents overlapping Arca ingestion processes from proceeding concurrently.
 * - However, a D1 lease DOES NOT provide native fencing inside Cloudflare Vectorize.
 *   If a process loses its lease (e.g., GC pause, network partition) and subsequently
 *   resumes, it could theoretically attempt a Vectorize request before its next lease check.
 * - To minimize this window, Arca enforces strict lease ownership assertions:
 *   1. Immediately before every remote Vectorize mutation (upsert or delete).
 *   2. Immediately before every D1 database write or commit.
 *   3. Immediately before every compensation rollback or vector restoration.
 *   4. Immediately before every post-commit stale chunk pruning step.
 * - External writes (Cloudflare Dashboard, Wrangler CLI, or external API keys) are NOT
 *   coordinated by this D1 lease and must be strictly prohibited during active ingestion.
 */

export const DEFAULT_INGESTION_LOCK_ID = 'arca_ingestion_primary' as const
export const DEFAULT_LEASE_TTL_MS = 30_000 as const
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 10_000 as const

export class LockAcquisitionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LockAcquisitionError'
  }
}

export class LockLostError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LockLostError'
  }
}

export class LockRenewalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LockRenewalError'
  }
}

export class LockReleaseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LockReleaseError'
  }
}

/**
 * Detects transient SQLite lock contention errors across Node node:sqlite and Cloudflare D1.
 */
export function isSqliteBusyError(err: unknown): boolean {
  if (!err) return false
  const msg = err instanceof Error ? err.message : String(err)
  return (
    /database is locked/i.test(msg) ||
    /SQLITE_BUSY/i.test(msg) ||
    /d1.*(?:locked|busy)/i.test(msg) ||
    /sqlite.*(?:locked|busy)/i.test(msg)
  )
}

export interface IngestionLease {
  readonly lockId: string
  readonly ownerId: string
  readonly generation: number
  readonly acquiredAt: number
  readonly renewedAt: number
  readonly expiresAt: number
}

export interface IngestionLeaseProvider {
  acquireLease(options?: {
    readonly lockId?: string
    readonly ownerId?: string
    readonly ttlMs?: number
  }): Promise<IngestionLease>

  renewLease(
    lease: IngestionLease,
    options?: {
      readonly ttlMs?: number
    }
  ): Promise<IngestionLease>

  releaseLease(lease: IngestionLease): Promise<void>

  getLease(lockId?: string): Promise<IngestionLease | null>

  assertLeaseValid(lease: IngestionLease): Promise<void>
}

interface D1LockRow {
  readonly lock_id: string
  readonly owner_id: string
  readonly generation: number
  readonly acquired_at: number
  readonly renewed_at: number
  readonly expires_at: number
}

export interface D1IngestionLeaseProviderOptions {
  readonly lockId?: string
  readonly executeD1Query: <T = unknown>(
    sql: string,
    params: readonly (string | number | null)[]
  ) => Promise<readonly T[]>
  readonly maxRetries?: number
  readonly retryBackoffMs?: number
}

/**
 * Cloudflare D1-backed distributed lease provider using atomic SQLite UPSERT.
 */
export class D1IngestionLeaseProvider implements IngestionLeaseProvider {
  private readonly defaultLockId: string
  private readonly executeD1Query: <T = unknown>(
    sql: string,
    params: readonly (string | number | null)[]
  ) => Promise<readonly T[]>
  private readonly maxRetries: number
  private readonly retryBackoffMs: number

  constructor(options: D1IngestionLeaseProviderOptions) {
    this.defaultLockId = options.lockId ?? DEFAULT_INGESTION_LOCK_ID
    this.executeD1Query = options.executeD1Query
    this.maxRetries = options.maxRetries ?? 3
    this.retryBackoffMs = options.retryBackoffMs ?? 25
  }

  private async executeWithRetry<T = unknown>(
    sql: string,
    params: readonly (string | number | null)[]
  ): Promise<readonly T[]> {
    let attempt = 0
    while (true) {
      try {
        return await this.executeD1Query<T>(sql, params)
      } catch (err) {
        attempt++
        if (isSqliteBusyError(err) && attempt <= this.maxRetries) {
          const jitter = Math.random() * 10
          const delay = this.retryBackoffMs * (2 ** (attempt - 1)) + jitter
          await new Promise((resolve) => setTimeout(resolve, delay))
          continue
        }
        throw err
      }
    }
  }

  async acquireLease(options?: {
    readonly lockId?: string
    readonly ownerId?: string
    readonly ttlMs?: number
  }): Promise<IngestionLease> {
    const lockId = options?.lockId ?? this.defaultLockId
    const ownerId =
      options?.ownerId ??
      `arca-${process.pid ?? 'proc'}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
    const ttlMs = options?.ttlMs ?? DEFAULT_LEASE_TTL_MS
    const now = Date.now()
    const expiresAt = now + ttlMs

    // Atomic SQLite UPSERT with RETURNING:
    // If no row exists, inserts with generation=1.
    // If row exists, updates ONLY IF existing lease has expired (expires_at < now).
    const upsertSql = `
      INSERT INTO ingestion_locks (lock_id, owner_id, generation, acquired_at, renewed_at, expires_at)
      VALUES (?, ?, 1, ?, ?, ?)
      ON CONFLICT(lock_id) DO UPDATE SET
        owner_id = excluded.owner_id,
        generation = ingestion_locks.generation + 1,
        acquired_at = excluded.acquired_at,
        renewed_at = excluded.renewed_at,
        expires_at = excluded.expires_at
      WHERE ingestion_locks.expires_at < ?
      RETURNING lock_id, owner_id, generation, acquired_at, renewed_at, expires_at;
    `
    const upsertRows = await this.executeWithRetry<D1LockRow>(upsertSql, [
      lockId,
      ownerId,
      now,
      now,
      expiresAt,
      now,
    ])

    let current = upsertRows[0]

    // If RETURNING was empty, inspect the current lock state:
    // 1. The lock is held by an active owner (WHERE clause evaluated to false)
    // 2. Or the database driver/mock executed without RETURNING support
    // 3. Or an idempotent retry occurred where ownerId was already set by a previous attempt
    if (!current) {
      const rows = await this.executeWithRetry<D1LockRow>(
        `SELECT lock_id, owner_id, generation, acquired_at, renewed_at, expires_at FROM ingestion_locks WHERE lock_id = ? LIMIT 1;`,
        [lockId]
      )
      current = rows[0]
    }

    if (!current || current.owner_id !== ownerId || current.expires_at <= now) {
      const activeOwner = current ? current.owner_id : 'unknown'
      const activeGen = current ? current.generation : 0
      const remainingMs = current ? Math.max(0, current.expires_at - now) : 0
      throw new LockAcquisitionError(
        `Failed to acquire ingestion lease for '${lockId}': currently held by active owner '${activeOwner}' (generation ${activeGen}, expires in ${remainingMs}ms). Overlapping ingestion execution prohibited.`
      )
    }

    return {
      lockId: current.lock_id,
      ownerId: current.owner_id,
      generation: current.generation,
      acquiredAt: current.acquired_at,
      renewedAt: current.renewed_at,
      expiresAt: current.expires_at,
    }
  }

  async renewLease(
    lease: IngestionLease,
    options?: {
      readonly ttlMs?: number
    }
  ): Promise<IngestionLease> {
    const ttlMs = options?.ttlMs ?? DEFAULT_LEASE_TTL_MS
    const now = Date.now()
    const newExpiresAt = now + ttlMs

    // Conditional UPDATE with RETURNING: only succeeds if owner and generation match AND lease is not already expired
    const updateSql = `
      UPDATE ingestion_locks
      SET renewed_at = ?,
          expires_at = ?
      WHERE lock_id = ?
        AND owner_id = ?
        AND generation = ?
        AND (expires_at >= (unixepoch() * 1000) AND expires_at >= ?)
      RETURNING lock_id, owner_id, generation, acquired_at, renewed_at, expires_at;
    `
    const updateRows = await this.executeWithRetry<D1LockRow>(updateSql, [
      now,
      newExpiresAt,
      lease.lockId,
      lease.ownerId,
      lease.generation,
      now,
    ])

    let current = updateRows[0]

    if (!current) {
      const rows = await this.executeWithRetry<D1LockRow>(
        `SELECT lock_id, owner_id, generation, acquired_at, renewed_at, expires_at FROM ingestion_locks WHERE lock_id = ? LIMIT 1;`,
        [lease.lockId]
      )
      const inspected = rows[0]

      if (
        !inspected ||
        inspected.owner_id !== lease.ownerId ||
        inspected.generation !== lease.generation ||
        inspected.expires_at < newExpiresAt
      ) {
        throw new LockRenewalError(
          `Failed to renew ingestion lease for '${lease.lockId}': lease was lost or expired (expected owner '${lease.ownerId}', gen ${lease.generation}; found owner '${inspected?.owner_id ?? 'none'}', gen ${inspected?.generation ?? 0}).`
        )
      }
      current = inspected
    }

    return {
      lockId: current.lock_id,
      ownerId: current.owner_id,
      generation: current.generation,
      acquiredAt: current.acquired_at,
      renewedAt: current.renewed_at,
      expiresAt: current.expires_at,
    }
  }

  async releaseLease(lease: IngestionLease): Promise<void> {
    const now = Date.now()
    // Conditional DELETE with RETURNING: never releases another owner's, newer generation's, or expired lease
    const deleteSql = `
      DELETE FROM ingestion_locks
      WHERE lock_id = ?
        AND owner_id = ?
        AND generation = ?
        AND (expires_at >= (unixepoch() * 1000) AND expires_at >= ?)
      RETURNING lock_id;
    `
    const deleteRows = await this.executeWithRetry<{ readonly lock_id: string }>(deleteSql, [
      lease.lockId,
      lease.ownerId,
      lease.generation,
      now,
    ])

    if (deleteRows.length === 0) {
      const rows = await this.executeWithRetry<D1LockRow>(
        `SELECT lock_id, owner_id, generation, expires_at FROM ingestion_locks WHERE lock_id = ? LIMIT 1;`,
        [lease.lockId]
      )
      const current = rows[0]

      if (!current) {
        throw new LockReleaseError(
          `Failed to release ingestion lease for '${lease.lockId}': lease does not exist or was already released.`
        )
      }

      if (current.owner_id !== lease.ownerId || current.generation !== lease.generation) {
        throw new LockReleaseError(
          `Failed to release ingestion lease for '${lease.lockId}': lease was superseded by owner '${current.owner_id}' (generation ${current.generation}, expected '${lease.ownerId}' generation ${lease.generation}). Stale release prohibited.`
        )
      }

      if (current.expires_at < now) {
        throw new LockReleaseError(
          `Failed to release ingestion lease for '${lease.lockId}': lease has already expired (expired at ${current.expires_at}, current ${now}). Stale release prohibited.`
        )
      }
    }
  }

  async getLease(lockId?: string): Promise<IngestionLease | null> {
    const targetLockId = lockId ?? this.defaultLockId
    const rows = await this.executeD1Query<D1LockRow>(
      `SELECT lock_id, owner_id, generation, acquired_at, renewed_at, expires_at FROM ingestion_locks WHERE lock_id = ? LIMIT 1;`,
      [targetLockId]
    )
    const current = rows[0]
    if (!current) return null
    return {
      lockId: current.lock_id,
      ownerId: current.owner_id,
      generation: current.generation,
      acquiredAt: current.acquired_at,
      renewedAt: current.renewed_at,
      expiresAt: current.expires_at,
    }
  }

  async assertLeaseValid(lease: IngestionLease): Promise<void> {
    const current = await this.getLease(lease.lockId)
    const now = Date.now()

    if (!current) {
      throw new LockLostError(
        `Ingestion lease '${lease.lockId}' no longer exists in D1. Write aborted.`
      )
    }

    if (current.ownerId !== lease.ownerId || current.generation !== lease.generation) {
      throw new LockLostError(
        `Ingestion lease '${lease.lockId}' was superseded by owner '${current.ownerId}' (gen ${current.generation}, expected '${lease.ownerId}' gen ${lease.generation}). Write aborted.`
      )
    }

    if (current.expiresAt <= now) {
      throw new LockLostError(
        `Ingestion lease '${lease.lockId}' has expired (expired at ${current.expiresAt}, current time ${now}). Write aborted.`
      )
    }
  }
}

/**
 * In-memory distributed lease provider for testing and dry-run execution.
 */
export class MemoryIngestionLeaseProvider implements IngestionLeaseProvider {
  private readonly locks = new Map<string, IngestionLease>()
  private readonly defaultLockId: string

  constructor(defaultLockId = DEFAULT_INGESTION_LOCK_ID) {
    this.defaultLockId = defaultLockId
  }

  async acquireLease(options?: {
    readonly lockId?: string
    readonly ownerId?: string
    readonly ttlMs?: number
  }): Promise<IngestionLease> {
    const lockId = options?.lockId ?? this.defaultLockId
    const ownerId =
      options?.ownerId ??
      `arca-mem-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
    const ttlMs = options?.ttlMs ?? DEFAULT_LEASE_TTL_MS
    const now = Date.now()
    const expiresAt = now + ttlMs

    const existing = this.locks.get(lockId)
    if (existing && existing.expiresAt >= now && existing.ownerId !== ownerId) {
      const remainingMs = existing.expiresAt - now
      throw new LockAcquisitionError(
        `Failed to acquire ingestion lease for '${lockId}': currently held by active owner '${existing.ownerId}' (generation ${existing.generation}, expires in ${remainingMs}ms). Overlapping ingestion execution prohibited.`
      )
    }

    const generation = existing ? existing.generation + 1 : 1
    const newLease: IngestionLease = {
      lockId,
      ownerId,
      generation,
      acquiredAt: now,
      renewedAt: now,
      expiresAt,
    }
    this.locks.set(lockId, newLease)
    return newLease
  }

  async renewLease(
    lease: IngestionLease,
    options?: {
      readonly ttlMs?: number
    }
  ): Promise<IngestionLease> {
    const ttlMs = options?.ttlMs ?? DEFAULT_LEASE_TTL_MS
    const now = Date.now()
    const existing = this.locks.get(lease.lockId)

    if (
      !existing ||
      existing.ownerId !== lease.ownerId ||
      existing.generation !== lease.generation ||
      existing.expiresAt < now
    ) {
      throw new LockRenewalError(
        `Failed to renew ingestion lease for '${lease.lockId}': lease was lost or expired (expected owner '${lease.ownerId}', gen ${lease.generation}; found owner '${existing?.ownerId ?? 'none'}', gen ${existing?.generation ?? 0}).`
      )
    }

    const renewedLease: IngestionLease = {
      ...existing,
      renewedAt: now,
      expiresAt: now + ttlMs,
    }
    this.locks.set(lease.lockId, renewedLease)
    return renewedLease
  }

  async releaseLease(lease: IngestionLease): Promise<void> {
    const existing = this.locks.get(lease.lockId)
    const now = Date.now()

    if (!existing) {
      throw new LockReleaseError(
        `Failed to release ingestion lease for '${lease.lockId}': lease does not exist or was already released.`
      )
    }

    if (existing.ownerId !== lease.ownerId || existing.generation !== lease.generation) {
      throw new LockReleaseError(
        `Failed to release ingestion lease for '${lease.lockId}': lease was superseded by owner '${existing.ownerId}' (generation ${existing.generation}, expected '${lease.ownerId}' generation ${lease.generation}). Stale release prohibited.`
      )
    }

    if (existing.expiresAt < now) {
      throw new LockReleaseError(
        `Failed to release ingestion lease for '${lease.lockId}': lease has already expired (expired at ${existing.expiresAt}, current ${now}). Stale release prohibited.`
      )
    }

    this.locks.delete(lease.lockId)
  }

  async getLease(lockId?: string): Promise<IngestionLease | null> {
    const targetLockId = lockId ?? this.defaultLockId
    return this.locks.get(targetLockId) ?? null
  }

  async assertLeaseValid(lease: IngestionLease): Promise<void> {
    const existing = this.locks.get(lease.lockId)
    const now = Date.now()

    if (!existing) {
      throw new LockLostError(
        `Ingestion lease '${lease.lockId}' no longer exists. Write aborted.`
      )
    }

    if (existing.ownerId !== lease.ownerId || existing.generation !== lease.generation) {
      throw new LockLostError(
        `Ingestion lease '${lease.lockId}' was superseded by owner '${existing.ownerId}' (gen ${existing.generation}, expected '${lease.ownerId}' gen ${lease.generation}). Write aborted.`
      )
    }

    if (existing.expiresAt <= now) {
      throw new LockLostError(
        `Ingestion lease '${lease.lockId}' has expired (expired at ${existing.expiresAt}, current time ${now}). Write aborted.`
      )
    }
  }
}

export interface IngestionLeaseManagerOptions {
  readonly provider: IngestionLeaseProvider
  readonly lockId?: string
  readonly ownerId?: string
  readonly ttlMs?: number
  readonly heartbeatIntervalMs?: number
  readonly onLeaseLost?: (error: Error) => void
}

/**
 * IngestionLeaseManager coordinates the active lifecycle of an ingestion lease:
 * - Atomic initial acquisition
 * - Periodic background heartbeat renewals during long-running embedding/persistence stages
 * - Fast synchronous/asynchronous lease validity checks before writes
 * - Safe release in a finally block without masking pipeline errors
 */
export class IngestionLeaseManager {
  private readonly provider: IngestionLeaseProvider
  private readonly lockId: string
  private readonly ownerId?: string
  private readonly ttlMs: number
  private readonly heartbeatIntervalMs: number
  private readonly onLeaseLost?: (error: Error) => void

  private currentLease: IngestionLease | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private isLost = false
  private lostReason: string | null = null

  constructor(options: IngestionLeaseManagerOptions) {
    this.provider = options.provider
    this.lockId = options.lockId ?? DEFAULT_INGESTION_LOCK_ID
    this.ownerId = options.ownerId
    this.ttlMs = options.ttlMs ?? DEFAULT_LEASE_TTL_MS
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS
    this.onLeaseLost = options.onLeaseLost
  }

  /**
   * Acquires the lease atomically and initiates background heartbeat renewals.
   * Throws LockAcquisitionError if another process holds the lease.
   */
  async start(): Promise<IngestionLease> {
    this.currentLease = await this.provider.acquireLease({
      lockId: this.lockId,
      ownerId: this.ownerId,
      ttlMs: this.ttlMs,
    })
    this.isLost = false
    this.lostReason = null

    // Start background heartbeat
    this.heartbeatTimer = setInterval(async () => {
      if (!this.currentLease || this.isLost) {
        this.clearHeartbeat()
        return
      }
      try {
        const leaseBeforeRenew = this.currentLease
        const renewed = await this.provider.renewLease(leaseBeforeRenew, {
          ttlMs: this.ttlMs,
        })
        if (this.currentLease && !this.isLost) {
          this.currentLease = renewed
        }
      } catch (renewErr) {
        if (!this.currentLease) {
          // Lease was already released by stop(); heartbeat error is expected
          return
        }
        this.isLost = true
        this.lostReason = renewErr instanceof Error ? renewErr.message : String(renewErr)
        this.clearHeartbeat()
        if (this.onLeaseLost) {
          this.onLeaseLost(renewErr instanceof Error ? renewErr : new Error(this.lostReason))
        }
      }
    }, this.heartbeatIntervalMs)

    // Ensure timer does not prevent Node process from exiting
    if (this.heartbeatTimer && typeof this.heartbeatTimer === 'object' && 'unref' in this.heartbeatTimer) {
      this.heartbeatTimer.unref()
    }

    return this.currentLease
  }

  /**
   * Fast assertions verifying lease ownership. Must be called before any remote
   * mutation or database write.
   */
  assertValid(): void {
    if (this.isLost) {
      throw new LockLostError(
        `Ingestion lease lost: ${this.lostReason ?? 'Heartbeat renewal failed or lease superseded.'}`
      )
    }

    if (!this.currentLease) {
      throw new LockLostError('Ingestion lease has not been acquired.')
    }

    if (Date.now() >= this.currentLease.expiresAt) {
      this.isLost = true
      this.lostReason = `Lease expired at ${this.currentLease.expiresAt}`
      this.clearHeartbeat()
      throw new LockLostError(
        `Ingestion lease expired (deadline ${this.currentLease.expiresAt}, current ${Date.now()}). Write aborted to prevent split-brain execution.`
      )
    }
  }

  /**
   * Explicitly validates the lease against the remote D1 store.
   */
  async assertValidRemote(): Promise<void> {
    this.assertValid()
    if (this.currentLease) {
      await this.provider.assertLeaseValid(this.currentLease)
    }
  }

  /**
   * Releases the lease and terminates heartbeat.
   * Never masks an existing error.
   */
  async stop(): Promise<void> {
    this.clearHeartbeat()
    const leaseToRelease = this.currentLease
    this.currentLease = null
    if (leaseToRelease && !this.isLost) {
      try {
        await this.provider.releaseLease(leaseToRelease)
      } catch (err) {
        this.isLost = true
        this.lostReason = err instanceof Error ? err.message : String(err)
        console.error('Warning: Failed to release ingestion lease during cleanup:', err)
        throw err
      }
    }
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  getLease(): IngestionLease | null {
    return this.currentLease
  }

  isLeaseLost(): boolean {
    return this.isLost
  }

  getLostReason(): string | null {
    return this.lostReason
  }
}
