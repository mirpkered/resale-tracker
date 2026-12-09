import type { TrackerData } from './domain'

export const WORKSPACE_KEY = 'resale-tracker-workspace-v2'
export const RECOVERY_BACKUP_KEY = 'resale-tracker-recovery-backups-v1'
const RECOVERY_DB_NAME = 'resale-tracker-recovery-v1'
const RECOVERY_STORE_NAME = 'backups'
const MAX_RECOVERY_BACKUPS = 5
const EXPLICIT_SIGN_OUT_KEY = 'resale-tracker-explicit-sign-out-v1'
let localPersistenceVerified = false
export interface SyncBatch { format: 'resale-tracker-sync-batch'; schemaVersion: '1.0'; batchId: string; baseRevision: number; createdAt: string; data: TrackerData }
export interface PendingBatchMetadata { format: 'resale-tracker-sync-batch'; schemaVersion: '1.0'; batchId: string; baseRevision: number; createdAt: string; payloadFingerprint: string }
export interface RemoteDocument { schemaVersion: '2.0'; revision: number; updatedAt: string; importedBatches: Array<{ batchId: string }>; data: TrackerData }
export interface LocalWorkspace { data: TrackerData; baseRevision: number; baseline?: string; pendingBatch?: PendingBatchMetadata; remoteCandidate?: string; lastConfirmedAt?: string; recoveryRequired?: boolean; unreadableLocalData?: boolean }
export interface LocalBackup { format: 'resale-tracker-local-backup'; schemaVersion: '1.0'; exportedAt: string; data: TrackerData }
export interface LocalRecoveryBackup { format: 'resale-tracker-recovery-backup'; schemaVersion: '1.0'; savedAt: string; reason: string; workspace: LocalWorkspace }
export interface RecoveryArchiveEntry { key: string; backup: LocalRecoveryBackup }
export interface RecoveryArchiveExport { format: 'resale-tracker-recovery-archive'; schemaVersion: '1.0'; exportedAt: string; backups: LocalRecoveryBackup[] }
export const blankData = (): TrackerData => ({ lots: [], items: [], sales: [], expenses: [], credit: [], platforms: [] })
const serialize = (data: TrackerData) => JSON.stringify(data)

export class BrowserStorageError extends Error {
  constructor(message: string, readonly quotaExceeded: boolean, options?: ErrorOptions) { super(message, options); this.name = 'BrowserStorageError' }
}
let localPersistenceIssue: BrowserStorageError | null = null

function isQuotaException(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const candidate = error as { name?: string; code?: number; message?: string }
  return candidate.name === 'QuotaExceededError' || candidate.name === 'NS_ERROR_DOM_QUOTA_REACHED' || candidate.code === 22 || candidate.code === 1014 || /quota(?:.*exceed|.*full)|storage.*full/i.test(candidate.message ?? '')
}

export function isBrowserStorageError(error: unknown): error is BrowserStorageError { return error instanceof BrowserStorageError }
export function isLocalPersistenceVerified(): boolean { return localPersistenceVerified }
export function getLocalPersistenceIssue(): BrowserStorageError | null { return localPersistenceIssue }

function fingerprint(data: TrackerData): string {
  const text = serialize(data)
  let first = 0x811c9dc5, second = 0x9e3779b9
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    first = Math.imul(first ^ code, 0x01000193)
    second = Math.imul(second ^ code, 0x85ebca6b)
  }
  return `${text.length}:${(first >>> 0).toString(16)}${(second >>> 0).toString(16)}`
}

function pendingMetadata(pending: PendingBatchMetadata | (SyncBatch & { payloadFingerprint?: string }), currentData: TrackerData): PendingBatchMetadata {
  const payload = 'data' in pending ? pending.data : undefined
  return { format: 'resale-tracker-sync-batch', schemaVersion: '1.0', batchId: pending.batchId, baseRevision: pending.baseRevision, createdAt: pending.createdAt, payloadFingerprint: pending.payloadFingerprint ?? fingerprint(payload ?? currentData) }
}

function compactWorkspace(workspace: LocalWorkspace): LocalWorkspace {
  if (!workspace.pendingBatch) return workspace
  return { ...workspace, pendingBatch: pendingMetadata(workspace.pendingBatch as PendingBatchMetadata & { data?: TrackerData }, workspace.data) }
}

