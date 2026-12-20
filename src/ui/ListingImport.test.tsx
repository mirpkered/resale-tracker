// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { applyBatch, emptyDocument, makeBatch } from '../../scripts/data-contract.mjs'
import { getMetrics, lotUnallocatedCents, type TrackerData } from '../domain'
import { blankData, loadWorkspace, saveWorkspace } from '../storage'

it.each([
  ['JSON', JSON.stringify({ schemaVersion: '1.0', source: 'Vinted', records: [{ sourceId: 'fixture', title: 'Example DVD', confirmedPrice: 8 }] })],
  ['CSV', 'source,sourceId,title,confirmedPrice,lotId,quantity,notes\nVinted,fixture,Example DVD,8,,,'],
])('updates a price via the %s import screen without changing haul totals', async (_format, payload) => {
  vi.stubEnv('VITE_AUTO_SYNC_ENABLED', '1')
  const { default: App } = await import('./App')
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network disabled in this test')))
  const initial: TrackerData = {
    ...blankData(),
    lots: [{ id: 'fixture-lot', name: 'Example haul', date: '2026-11-01', source: 'Fixture', purchaseCents: 1000, expensesCents: 0 }],
    items: [{ id: 'fixture-item', title: 'Example DVD', category: 'DVDs', quantity: 2, originalQuantity: 2, lotId: 'fixture-lot', costCents: 400, askingCents: 900, platform: 'Vinted', status: 'active', notes: 'Crushed corner [source:Vinted:fixture] [source:Vinted:alias]' }],
    units: [1, 2].map((copyNumber) => ({ id: `unit-${copyNumber}`, itemId: 'fixture-item', copyNumber, status: 'active' })),
  }
  const current = applyBatch(emptyDocument(), makeBatch(initial, 0, 'fixture-seed')).document
  saveWorkspace({ data: initial, baseRevision: current.revision, baseline: JSON.stringify(initial), lastConfirmedAt: '2026-11-01T00:00:00Z' })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const click = async (selector: string, label: RegExp) => {
    const button = [...host.querySelectorAll<HTMLButtonElement>(selector)].find((el) => label.test(el.textContent ?? ''))
    expect(button, String(label)).toBeDefined()
    await act(async () => button!.click())
  }
  try {
    await act(async () => root.render(<App />))
    await click('button', /^\s*Settings\s*$/)
    await click('button.settings-card', /Data management/)
    const input = host.querySelector<HTMLTextAreaElement>('.import-panel textarea')!
    expect(input).not.toBeNull()
    const paste = (text: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await paste(payload)
    await click('button', /Validate & preview/)
    expect(host.querySelector('.action-tag')?.textContent).toBe('UPDATE')
    expect(loadWorkspace().data.items[0].askingCents).toBe(900)
    const conflicting = _format === 'JSON'
      ? JSON.stringify({ schemaVersion: '1.0', source: 'Vinted', records: [
        { sourceId: 'fixture', title: 'Example DVD', notes: 'New condition note' },
        { sourceId: 'different-ref', itemId: 'fixture-item', title: 'Example DVD', confirmedPrice: 8 },
      ] })
      : 'source,sourceId,title,confirmedPrice,notes\nVinted,fixture,Example DVD,,New condition note\nVinted,alias,Example DVD,8,'
    await paste(conflicting)
    expect(host.querySelector('.preview-panel')).toBeNull()
    await click('button', /Validate & preview/)
    expect([...host.querySelectorAll('button')].some(button => /Confirm import/.test(button.textContent ?? ''))).toBe(false)
    expect(host.querySelector('.import-panel [role=alert]')?.textContent).toMatch(/Rows 1 and 2 both target .+Combine/)
    expect(loadWorkspace().data).toEqual(initial)
    await paste(payload)
    await click('button', /Validate & preview/)
    await click('button', /Confirm import/)
    const saved = loadWorkspace().data
    expect(saved.items).toEqual([{ ...initial.items[0], askingCents: 800, suggestedAskingCents: 0 }])
    expect(saved.units).toEqual(initial.units)
    const result = applyBatch(current, makeBatch(saved, current.revision, 'fixture-reimport')).document.data
    expect(getMetrics(result).purchaseInvestmentCents).toBe(1000)
    expect(lotUnallocatedCents(result, result.lots[0])).toBe(600)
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
