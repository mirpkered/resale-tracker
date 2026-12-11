import { describe, expect, it } from 'vitest'
import { applyBatch, emptyDocument, makeBatch, restoreBackup, sha256, validateData } from './data-contract.mjs'

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const sample = () => ({ lots: [{ id: uuid(1), name: 'Lot', date: '2026-11-01', source: 'Shop', purchaseCents: 1000, expensesCents: 100 }], items: [{ id: uuid(2), title: 'Item', category: 'Other', quantity: 1, originalQuantity: 1, lotId: uuid(1), costCents: 1100, askingCents: 1800, platform: 'eBay', status: 'active' }], sales: [], expenses: [], credit: [], platforms: [] })

describe('GitHub JSON storage contract', () => {
  it('serializes a schema-versioned integer-cent document', () => { const doc = emptyDocument('2026-11-04T00:00:00Z'); const batch = makeBatch(sample(), 0, uuid(4)); const result = applyBatch(doc, JSON.parse(JSON.stringify(batch)), { now: '2026-11-04T01:00:00Z' }); expect(result.document.schemaVersion).toBe('2.0'); expect(result.document.revision).toBe(1); expect(result.document.data.lots[0].purchaseCents).toBe(1000) })
  it('detects stale base revisions without changing current records', () => { const first = applyBatch(emptyDocument(), makeBatch(sample(), 0, uuid(5))).document; expect(() => applyBatch(first, makeBatch(sample(), 0, uuid(6)))).toThrow(/Revision conflict/) })
  it('makes same-batch retry idempotent and rejects changed reuse', () => { const batch = makeBatch(sample(), 0, uuid(7)); const first = applyBatch(emptyDocument(), batch); expect(applyBatch(first.document, batch).duplicate).toBe(true); expect(() => applyBatch(first.document, { ...batch, data: { ...batch.data, expenses: [{ id: uuid(8), amountCents: 1 }] } })).toThrow() })
  it('keeps failed writes recoverable by leaving the current document intact', () => { const current = emptyDocument(); const invalid = { ...makeBatch(sample(), 0, uuid(9)), data: { ...sample(), items: [{ ...sample().items[0], costCents: 100000 }] } }; expect(() => applyBatch(current, invalid)).toThrow(/exceed/); expect(current.revision).toBe(0); expect(current.data.items).toHaveLength(0) })
  it('does not migrate demo data into a new personal workspace by default', () => { const fresh = emptyDocument(); expect(fresh.data).toEqual({ lots: [], items: [], sales: [], expenses: [], credit: [], platforms: [] }); expect(fresh.data.items).toHaveLength(0) })
  it('reconciles allocated cents to lot acquisition cost and rejects over-allocation', () => { const data = sample(); expect(validateData(data)).toBe(data); expect(() => validateData({ ...data, items: [{ ...data.items[0], costCents: 1101 }] })).toThrow(/exceed/) })
  it('allows explicit item rounding without changing the actual lot investment', () => { const data = sample(); data.lots[0].purchaseCents = 1000; data.lots[0].expensesCents = 0; data.lots[0].allocationRoundingAdjustmentCents = 2; data.items[0].costCents = 1002; data.items[0].minimumOfferCents = 200; expect(validateData(data)).toBe(data); expect(data.lots[0].purchaseCents).toBe(1000); expect(() => validateData({ ...data, lots: [{ ...data.lots[0], allocationRoundingAdjustmentCents: 1 }] })).toThrow(/exceed/); expect(() => validateData({ ...data, items: [{ ...data.items[0], minimumOfferCents: -1 }] })).toThrow(/minimum offer/); })
  it('validates distinct acquisition records reconcile exactly to one lot cost', () => { const data = sample(); data.lots[0].purchaseCents = 10015; data.lots[0].acquisitions = [{ id: 'ACQ-GW-20261101', date: '2026-11-01', source: 'Goodwill Outlet', purchaseCents: 5478 }, { id: 'ACQ-GW-20261104', date: '2026-11-04', source: 'Goodwill Bins', purchaseCents: 4537 }]; expect(validateData(data)).toBe(data); expect(() => validateData({ ...data, lots: [{ ...data.lots[0], acquisitions: data.lots[0].acquisitions.slice(0, 1) }] })).toThrow(/reconcile/); expect(() => validateData({ ...data, ledgerTransactions: [{ id: uuid(3), externalSource: 'x', externalId: 'bad-lot', type: 'store_credit', date: '', grossCents: 0, feesCents: 0, expensesCents: 0, receivedCents: 0, creditCents: 1, expectedCents: 0, paymentStatus: 'confirmed', lotId: uuid(99), fieldVerification: {} }] })).toThrow(/missing purchase lot/) })
  it('restores backup contents as a new revision and preserves audit trail', () => { const before = emptyDocument(); const applied = applyBatch(before, makeBatch(sample(), 0, uuid(10))).document; const changed = { ...applied, revision: 2, data: { ...applied.data, items: [] } }; const restored = restoreBackup(changed, applied, { expectedRevision: 2 }); expect(restored.revision).toBe(3); expect(restored.data.items).toHaveLength(1); expect(restored.audit.at(-1).action).toBe('backup_restore') })
  it('hashes equivalent key order identically', () => { expect(sha256({ b: 2, a: 1 })).toBe(sha256({ a: 1, b: 2 })) })
})