function makeEmptyWorkspace(): LocalWorkspace {
  const data = blankData()
  return { data, baseRevision: 0, baseline: serialize(data) }
}
export function hasExplicitlySignedOut(): boolean { try { return localStorage.getItem(EXPLICIT_SIGN_OUT_KEY) === '1' } catch { return false } }
export function rememberSignOut(): void { try { localStorage.setItem(EXPLICIT_SIGN_OUT_KEY, '1') } catch { /* Session cookie remains the authoritative sign-out. */ } }
export function clearRememberedSignOut(): void { try { localStorage.removeItem(EXPLICIT_SIGN_OUT_KEY) } catch { /* Session cookie remains the authoritative sign-in. */ } }

export function loadWorkspace(): LocalWorkspace {
  let saved: string | null = null
  localPersistenceVerified = false
  localPersistenceIssue = null
  try {
    saved = localStorage.getItem(WORKSPACE_KEY)
    if (saved) {
      const workspace = JSON.parse(saved) as LocalWorkspace & { mode?: string }
      if (workspace.mode === 'demo') {
        // Older builds used this marker to suppress demo records by replacing
        // the workspace with an empty one. Keep the actual bytes and records;
        // mark them for explicit review instead of discarding data at startup.
        if (workspace.data && Number.isSafeInteger(workspace.baseRevision)) {
          delete workspace.mode
          workspace.recoveryRequired = true
          localPersistenceVerified = true
          return workspace
        }
      }
      if ((workspace.mode === undefined || workspace.mode === 'personal') && workspace.data && Number.isSafeInteger(workspace.baseRevision)) {
        delete workspace.mode
        // Keep old local records intact when an older client did not persist a
        // baseline. An unknown baseline is not proof that local data is clean.
        if (typeof workspace.baseline !== 'string') workspace.recoveryRequired = true
        localPersistenceVerified = true
        const compact = compactWorkspace(workspace)
        if (JSON.stringify(compact) !== JSON.stringify(workspace)) { try { saveWorkspace(compact) } catch (error) { localPersistenceIssue = error instanceof BrowserStorageError ? error : new BrowserStorageError('The validated local snapshot could not be compacted; its original copy remains in place.', isQuotaException(error), { cause: error }) } }
        return compact
      }
      // Preserve any unrecognized on-device document for manual recovery.
      localPersistenceVerified = false
      localPersistenceIssue = new BrowserStorageError('The saved local workspace has an unrecognized format. Its original contents were left in place for recovery.', false)
      return { ...makeEmptyWorkspace(), recoveryRequired: true, unreadableLocalData: true }
    }
  } catch {
    localPersistenceVerified = false
    localPersistenceIssue = new BrowserStorageError('The saved local workspace could not be read or validated. Its original contents were left in place for recovery.', false)
    // If stored JSON cannot be read or parsed, never replace it with an empty workspace.
    return { ...makeEmptyWorkspace(), recoveryRequired: true, unreadableLocalData: true }
  }
  const workspace = makeEmptyWorkspace()
  try { saveWorkspace(workspace) } catch { localPersistenceVerified = false /* An empty in-memory workspace is safe; no existing snapshot is overwritten. */ }
  return workspace
}
export function saveWorkspace(workspace: LocalWorkspace) {
  if (workspace.unreadableLocalData) throw new BrowserStorageError('The stored local workspace could not be decoded. Its original bytes were left untouched; an empty snapshot was not saved.', false)
  try { localStorage.setItem(WORKSPACE_KEY, JSON.stringify(compactWorkspace(workspace))); localPersistenceVerified = true; localPersistenceIssue = null }
  catch (error) {
    localPersistenceVerified = false
    const quota = isQuotaException(error)
    localPersistenceIssue = new BrowserStorageError(quota ? 'This iPhone’s browser storage is full.' : 'The browser could not save this workspace.', quota, { cause: error })
    throw localPersistenceIssue
  }
}
export function workspaceWithLocalData(workspace: LocalWorkspace, data: TrackerData): LocalWorkspace { return { ...workspace, data } }
export function exportLocalBackup(workspace: LocalWorkspace, exportedAt = new Date().toISOString()): LocalBackup {
  if (workspace.unreadableLocalData) throw new Error('The local workspace could not be decoded, so no empty backup was generated. Its original stored bytes were left untouched.')
  parseRemoteDocument(JSON.stringify({ schemaVersion: '2.0', revision: workspace.baseRevision, updatedAt: exportedAt, importedBatches: [], data: workspace.data }))
  return { format: 'resale-tracker-local-backup', schemaVersion: '1.0', exportedAt, data: workspace.data }
}
export function parseLocalBackup(text: string): LocalBackup {
  const backup = JSON.parse(text) as LocalBackup
  if (backup?.format !== 'resale-tracker-local-backup' || backup.schemaVersion !== '1.0' || !backup.data || typeof backup.exportedAt !== 'string') throw new Error('This is not a supported Resale Tracker local backup.')
  parseRemoteDocument(JSON.stringify({ schemaVersion: '2.0', revision: 0, updatedAt: backup.exportedAt, importedBatches: [], data: backup.data }))
  return backup
}
export function createEmptyWorkspace(): LocalWorkspace {
  const data = blankData()
  const workspace: LocalWorkspace = { data, baseRevision: 0, baseline: serialize(data) }
  saveWorkspace(workspace)
  return workspace
}
export function withLocalData(workspace: LocalWorkspace, data: TrackerData): LocalWorkspace {
  const next = { ...workspace, data }
  saveWorkspace(next)
  return next
}
export function isWorkspaceDirty(workspace: LocalWorkspace) { return workspace.recoveryRequired === true || typeof workspace.baseline !== 'string' || serialize(workspace.data) !== workspace.baseline }
function recoveryBackup(workspace: LocalWorkspace, reason: string, savedAt: string): LocalRecoveryBackup {
  if (workspace.unreadableLocalData) throw new Error('The local workspace could not be decoded. No empty recovery copy was created and the original storage was left untouched.')
  const copy = compactWorkspace(JSON.parse(JSON.stringify(workspace)) as LocalWorkspace)
  const backup: LocalRecoveryBackup = { format: 'resale-tracker-recovery-backup', schemaVersion: '1.0', savedAt, reason, workspace: copy }
  parseRemoteDocument(JSON.stringify({ schemaVersion: '2.0', revision: copy.baseRevision, updatedAt: savedAt, importedBatches: [], data: copy.data }))
  if (copy.baseline !== undefined) {
    let baseline: TrackerData
    try { baseline = JSON.parse(copy.baseline) as TrackerData } catch (error) { throw new Error('A recovery snapshot has an unreadable sync baseline; existing copies were left untouched.', { cause: error }) }
    parseRemoteDocument(JSON.stringify({ schemaVersion: '2.0', revision: copy.baseRevision, updatedAt: savedAt, importedBatches: [], data: baseline }))
  }
  if (copy.remoteCandidate) parseRemoteDocument(copy.remoteCandidate)
  const pending = copy.pendingBatch
  if (pending && (!pending.batchId || !Number.isSafeInteger(pending.baseRevision) || typeof pending.createdAt !== 'string' || typeof pending.payloadFingerprint !== 'string')) throw new Error('A recovery snapshot has invalid pending synchronization metadata; existing copies were left untouched.')
  return backup
}

