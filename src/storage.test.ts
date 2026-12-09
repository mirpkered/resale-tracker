import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sampleFixture } from './test-fixtures'
import { adoptRemoteDocument, BrowserStorageError, discardLocalAndLoadRemote, exportLocalBackup, exportPendingBatch, isWorkspaceDirty, loadWorkspace, migrateRecoveryBackupsToIndexedDb, parseLocalBackup, parseRemoteDocument, preserveLocalRecoveryBackup, RECOVERY_BACKUP_KEY, receiveRemoteDocument, createEmptyWorkspace, withLocalData, WORKSPACE_KEY, blankData, saveWorkspace } from './storage'
import { getMetrics } from './domain'
import { itemSales } from './lotView'
import type { ItemStatus } from './domain'

class MemoryStorage {
  values = new Map<string, string>()
  failNextWrite: unknown = null
  getItem(key: string) { return this.values.get(key) ?? null }
  setItem(key: string, value: string) { if (this.failNextWrite) { const error=this.failNextWrite;this.failNextWrite=null;throw error } this.values.set(key, value) }
  removeItem(key: string) { this.values.delete(key) }
  clear() { this.values.clear() }
}
const memory = new MemoryStorage()
const uuid = '00000000-0000-4000-8000-000000000001'
const snapshot = (revision: number, data: ReturnType<typeof createEmptyWorkspace>['data'], importedBatches: Array<{batchId:string}> = []) => JSON.stringify({schemaVersion:'2.0',revision,updatedAt:'2026-11-04T01:00:00Z',lastBatchId:null,lastBatchHash:null,importedBatches,audit:[],data})
function fakeIndexedDb(failWrites=false) {
  const rows=new Map<string,Record<string,unknown>>()
  const store={getAll:()=>{const request:{result?:unknown;onsuccess?:()=>void}={};queueMicrotask(()=>{request.result=[...rows.values()];request.onsuccess?.()});return request},clear:()=>{if(failWrites)throw new Error('synthetic IndexedDB transaction failure');rows.clear()},put:(row:Record<string,unknown>)=>{if(failWrites)throw new Error('synthetic IndexedDB transaction failure');rows.set(String(row.key),row)}}
  const db={objectStoreNames:{contains:()=>true},transaction:()=>{const tx:{oncomplete?:()=>void;onerror?:()=>void;onabort?:()=>void;error?:Error;objectStore:()=>typeof store}={objectStore:()=>store};tx.objectStore=()=>({...store,put:(row:Record<string,unknown>)=>{store.put(row);queueMicrotask(()=>tx.oncomplete?.())}});return tx},close:()=>{}}
  return {database:{open:()=>{const request:{result?:unknown;onsuccess?:()=>void}={};queueMicrotask(()=>{request.result=db;request.onsuccess?.()});return request}},rows}
}

beforeEach(() => { memory.clear(); vi.stubGlobal('localStorage', memory); vi.stubGlobal('indexedDB', undefined); vi.stubGlobal('crypto', { randomUUID: () => uuid }) })

