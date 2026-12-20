// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { applyBatch, emptyDocument, makeBatch } from '../../scripts/data-contract.mjs'
import { blankData, loadWorkspace, saveWorkspace } from '../storage'
import { recordQuickSale } from '../quickSale'
import type { TrackerData } from '../domain'

it('preserves a refunded sale and reuses its returned physical copy after a date edit', async () => {
  vi.stubEnv('VITE_AUTO_SYNC_ENABLED', '1')
  const { default: App } = await import('./App')
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network disabled in this test')))
  const initial: TrackerData = {
    ...blankData(),
    items: [{ id: 'dvd', title: 'Test DVD', category: 'DVDs', lotId: null, costCents: 400, askingCents: 1000, quantity: 1, originalQuantity: 1, platform: 'Vinted', status: 'returned' }],
    units: [{ id: 'original-copy', itemId: 'dvd', copyNumber: 1, status: 'returned' }],
    sales: [{ id: 'original-sale', date: '2026-12-01', platform: 'Vinted', grossCents: 1000, feeCents: 0, shippingCents: 0, otherExpenseCents: 0, paymentStatus: 'refunded', receivedCents: 1000, refundCents: 1000, creditCents: 0, itemIds: ['dvd'], lines: [{ itemId: 'dvd', quantity: 1, returnedQuantity: 1, allocatedCostCents: 400, proceedsCents: 1000, unitIds: ['original-copy'] }], status: 'returned' }],
  }
  const remote = applyBatch(emptyDocument(), makeBatch(initial, 0, 'seed-return')).document
  saveWorkspace({ data: initial, baseRevision: remote.revision, baseline: JSON.stringify(initial), lastConfirmedAt: '2026-12-01T00:00:00Z' })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(<App />))
    const sales = [...host.querySelectorAll('button')].find(button => /^\s*Transactions\s*$/.test(button.textContent ?? ''))
    expect(sales).toBeDefined()
    await act(async () => sales!.click())
    const form = host.querySelector<HTMLFormElement>('.sale-inline-edit')!
    expect(form).not.toBeNull()
    await act(async () => {
      form.querySelector<HTMLInputElement>('input[name=date]')!.value = '2026-12-02'
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    const saved = loadWorkspace().data
    expect(saved.sales[0]).toMatchObject({ date: '2026-12-02', paymentStatus: 'refunded', receivedCents: 1000, refundCents: 1000, status: 'returned', lines: initial.sales[0].lines })
    expect(saved.units).toEqual(initial.units)
    expect(saved.items).toEqual(initial.items)
    expect(host.querySelector('.transaction-card-main')?.textContent).toContain('Refunded')
    const synced = applyBatch(remote, makeBatch(saved, remote.revision, 'edit-return')).document.data
    const resale = recordQuickSale(synced, 'dvd', {date: '2026-12-03', platform: 'Vinted', grossCents: 1000, feeCents: 0, shippingCents: 0, otherExpenseCents: 0})
    expect(resale.unit.id).toBe('original-copy')
    expect(resale.data.units).toHaveLength(1)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    localStorage.clear()
    window.location.hash = ''
    Reflect.deleteProperty(window.navigator, 'onLine')
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  }
})