function sameRecoveryPoint(a: LocalRecoveryBackup, b: LocalRecoveryBackup): boolean {
  return a.workspace.baseRevision === b.workspace.baseRevision && a.workspace.baseline === b.workspace.baseline && serialize(a.workspace.data) === serialize(b.workspace.data) && JSON.stringify(a.workspace.pendingBatch) === JSON.stringify(b.workspace.pendingBatch) && a.workspace.recoveryRequired === b.workspace.recoveryRequired
}

interface RecoveryRow { key: string; backup: LocalRecoveryBackup }
interface StoredRecoveryRow { key: string; encoding: 'gzip' | 'json'; payload: Uint8Array | string; backup?: LocalRecoveryBackup }
function openRecoveryDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB is unavailable.')); return }
    let request: IDBOpenDBRequest
    try { request = indexedDB.open(RECOVERY_DB_NAME, 1) } catch (error) { reject(error); return }
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(RECOVERY_STORE_NAME)) request.result.createObjectStore(RECOVERY_STORE_NAME, { keyPath: 'key' }) }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Could not open the local recovery archive.'))
    request.onblocked = () => reject(new Error('The local recovery archive is busy in another app tab.'))
  })
}
function readRecoveryRows(db: IDBDatabase): Promise<RecoveryRow[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(RECOVERY_STORE_NAME, 'readonly'), request = tx.objectStore(RECOVERY_STORE_NAME).getAll()
    request.onsuccess = () => { void Promise.all((request.result as StoredRecoveryRow[]).map(decodeRecoveryRow)).then(resolve,reject) }
    request.onerror = () => reject(request.error ?? new Error('Could not read local recovery records.'))
    tx.onabort = () => reject(tx.error ?? new Error('The recovery archive read was interrupted.'))
  })
}
function addAndRotateRecoveryRows(db: IDBDatabase, additions: RecoveryRow[]): Promise<void> {
  return Promise.all(additions.map(encodeRecoveryRow)).then((storedAdditions) => new Promise((resolve, reject) => {
    let tx: IDBTransaction
    try { tx = db.transaction(RECOVERY_STORE_NAME, 'readwrite') } catch (error) { reject(error); return }
    const store = tx.objectStore(RECOVERY_STORE_NAME), request = store.getAll()
    request.onsuccess = () => {
      try {
        const existing = request.result as StoredRecoveryRow[]
        const byKey = new Map(existing.map((row) => [row.key, row]))
        for (const row of storedAdditions) byKey.set(row.key, row)
        // Recovery keys begin with their ISO savedAt timestamp. Sorting and
        // pruning inside this read-write transaction prevents tabs from
        // rotating based on stale reads and losing each other's new snapshot.
        const retained = [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key)).slice(-MAX_RECOVERY_BACKUPS)
        const retainedKeys = new Set(retained.map((row) => row.key))
        for (const row of existing) if (!retainedKeys.has(row.key)) store.delete(row.key)
        for (const row of storedAdditions) if (retainedKeys.has(row.key)) store.put(row)
      } catch (error) { try { tx.abort() } catch { /* The transaction may already be aborting. */ } reject(error) }
    }
    request.onerror = () => { try { tx.abort() } catch { /* The transaction may already be aborting. */ } reject(request.error ?? new Error('Could not read the recovery archive for rotation.')) }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Could not rotate the local recovery archive.'))
    tx.onabort = () => reject(tx.error ?? new Error('The recovery archive rotation was interrupted.'))
  }))
}
async function encodeRecoveryRow(row: RecoveryRow): Promise<StoredRecoveryRow> {
  const json = JSON.stringify(row.backup)
  if (typeof CompressionStream !== 'undefined') {
    try {
      const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))
      const bytes = new Uint8Array(await new Response(stream).arrayBuffer())
      if (bytes.byteLength < json.length) return { key: row.key, encoding: 'gzip', payload: bytes }
    } catch { /* Store a validated plain JSON copy if built-in compression is unavailable. */ }
  }
  return { key: row.key, encoding: 'json', payload: json }
}
async function decodeRecoveryRow(row: StoredRecoveryRow): Promise<RecoveryRow> {
  // Read the earlier IndexedDB shape written by a prerelease of this repair.
  if (row.backup) return { key: row.key, backup: row.backup }
  let json: string
  if (row.encoding === 'gzip' && row.payload instanceof Uint8Array && typeof DecompressionStream !== 'undefined') {
    const bytes = new Uint8Array(row.payload)
    const stream = new Blob([bytes.buffer as ArrayBuffer]).stream().pipeThrough(new DecompressionStream('gzip'))
    json = await new Response(stream).text()
  } else if (row.encoding === 'json' && typeof row.payload === 'string') json = row.payload
  else throw new Error('An IndexedDB recovery copy uses an unsupported encoding. Its source data was not changed.')
  const backup = JSON.parse(json) as LocalRecoveryBackup
  if (backup?.format !== 'resale-tracker-recovery-backup' || backup.schemaVersion !== '1.0' || !backup.workspace?.data) throw new Error('An IndexedDB recovery copy failed validation. Its source data was not changed.')
  recoveryBackup(backup.workspace, backup.reason, backup.savedAt)
  return { key: row.key, backup }
}
function archiveKey(backup: LocalRecoveryBackup): string {
  const baseline = backup.workspace.baseline ? JSON.parse(backup.workspace.baseline) as TrackerData : backup.workspace.data
  return `${backup.savedAt}:${backup.reason}:${backup.workspace.baseRevision}:${fingerprint(backup.workspace.data)}:${fingerprint(baseline)}:${backup.workspace.pendingBatch?.batchId ?? ''}`
}
function oldestFirst(a: RecoveryRow, b: RecoveryRow): number {
  const byDate = a.backup.savedAt.localeCompare(b.backup.savedAt)
  return byDate || a.key.localeCompare(b.key)
}
function newestRecoveryRows(rows: RecoveryRow[]): RecoveryRow[] {
  return [...rows].sort(oldestFirst).slice(-MAX_RECOVERY_BACKUPS)
}
function parseLegacyRecoveryBackups(): LocalRecoveryBackup[] {
  const raw = localStorage.getItem(RECOVERY_BACKUP_KEY)
  if (!raw) return []
  let value: unknown
  try { value = JSON.parse(raw) } catch (error) { throw new BrowserStorageError('Existing recovery copies could not be read. They were left untouched.', false, { cause: error }) }
  if (!Array.isArray(value)) throw new BrowserStorageError('Existing recovery copies have an unsupported format. They were left untouched.', false)
  return value.map((entry) => {
    if (entry?.format !== 'resale-tracker-recovery-backup' || entry.schemaVersion !== '1.0' || !entry.workspace?.data || !Number.isSafeInteger(entry.workspace.baseRevision)) throw new BrowserStorageError('An existing recovery copy failed validation. It was left untouched.', false)
    const result = recoveryBackup(entry.workspace, String(entry.reason ?? 'Earlier recovery'), String(entry.savedAt ?? ''))
    return result
  })
}