describe('browser storage adapter', () => {
  it('preserves a legacy marked workspace for explicit review without rewriting or auto-clearing it', () => {
    const original=JSON.stringify({ mode: 'demo', data: sampleFixture, baseRevision: 0, baseline: JSON.stringify(sampleFixture) })
    memory.setItem(WORKSPACE_KEY, original)
    const workspace = loadWorkspace()
    expect(workspace.data.items).toEqual(sampleFixture.items); expect(workspace.data.lots).toEqual(sampleFixture.lots); expect(workspace.data.sales).toEqual(sampleFixture.sales)
    expect(workspace.recoveryRequired).toBe(true)
    expect(memory.getItem(WORKSPACE_KEY)).toBe(original)
  })
  it('does not treat a fresh empty workspace as an unsaved cloud write', () => {
    const empty = createEmptyWorkspace()
    expect(isWorkspaceDirty(empty)).toBe(false)
    expect(empty.data).toEqual(blankData())
  })
  it('does not replace an unreadable existing local workspace with an empty snapshot', () => {
    const original='{"partially":"written"'
    memory.setItem(WORKSPACE_KEY,original)
    const workspace=loadWorkspace()
    expect(workspace.recoveryRequired).toBe(true)
    expect(workspace.unreadableLocalData).toBe(true)
    expect(()=>exportLocalBackup(workspace)).toThrow(/no empty backup was generated/)
    expect(memory.getItem(WORKSPACE_KEY)).toBe(original)
  })
  it('preserves old local records when their revision baseline is missing and creates a recoverable backup', async () => {
    const data = { ...blankData(), lots: [{ id: 'old-local-lot', name: 'Old local lot', date: '2026-11-04', source: 'Local store', purchaseCents: 1234, expensesCents: 0 }] }
    memory.setItem(WORKSPACE_KEY, JSON.stringify({ data, baseRevision: 3 }))
    const workspace = loadWorkspace()
    expect(workspace.data.lots).toEqual(data.lots)
    expect(workspace.recoveryRequired).toBe(true)
    expect(isWorkspaceDirty(workspace)).toBe(true)
    const backup = await preserveLocalRecoveryBackup(workspace, 'test recovery')
    expect(backup.workspace.data.lots).toEqual(data.lots)
    expect(JSON.parse(memory.getItem(RECOVERY_BACKUP_KEY)!)[0].format).toBe('resale-tracker-recovery-backup')
    const adopted = adoptRemoteDocument(snapshot(4, blankData()))
    expect(adopted.baseRevision).toBe(4)
    expect(isWorkspaceDirty(adopted)).toBe(false)
    expect(JSON.parse(memory.getItem(RECOVERY_BACKUP_KEY)!)[0].workspace.data.lots).toEqual(data.lots)
  })
  it('round-trips a validated personal backup without importing it into the cloud automatically', () => {
    const personal = createEmptyWorkspace(), data = { ...personal.data, lots: [{ id: uuid, name: 'Private test lot', date: '2026-11-04', source: 'Test', purchaseCents: 100, expensesCents: 0 }] }, edited = withLocalData(personal, data)
    const backup = exportLocalBackup(edited, '2026-11-04T02:00:00.000Z'), restored = parseLocalBackup(JSON.stringify(backup))
    expect(restored.data.lots).toEqual(data.lots); expect(restored.exportedAt).toBe('2026-11-04T02:00:00.000Z'); expect(isWorkspaceDirty(edited)).toBe(true)
    expect(() => parseLocalBackup(JSON.stringify({ ...backup, data: { ...data, lots: [{ ...data.lots[0], purchaseCents: 0.5 }] } }))).toThrow(/invalid lot/)
  })
  it('marks edits local and repeats the exact batch on a retry without persisting a second inventory payload', () => {
    const fresh = createEmptyWorkspace(); const edited = withLocalData(fresh, {...fresh.data,lots:[{id:uuid,name:'Lot',date:'2026-11-04',source:'Store',purchaseCents:1000,expensesCents:0}]})
    expect(isWorkspaceDirty(edited)).toBe(true)
    const before = memory.getItem(WORKSPACE_KEY), a = exportPendingBatch(edited), b = exportPendingBatch(a.workspace)
    expect(b.batch.batchId).toBe(a.batch.batchId); expect(JSON.stringify(b.batch)).toBe(JSON.stringify(a.batch))
    expect(a.batch.data).toEqual(edited.data)
    expect(a.workspace.pendingBatch).not.toHaveProperty('data')
    expect(memory.getItem(WORKSPACE_KEY)).toBe(before)
    saveWorkspace(a.workspace)
    expect(JSON.parse(memory.getItem(WORKSPACE_KEY)!).pendingBatch).not.toHaveProperty('data')
  })
  it('recreates the same batch identity when quota prevents persisting retry metadata', () => {
    const fresh=createEmptyWorkspace(),data={...fresh.data,items:[{id:'quota-item',title:'Unsynced quota item',category:'DVD',quantity:1,originalQuantity:1,lotId:null,costCents:25,askingCents:300,platform:'Vinted',status:'acquired' as const}]}
    const edited={...fresh,data}
    const randomUUID=vi.fn(()=>`random-${randomUUID.mock.calls.length}`)
    vi.stubGlobal('crypto',{randomUUID})
    memory.failNextWrite=Object.assign(new Error('storage quota exceeded'),{name:'QuotaExceededError'})
    expect(()=>saveWorkspace(edited)).toThrow(BrowserStorageError)
    const first=exportPendingBatch(edited).batch,second=exportPendingBatch(edited).batch
    expect(first.batchId).toBe(second.batchId)
    expect(first.batchId).toMatch(/^rt-r0-/)
    expect(randomUUID).not.toHaveBeenCalled()
    expect(first.createdAt).toBe(second.createdAt)
    expect(first.data).toEqual(data)
  })
  it('compacts a legacy full pending batch without changing the local snapshot or its stable ID', () => {
    const fresh=createEmptyWorkspace(),data={...fresh.data,items:[{id:'local-item',title:'Unsynced item',category:'DVD',quantity:1,originalQuantity:1,lotId:null,costCents:0,askingCents:0,platform:'Vinted',status:'acquired' as const}]}
    const legacy={...fresh,data,pendingBatch:{format:'resale-tracker-sync-batch' as const,schemaVersion:'1.0' as const,batchId:'old-stable-batch',baseRevision:2,createdAt:'2026-11-30T12:00:00Z',data}}
    memory.setItem(WORKSPACE_KEY,JSON.stringify(legacy))
    const loaded=loadWorkspace(),stored=JSON.parse(memory.getItem(WORKSPACE_KEY)!)
    expect(loaded.data.items).toEqual(data.items);expect(loaded.pendingBatch?.batchId).toBe('old-stable-batch')
    expect(stored.data.items).toEqual(data.items);expect(stored.pendingBatch).not.toHaveProperty('data')
  })
  it('substantially reduces localStorage amplification for a synthetic 262-item workspace', () => {
    const fresh=createEmptyWorkspace(),data={...fresh.data,items:Array.from({length:262},(_,index)=>({id:`item-${index}`,title:`Synthetic inventory item ${index}`,description:'A representative private item note and listing description. '.repeat(3),category:'DVD',quantity:1,originalQuantity:1,lotId:null,costCents:25,askingCents:300,platform:'Vinted',status:'acquired' as const}))}
    const baseline=JSON.stringify(data),legacy={...fresh,data,baseline,pendingBatch:{format:'resale-tracker-sync-batch' as const,schemaVersion:'1.0' as const,batchId:'old-batch',baseRevision:17,createdAt:'2026-11-30T12:00:00Z',data}}
    const recovery={format:'resale-tracker-recovery-backup' as const,schemaVersion:'1.0' as const,savedAt:'2026-11-30T12:00:00Z',reason:'synthetic',workspace:legacy}
    const oldLocalStorageChars=JSON.stringify(legacy).length+JSON.stringify(Array.from({length:5},()=>recovery)).length
    const compact=exportPendingBatch({...legacy,pendingBatch:undefined}).workspace
    const newLocalStorageChars=JSON.stringify(compact).length
    expect(newLocalStorageChars).toBeLessThan(oldLocalStorageChars*0.35)
    expect(compact.data.items).toHaveLength(262)
  })
  it('identifies browser quota failures and leaves the previous valid snapshot intact', () => {
    const fresh=createEmptyWorkspace(),saved=memory.getItem(WORKSPACE_KEY)
    memory.failNextWrite=Object.assign(new Error('Quota exceeded'),{name:'QuotaExceededError',code:22})
    try { saveWorkspace({...fresh,baseRevision:9}) } catch(error) { expect(error).toBeInstanceOf(BrowserStorageError);expect((error as BrowserStorageError).quotaExceeded).toBe(true) }
    expect(memory.getItem(WORKSPACE_KEY)).toBe(saved)
  })
  it('recovers a server-accepted write after the local acknowledgment hits quota', () => {
    const fresh=createEmptyWorkspace(),data={...fresh.data,expenses:[{id:'expense-1',date:'2026-11-30',amountCents:75,description:'Synthetic local expense'}]},edited=withLocalData(fresh,data),prepared=exportPendingBatch(edited)
    saveWorkspace(prepared.workspace)
    const remote=snapshot(1,data,[{batchId:prepared.batch.batchId}])
    const confirmed=receiveRemoteDocument(prepared.workspace,remote,{persist:false})
    expect(confirmed.acknowledged).toBe(true)
    memory.failNextWrite=Object.assign(new Error('Quota exceeded'),{name:'QuotaExceededError',code:22})
    expect(()=>saveWorkspace(confirmed.workspace)).toThrow(BrowserStorageError)
    const afterRestart=loadWorkspace(),reconciled=receiveRemoteDocument(afterRestart,remote)
    expect(reconciled.acknowledged).toBe(true)
    expect(reconciled.workspace.baseRevision).toBe(1)
    expect(reconciled.workspace.data.expenses).toEqual(data.expenses)
  })
  it('retains the five newest distinct recovery snapshots and rotates out the oldest', async () => {
    const blank=createEmptyWorkspace()
    for(let revision=1;revision<=5;revision++) await preserveLocalRecoveryBackup({...blank,baseRevision:revision},`recovery ${revision}`,`2026-11-30T00:00:0${revision}Z`)
    await preserveLocalRecoveryBackup({...blank,baseRevision:6},'recovery 6','2026-11-30T00:00:06Z')
    const retained=JSON.parse(memory.getItem(RECOVERY_BACKUP_KEY)!) as Array<{savedAt:string}>
    expect(retained.map((entry)=>entry.savedAt)).toEqual(Array.from({length:5},(_,index)=>`2026-11-30T00:00:0${index+2}Z`))
  })
  it('leaves legacy recovery copies in place when IndexedDB cannot open for migration', async () => {
    const workspace=createEmptyWorkspace(),legacy=[{format:'resale-tracker-recovery-backup',schemaVersion:'1.0',savedAt:'2026-11-29T00:00:00Z',reason:'legacy',workspace}]
    memory.setItem(RECOVERY_BACKUP_KEY,JSON.stringify(legacy))
    vi.stubGlobal('indexedDB',{open:()=>{throw new Error('synthetic IndexedDB open failure')}})
    await expect(preserveLocalRecoveryBackup({...workspace,baseRevision:1},'new backup','2026-11-30T00:00:00Z')).rejects.toThrow(/IndexedDB open failure/)
    expect(memory.getItem(RECOVERY_BACKUP_KEY)).toBe(JSON.stringify(legacy))
  })
  it('verifies legacy recovery-copy migration before removing the old localStorage key', async () => {
    const fresh=createEmptyWorkspace(),lot={id:'recovery-lot',name:'Recovery fixture',date:'2026-11-29',source:'Synthetic',purchaseCents:100,expensesCents:0},item={id:'recovery-item',title:'Recovery item',category:'DVD',quantity:1,originalQuantity:1,lotId:lot.id,costCents:100,askingCents:0,platform:'Vinted',status:'acquired' as const},sale={id:'recovery-sale',date:'2026-11-29',platform:'Vinted',grossCents:125,feeCents:0,shippingCents:0,otherExpenseCents:0,paymentStatus:'unpaid' as const,receivedCents:0,refundCents:0,creditCents:0,itemIds:[item.id],lines:[{itemId:item.id,quantity:1,allocatedCostCents:100,proceedsCents:125}],status:'completed' as const},data={...fresh.data,lots:[lot],items:[item],sales:[sale]},workspace={...fresh,data,baseline:JSON.stringify(fresh.data)},legacy=[{format:'resale-tracker-recovery-backup',schemaVersion:'1.0',savedAt:'2026-11-29T00:00:00Z',reason:'legacy',workspace}]
    memory.setItem(RECOVERY_BACKUP_KEY,JSON.stringify(legacy))
    const idb=fakeIndexedDb();vi.stubGlobal('indexedDB',idb.database)
    expect(await migrateRecoveryBackupsToIndexedDb()).toBe(true)
    expect(memory.getItem(RECOVERY_BACKUP_KEY)).toBeNull()
    expect(idb.rows.size).toBe(1)
    expect([...idb.rows.values()][0]).toMatchObject({key:expect.any(String),encoding:expect.stringMatching(/^(gzip|json)$/),payload:expect.anything()})
  })
  it('does not remove old recovery copies when an IndexedDB transaction fails', async () => {
    const workspace=createEmptyWorkspace(),legacy=[{format:'resale-tracker-recovery-backup',schemaVersion:'1.0',savedAt:'2026-11-29T00:00:00Z',reason:'legacy',workspace}],raw=JSON.stringify(legacy)
    memory.setItem(RECOVERY_BACKUP_KEY,raw)
    const idb=fakeIndexedDb(true);vi.stubGlobal('indexedDB',idb.database)
    await expect(migrateRecoveryBackupsToIndexedDb()).rejects.toThrow(/IndexedDB transaction failure/)
    expect(memory.getItem(RECOVERY_BACKUP_KEY)).toBe(raw)
  })
  it('detects newer remote revisions and only discards after explicit resolution', () => {
    const fresh = createEmptyWorkspace(); const local = withLocalData(fresh, {...fresh.data,expenses:[{id:uuid,date:'2026-11-04',amountCents:1,description:'Local'}]})
    const remote = snapshot(2,{...fresh.data,lots:[{id:'remote-lot',name:'remote',date:'2026-11-04',source:'',purchaseCents:0,expensesCents:0}]})
    const result = receiveRemoteDocument(local,remote)
    expect(result.conflict).toBe(true); expect(result.workspace.data.expenses).toHaveLength(1)
    const resolved = discardLocalAndLoadRemote(result.workspace)
    expect(resolved.baseRevision).toBe(2); expect(resolved.data.expenses).toHaveLength(0); expect(resolved.data.lots).toHaveLength(1)
  })
  it('recognizes confirmation only when imported-batch history includes the pending ID', () => {
    const local = exportPendingBatch(createEmptyWorkspace()).workspace
    const confirmed = receiveRemoteDocument(local,snapshot(1,local.data,[{batchId:local.pendingBatch!.batchId}]))
    expect(confirmed.acknowledged).toBe(true); expect(confirmed.workspace.lastConfirmedAt).toBe('2026-11-04T01:00:00Z'); expect(memory.getItem(WORKSPACE_KEY)).not.toBeNull()
  })
  it('restores an existing cloud snapshot locally without changing its inventory or Halloween totals', () => {
    const items = Array.from({ length: 23 }, (_, index) => ({ id: `dvd-${index + 1}`, title: `DVD season set ${index + 1}`, category: 'DVD', quantity: index < 4 ? 0 : 1, originalQuantity: 1, lotId: 'halloween', costCents: 100, askingCents: 0, platform: 'Other', status: (index < 4 ? 'disposed' : 'acquired') as ItemStatus }))
    const units = items.map((item, index) => ({ id: `unit-${index + 1}`, itemId: item.id, copyNumber: 1, status: item.status }))
    const data = { ...blankData(), lots: [{ id: 'halloween', name: 'Halloween DVD Haul', date: '2026-10-31', source: 'Thrift store', purchaseCents: 2300, expensesCents: 0 }], items, units }
    const restored = receiveRemoteDocument(createEmptyWorkspace(), snapshot(3, data))
    expect(restored.conflict).toBe(false); expect(restored.workspace.baseRevision).toBe(3)
    expect(restored.workspace.data.items).toHaveLength(23); expect(restored.workspace.data.units).toHaveLength(23)
    expect(restored.workspace.data.items.filter((item) => item.status === 'disposed')).toHaveLength(4)
    expect(getMetrics(restored.workspace.data).purchaseInvestmentCents).toBe(2300)
    expect(getMetrics(restored.workspace.data).netCashProceedsCents).toBe(0)
    expect(getMetrics(restored.workspace.data).overallCashPositionCents).toBe(-2300)
  })
  it('preserves explicit bundle membership through cloud hydration and reload', () => {
    const data=blankData(),firstLot={id:'bundle-lot-a',name:'Synthetic lot A',date:'2026-11-01',source:'Synthetic',purchaseCents:300,expensesCents:0},secondLot={id:'bundle-lot-b',name:'Synthetic lot B',date:'2026-11-02',source:'Synthetic',purchaseCents:100,expensesCents:0}
    const items=['bundle-item-a','bundle-item-b','bundle-item-c','unrelated-item'].map((id,index)=>({id,title:`Synthetic ${id}`,category:'DVD',quantity:index<3?0:1,originalQuantity:1,lotId:index===2?secondLot.id:firstLot.id,costCents:100,askingCents:0,platform:'Vinted',status:(index<3?'completed':'acquired') as ItemStatus}))
    data.lots=[firstLot,secondLot];data.items=items
    data.sales=[{id:'synthetic-cloud-bundle',date:'2026-11-30',platform:'Vinted',grossCents:900,feeCents:0,shippingCents:0,otherExpenseCents:0,paymentStatus:'paid',receivedCents:900,refundCents:0,creditCents:0,itemIds:items.slice(0,3).map(item=>item.id),lines:items.slice(0,3).map(item=>({itemId:item.id,quantity:1,allocatedCostCents:100})),status:'completed'}]
    const remote=parseRemoteDocument(snapshot(50,data))
    const hydrated=receiveRemoteDocument(createEmptyWorkspace(),snapshot(50,data)).workspace
    const reloaded=parseRemoteDocument(snapshot(hydrated.baseRevision,hydrated.data))
    for(const item of reloaded.data.items.slice(0,3))expect(itemSales(reloaded.data,item)).toMatchObject([{grossCents:900,proceedsAllocated:false}])
    expect(itemSales(reloaded.data,reloaded.data.items[3])).toEqual([])
    expect(remote.data.sales[0].itemIds).toEqual(items.slice(0,3).map(item=>item.id))
    expect(getMetrics(reloaded.data).netCashProceedsCents).toBe(900)
  })
  it('accepts explicitly rounded item costs while preserving the lot cash investment', () => {
    const lot = { id:'rounding-lot', name:'Rounding test', date:'2026-11-07', source:'Test source', purchaseCents:100, expensesCents:0, allocationRoundingAdjustmentCents:2 }
    const items = Array.from({length:3},(_,index)=>({id:`rounded-item-${index}`,title:`Test item ${index}`,category:'Other',quantity:1,lotId:lot.id,costCents:34,askingCents:500,minimumOfferCents:300,platform:'Test platform',status:'draft' as const}))
    const data = {...blankData(),lots:[lot],items}
    expect(parseRemoteDocument(snapshot(1,data)).data).toEqual(data)
    expect(getMetrics(data).purchaseInvestmentCents).toBe(100)
    expect(() => parseRemoteDocument(snapshot(1,{...data,lots:[{...lot,allocationRoundingAdjustmentCents:1}]}))).toThrow(/Remote item costs exceed lot/)
  })
})