describe('sync history preservation', () => {
  const saleData = () => {
    const data = sample()
    data.items[0] = { ...data.items[0], quantity: 0, status: 'completed' }
    data.units = [{ id: uuid(30), itemId: uuid(2), copyNumber: 1, status: 'completed' }]
    data.sales = [{ id: uuid(31), date: '2026-11-02', platform: 'Vinted', grossCents: 1800, feeCents: 0, shippingCents: 0, otherExpenseCents: 0, paymentStatus: 'paid', receivedCents: 1800, refundCents: 0, creditCents: 0, itemIds: [uuid(2)], lines: [{ itemId: uuid(2), quantity: 1, allocatedCostCents: 1100, proceedsCents: 1800, unitIds: [uuid(30)] }], status: 'completed' }]
    return data
  }

  const applyCurrent = (data, incoming, batchId = uuid(40)) => {
    const current = applyBatch(emptyDocument(), makeBatch(data, 0, uuid(39))).document
    return applyBatch(current, makeBatch(incoming, current.revision, batchId))
  }

  it('rejects an existing sale whose item and line history is erased while its sale ID remains', () => {
    const current = saleData(), incoming = structuredClone(current)
    incoming.sales[0] = { ...incoming.sales[0], itemIds: [], lines: [] }
    expect(() => applyCurrent(current, incoming)).toThrow(/remove item history from sale/i)
  })

  it('rejects removal of a previously recorded sale line or its allocated acquisition cost', () => {
    const current = saleData(), incoming = structuredClone(current)
    incoming.sales[0].lines = []
    expect(() => applyCurrent(current, incoming)).toThrow(/remove sale line history/i)

    incoming.sales = structuredClone(current.sales)
    incoming.sales[0].lines[0] = { ...incoming.sales[0].lines[0], allocatedCostCents: 0 }
    expect(() => applyCurrent(current, incoming)).toThrow(/remove sale line history/i)
  })

  it('allows a supported financial correction when the original sale lines remain intact', () => {
    const current = saleData(), incoming = structuredClone(current)
    incoming.sales[0] = { ...incoming.sales[0], grossCents: 2000, feeCents: 100, receivedCents: 1900, lines: [{ ...incoming.sales[0].lines[0], proceedsCents: 1900 }] }
    expect(applyCurrent(current, incoming).document.data.sales[0]).toMatchObject({ grossCents: 2000, feeCents: 100, receivedCents: 1900 })
  })

  it('does not allow an existing return to disappear from sale history', () => {
    const current = saleData(), incoming = structuredClone(current)
    current.sales[0].lines[0].returnedQuantity = 1
    incoming.sales[0].lines[0].returnedQuantity = 0
    expect(() => applyCurrent(current, incoming)).toThrow(/sale line history/i)
  })

  it('preserves ledger item references and allocated sale arrays while allowing amount corrections', () => {
    const current = sample()
    current.items[0].externalSource = 'import'
    current.items[0].externalId = 'item-external-1'
    current.ledgerTransactions = [{ id: uuid(57), externalSource: 'import', externalId: 'sale-external-1', type: 'cash_sale', date: '2026-11-02', grossCents: 200, feesCents: 0, expensesCents: 0, receivedCents: 200, creditCents: 0, expectedCents: 0, paymentStatus: 'confirmed', itemExternalIds: ['item-external-1'], itemQuantities: [2], itemUnitIds: [[uuid(58), uuid(59)]], saleAllocatedCostCents: [100], saleAllocatedProceedsCents: [200], saleCostVerified: [true], fieldVerification: {} }]

    const truncated = structuredClone(current)
    delete truncated.ledgerTransactions[0].itemExternalIds
    delete truncated.ledgerTransactions[0].itemQuantities
    delete truncated.ledgerTransactions[0].itemUnitIds
    delete truncated.ledgerTransactions[0].saleAllocatedCostCents
    delete truncated.ledgerTransactions[0].saleAllocatedProceedsCents
    delete truncated.ledgerTransactions[0].saleCostVerified
    expect(() => applyCurrent(current, truncated)).toThrow(/itemExternalIds history/i)

    const reduced = structuredClone(current)
    reduced.ledgerTransactions[0].itemQuantities = [1]
    expect(() => applyCurrent(current, reduced)).toThrow(/reduce sale quantity history/i)

    const corrected = structuredClone(current)
    corrected.ledgerTransactions[0].grossCents = 250
    corrected.ledgerTransactions[0].receivedCents = 250
    corrected.ledgerTransactions[0].saleAllocatedProceedsCents = [250]
    expect(applyCurrent(current, corrected).document.data.ledgerTransactions[0].receivedCents).toBe(250)
  })

  it('preserves the item identity and copy number of existing units', () => {
    const current = saleData(), incoming = structuredClone(current)
    incoming.units[0].copyNumber = 2
    expect(() => applyCurrent(current, incoming)).toThrow(/identity of inventory unit/i)
  })

  it('rejects removal of a previously recorded acquisition while keeping the lot ID', () => {
    const current = sample(), incoming = structuredClone(current)
    current.lots[0] = { ...current.lots[0], acquisitions: [{ id: 'acq-a', date: '2026-11-01', source: 'Shop', purchaseCents: 400 }, { id: 'acq-b', date: '2026-11-02', source: 'Shop', purchaseCents: 600 }] }
    incoming.lots[0] = { ...current.lots[0] }
    delete incoming.lots[0].acquisitions
    expect(() => applyCurrent(current, incoming)).toThrow(/acquisition history/i)
  })

  it('rejects disappearance of any protected collection record', () => {
    const current = sample()
    current.items[0] = { ...current.items[0], quantity: 0, status: 'completed' }
    current.sales.push({ id: uuid(56), date: '2026-11-02', platform: 'Vinted', grossCents: 100, feeCents: 0, shippingCents: 0, otherExpenseCents: 0, paymentStatus: 'paid', receivedCents: 100, refundCents: 0, creditCents: 0, itemIds: [uuid(2)], lines: [{ itemId: uuid(2), quantity: 1, allocatedCostCents: 100 }], status: 'completed' })
    current.expenses.push({ id: uuid(50), date: '2026-11-01', amountCents: 25, description: 'Shipping supplies' })
    current.credit.push({ id: uuid(51), date: '2026-11-01', kind: 'issued', amountCents: 25, description: 'Store credit' })
    current.platforms.push({ id: 'platform-test', name: 'Test marketplace', kind: 'sales' })
    current.purchaseGroups = [{ id: uuid(52), name: 'Group' }]
    current.units = [{ id: uuid(53), itemId: uuid(2), copyNumber: 1, status: 'acquired' }]
    current.ledgerTransactions = [{ id: uuid(54), externalSource: 'test', externalId: 'payout-1', type: 'buyback_payout', date: '2026-11-01', lotId: uuid(1), grossCents: 25, feesCents: 0, expensesCents: 0, receivedCents: 25, creditCents: 0, expectedCents: 0, paymentStatus: 'confirmed', fieldVerification: {} }]
    const saved = applyBatch(emptyDocument(), makeBatch(current, 0, uuid(55))).document
    for (const key of ['lots', 'sales', 'expenses', 'credit', 'platforms', 'purchaseGroups', 'units', 'ledgerTransactions']) {
      const incoming = structuredClone(current)
      incoming[key] = []
      if (key === 'lots') {
        incoming.items[0].lotId = null
        incoming.ledgerTransactions[0].lotId = undefined
      }
      expect(() => applyBatch(saved, makeBatch(incoming, saved.revision, `${key}-missing`)), key).toThrow(/remove existing/i)
    }
  })

  it('allows deletion only for an empty, zero-cost, unlinked item', () => {
    const current = sample()
    current.lots[0] = { ...current.lots[0], purchaseCents: 0, expensesCents: 0 }
    current.items[0] = { ...current.items[0], quantity: 0, originalQuantity: 0, costCents: 0, status: 'disposed' }
    const incoming = structuredClone(current)
    incoming.items = []
    expect(applyCurrent(current, incoming).document.data.items).toEqual([])
  })

  it('rejects deletion of a nonzero-cost or historically linked item', () => {
    const current = sample(), incoming = structuredClone(current)
    incoming.items = []
    expect(() => applyCurrent(current, incoming)).toThrow(/protected inventory item/i)

    const linked = saleData(), linkedIncoming = structuredClone(linked)
    linkedIncoming.items = []
    expect(() => applyCurrent(linked, linkedIncoming)).toThrow()
  })
})