export async function migrateRecoveryBackupsToIndexedDb(): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false
  const legacy = parseLegacyRecoveryBackups()
  if (!legacy.length) return false
  const db = await openRecoveryDatabase()
  try {
    const stored = await readRecoveryRows(db)
    const combined = [...stored]
    for (const old of legacy) if (!combined.some((row) => sameRecoveryPoint(row.backup, old))) combined.push({ key: archiveKey(old), backup: old })
    const retained = newestRecoveryRows(combined)
    await addAndRotateRecoveryRows(db, retained)
    const verified = await readRecoveryRows(db)
    if (verified.length !== retained.length || retained.some((row) => !verified.some((entry) => entry.key === row.key && sameRecoveryPoint(entry.backup, row.backup)))) throw new Error('The retained recovery copies could not be fully verified in the new archive.')
    // Only remove the legacy copy after transactional write and read-back verification.
    localStorage.removeItem(RECOVERY_BACKUP_KEY)
    return true
  } finally { db.close() }
}

async function preserveRecoveryInIndexedDb(backup: LocalRecoveryBackup): Promise<LocalRecoveryBackup> {
  await migrateRecoveryBackupsToIndexedDb()
  const db = await openRecoveryDatabase()
  try {
    const rows = await readRecoveryRows(db)
    const duplicate = rows.find((row) => sameRecoveryPoint(row.backup, backup))
    if (duplicate) return duplicate.backup
    const row = { key: archiveKey(backup), backup }
    const next = [...rows, row]
    const retained = newestRecoveryRows(next)
    if (!retained.some((entry) => entry.key === row.key)) throw new Error('This recovery snapshot is older than the five newest snapshots and was not added.')
    await addAndRotateRecoveryRows(db, [row])
    const verified = await readRecoveryRows(db)
    if (verified.length > MAX_RECOVERY_BACKUPS || !verified.some((entry) => entry.key === row.key && sameRecoveryPoint(entry.backup, backup))) throw new Error('The recovery archive rotation could not be verified.')
    return backup
  } finally { db.close() }
}

async function preserveRecoveryInLocalStorage(backup: LocalRecoveryBackup): Promise<LocalRecoveryBackup> {
  const prior = parseLegacyRecoveryBackups()
  const duplicate = prior.find((entry) => sameRecoveryPoint(entry, backup))
  if (duplicate) return duplicate
  const next = [...prior, backup].sort((a, b) => a.savedAt.localeCompare(b.savedAt)).slice(-MAX_RECOVERY_BACKUPS)
  if (!next.some((entry) => sameRecoveryPoint(entry, backup))) throw new Error('This recovery snapshot is older than the five newest snapshots and was not added.')
  try { localStorage.setItem(RECOVERY_BACKUP_KEY, JSON.stringify(next)) }
  catch (error) { throw new BrowserStorageError(isQuotaException(error) ? 'Device storage is full; the recovery copy was not removed or replaced.' : 'Could not save a recovery copy; the existing inventory remains unchanged.', isQuotaException(error), { cause: error }) }
  const verified = parseLegacyRecoveryBackups()
  if (verified.length > MAX_RECOVERY_BACKUPS || !verified.some((entry) => sameRecoveryPoint(entry, backup))) throw new Error('The recovery archive rotation could not be verified.')
  return backup
}

export async function preserveLocalRecoveryBackup(workspace: LocalWorkspace, reason: string, savedAt = new Date().toISOString()): Promise<LocalRecoveryBackup> {
  const backup = recoveryBackup(workspace, reason, savedAt)
  try { return await preserveRecoveryInIndexedDb(backup) }
  catch (error) {
    if (typeof indexedDB !== 'undefined') throw error instanceof BrowserStorageError ? error : new BrowserStorageError(error instanceof Error ? error.message : 'Could not preserve a recoverable copy.', isQuotaException(error), { cause: error })
    return preserveRecoveryInLocalStorage(backup)
  }
}
export async function listLocalRecoveryBackups(): Promise<RecoveryArchiveEntry[]> {
  const legacy = parseLegacyRecoveryBackups().map((backup) => ({ key: archiveKey(backup), backup }))
  if (typeof indexedDB === 'undefined') return legacy.sort((a, b) => a.backup.savedAt.localeCompare(b.backup.savedAt))
  const db = await openRecoveryDatabase()
  try {
    const stored = await readRecoveryRows(db)
    const combined = [...stored]
    for (const old of legacy) if (!combined.some((row) => sameRecoveryPoint(row.backup, old.backup))) combined.push(old)
    return combined.sort((a, b) => a.backup.savedAt.localeCompare(b.backup.savedAt))
  } finally { db.close() }
}
export function exportRecoveryArchive(backups: LocalRecoveryBackup[], exportedAt = new Date().toISOString()): RecoveryArchiveExport {
  return { format: 'resale-tracker-recovery-archive', schemaVersion: '1.0', exportedAt, backups: backups.map((backup) => recoveryBackup(backup.workspace, backup.reason, backup.savedAt)) }
}
export async function removeLocalRecoveryBackup(entry: RecoveryArchiveEntry): Promise<void> {
  if (typeof indexedDB !== 'undefined') {
    const db = await openRecoveryDatabase()
    try {
      const rows = await readRecoveryRows(db)
      const matching = rows.filter((row) => row.key === entry.key || sameRecoveryPoint(row.backup, entry.backup))
      if (matching.length) {
        await new Promise<void>((resolve, reject) => {
          let tx: IDBTransaction
          try { tx = db.transaction(RECOVERY_STORE_NAME, 'readwrite') } catch (error) { reject(error); return }
          const store = tx.objectStore(RECOVERY_STORE_NAME)
          for (const row of matching) store.delete(row.key)
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(tx.error ?? new Error('Could not remove the selected recovery copy.'))
          tx.onabort = () => reject(tx.error ?? new Error('Recovery-copy removal was interrupted.'))
        })
        const verified = await readRecoveryRows(db)
        if (verified.some((row) => row.key === entry.key || sameRecoveryPoint(row.backup, entry.backup))) throw new Error('The selected recovery copy could not be verified as removed.')
      }
    } finally { db.close() }
  }
  const legacy = parseLegacyRecoveryBackups()
  const remaining = legacy.filter((backup) => !sameRecoveryPoint(backup, entry.backup))
  if (remaining.length !== legacy.length) {
    try {
      if (remaining.length) localStorage.setItem(RECOVERY_BACKUP_KEY, JSON.stringify(remaining))
      else localStorage.removeItem(RECOVERY_BACKUP_KEY)
    } catch (error) { throw new BrowserStorageError('The selected recovery copy could not be removed from local storage; its contents remain available.', isQuotaException(error), { cause: error }) }
    if (parseLegacyRecoveryBackups().some((backup) => sameRecoveryPoint(backup, entry.backup))) throw new Error('The selected legacy recovery copy could not be verified as removed.')
  }
}
export function adoptRemoteDocument(text: string, options: { persist?: boolean } = {}): LocalWorkspace {
  const remote = parseRemoteDocument(text), data = remote.data
  const next: LocalWorkspace = { data, baseRevision: remote.revision, baseline: serialize(data), lastConfirmedAt: remote.updatedAt }
  if (options.persist !== false) saveWorkspace(next)
  return next
}
export function exportPendingBatch(workspace: LocalWorkspace) {
  const payloadFingerprint = fingerprint(workspace.data)
  const prior = workspace.pendingBatch
  // A local quota failure may prevent persisting retry metadata. Derive the
  // identity from the base revision and payload so a restart retries the same
  // idempotency key. The remote audit timestamp is assigned by the Worker;
  // createdAt is stable request metadata, not the authoritative transaction time.
  const metadata = prior && prior.baseRevision === workspace.baseRevision && prior.payloadFingerprint === payloadFingerprint ? prior : { format: 'resale-tracker-sync-batch' as const, schemaVersion: '1.0' as const, batchId: `rt-r${workspace.baseRevision}-${payloadFingerprint}`, baseRevision: workspace.baseRevision, createdAt: workspace.lastConfirmedAt ?? '1970-01-01T00:00:00.000Z', payloadFingerprint }
  const next = { ...workspace, pendingBatch: metadata }
  const batch: SyncBatch = { format: metadata.format, schemaVersion: metadata.schemaVersion, batchId: metadata.batchId, baseRevision: metadata.baseRevision, createdAt: metadata.createdAt, data: workspace.data }
  return { workspace: next, batch }
}
export function receiveRemoteDocument(workspace: LocalWorkspace, text: string, options: { persist?: boolean } = {}): { workspace: LocalWorkspace; conflict: boolean; acknowledged: boolean } {
  const remote = parseRemoteDocument(text)
  const dirty = isWorkspaceDirty(workspace)
  const acknowledged = Boolean(workspace.pendingBatch && remote.importedBatches.some((entry: { batchId: string }) => entry.batchId === workspace.pendingBatch?.batchId))
  const pendingMatchesLocal = Boolean(workspace.pendingBatch && workspace.pendingBatch.payloadFingerprint === fingerprint(workspace.data))
  const localMatchesRemote = serialize(workspace.data) === serialize(remote.data)
  if ((dirty && (remote.revision !== workspace.baseRevision || serialize(remote.data) !== workspace.baseline) && !localMatchesRemote && !(acknowledged && pendingMatchesLocal)) || remote.revision < workspace.baseRevision) return { workspace: { ...workspace, remoteCandidate: text }, conflict: true, acknowledged: false }
  const data = remote.data
  const next: LocalWorkspace = { data, baseRevision: remote.revision, baseline: serialize(data), lastConfirmedAt: remote.updatedAt, pendingBatch: undefined, remoteCandidate: undefined }
  if (options.persist !== false) saveWorkspace(next)
  return { workspace: next, conflict: false, acknowledged }
}
export function discardLocalAndLoadRemote(workspace: LocalWorkspace, options: { persist?: boolean } = {}): LocalWorkspace {
  if (!workspace.remoteCandidate) throw new Error('There is no remote conflict document to load.')
  const remote = parseRemoteDocument(workspace.remoteCandidate)
  const data = remote.data
  const next: LocalWorkspace = { data, baseRevision: remote.revision, baseline: serialize(data), lastConfirmedAt: remote.updatedAt }
  if (options.persist !== false) saveWorkspace(next)
  return next
}

export function parseRemoteDocument(text: string): RemoteDocument {
  const remote = JSON.parse(text) as RemoteDocument
  if (remote?.schemaVersion !== '2.0' || !Number.isSafeInteger(remote.revision) || remote.revision < 0 || !remote.data || !Array.isArray(remote.importedBatches)) throw new Error('This is not a valid Resale Tracker v2 data document.')
  for (const key of ['lots', 'items', 'sales', 'expenses', 'credit', 'platforms'] as const) if (!Array.isArray(remote.data[key])) throw new Error(`Remote document is missing ${key}.`)
  const unique = (rows: Array<{id:string}>, label: string) => { const ids=new Set<string>(); for(const row of rows){if(!row.id||ids.has(row.id))throw new Error(`Remote document has a missing or duplicate ${label} ID.`);ids.add(row.id)}return ids }
  const cents=(value:number,label:string)=>{if(!Number.isSafeInteger(value)||value<0)throw new Error(`Remote document contains an invalid ${label} amount.`)}
  const lots=unique(remote.data.lots,'lot'),items=unique(remote.data.items,'item');unique(remote.data.sales,'sale');unique(remote.data.expenses,'expense');unique(remote.data.credit,'store credit');unique(remote.data.platforms,'platform')
  if(remote.data.ledgerTransactions!==undefined){if(!Array.isArray(remote.data.ledgerTransactions))throw new Error('Remote ledger transactions are invalid.');unique(remote.data.ledgerTransactions,'ledger transaction');const seen=new Set<string>();for(const transaction of remote.data.ledgerTransactions){const key=`${transaction.externalSource}:${transaction.externalId}`;if(!transaction.externalSource||!transaction.externalId||seen.has(key))throw new Error(`Remote ledger transaction has a duplicate or missing external ID: ${key}.`);seen.add(key);for(const field of ['grossCents','feesCents','expensesCents','receivedCents','creditCents','expectedCents'] as const)cents(transaction[field],`ledger ${field}`);cents(transaction.shippingCents??0,'ledger shipping');if(transaction.itemQuantities!==undefined&&(!Array.isArray(transaction.itemExternalIds)||transaction.itemQuantities.length!==transaction.itemExternalIds.length||transaction.itemQuantities.some((quantity)=>!Number.isSafeInteger(quantity)||quantity<1)))throw new Error(`Remote ledger transaction ${key} has invalid item quantities.`);for(const field of ['saleAllocatedCostCents','saleAllocatedProceedsCents'] as const)if(transaction[field]!==undefined&&(transaction[field]?.length!==(transaction.itemExternalIds??[]).length||transaction[field]?.some((amount)=>!Number.isSafeInteger(amount)||amount<0)))throw new Error(`Remote ledger transaction ${key} has invalid ${field}.`);if(transaction.itemUnitIds!==undefined&&(transaction.itemUnitIds.length!==(transaction.itemExternalIds??[]).length||transaction.itemUnitIds.some((ids)=>!Array.isArray(ids)||ids.length===0)))throw new Error(`Remote ledger transaction ${key} has invalid sold unit IDs.`)}}
  if(remote.data.auditEvents!==undefined&&(!Array.isArray(remote.data.auditEvents)||remote.data.auditEvents.some((event)=>!event.id||!event.at||!event.action||!event.summary)))throw new Error('Remote local audit history is invalid.')
  const allocated=new Map<string,number>()
  for (const lot of remote.data.lots) { cents(lot.purchaseCents,'lot');cents(lot.expensesCents,'lot');cents(lot.allocationRoundingAdjustmentCents??0,'lot allocation rounding adjustment');allocated.set(lot.id,0) }
  for (const item of remote.data.items) { cents(item.costCents,'item cost');cents(item.askingCents,'asking price');if(item.minimumOfferCents!==undefined)cents(item.minimumOfferCents,'minimum offer');if(!Number.isSafeInteger(item.quantity)||item.quantity<0)throw new Error(`Remote item ${item.id} has invalid quantity.`);if(item.lotId){if(!lots.has(item.lotId))throw new Error(`Remote item ${item.id} references a missing lot.`);allocated.set(item.lotId,(allocated.get(item.lotId)??0)+item.costCents)} }
  for(const lot of remote.data.lots)if((allocated.get(lot.id)??0)>lot.purchaseCents+lot.expensesCents+(lot.allocationRoundingAdjustmentCents??0))throw new Error(`Remote item costs exceed lot ${lot.id}.`)
  for(const sale of remote.data.sales){for(const field of ['grossCents','feeCents','shippingCents','otherExpenseCents','receivedCents','refundCents','creditCents'] as const)cents(sale[field],`sale ${field}`);for(const line of sale.lines??[]){if(!items.has(line.itemId))throw new Error(`Remote sale ${sale.id} references a missing item.`);cents(line.allocatedCostCents,'allocated item cost');cents(line.proceedsCents??0,'allocated proceeds')}}
  for(const expense of remote.data.expenses)cents(expense.amountCents,'expense')
  for(const transaction of remote.data.credit)cents(transaction.amountCents,'store credit')
  return remote
}
