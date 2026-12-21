// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { applyBatch, emptyDocument, makeBatch } from '../../scripts/data-contract.mjs'
import type { TrackerData } from '../domain'
import { blankData, exportLocalBackup, loadWorkspace } from '../storage'

const snapshot = (askingCents: number): TrackerData => ({
  ...blankData(),
  items: [{
    id: 'fixture-item', title: 'Example game', category: 'Games', lotId: null,
    quantity: 1, originalQuantity: 1, costCents: 500, askingCents,
    platform: 'Vinted', status: 'active',
  }],
  units: [{ id: 'fixture-unit', itemId: 'fixture-item', copyNumber: 1, status: 'active' }],
})
const date = '2026-12-21T00:00:00Z'

it.each([
  ['Keep local', 1200, '$12.00'],
  ['Keep cloud', 1800, '$18.00'],
] as const)('shows the amount actually saved when choosing %s in a backup conflict', async (choice, savedCents, expected) => {
  vi.stubEnv('VITE_AUTO_SYNC_ENABLED', '1')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let remote = applyBatch(emptyDocument(date), makeBatch(snapshot(1800), 0, 'fixture-cloud', date)).document
  let writes = 0
  const reply = () => Response.json({ document: remote, commitSha: 'fixture', syncConfirmedAt: date, duplicate: false })
  vi.stubGlobal('fetch', vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/api/health') return Response.json({ configured: true })
    if (path === '/api/session') return Response.json({ login: 'fixture', authenticated: true, expiresAt: Date.now() + 60_000 })
    if (path === '/api/data') {
      if (options?.method === 'PUT') {
        writes++
        remote = applyBatch(remote, JSON.parse(String(options.body)).batch).document
      }
      return reply()
    }
    throw new Error(`Unexpected test request: ${path}`)
  }))
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const button = (label: RegExp) => {
    const element = [...host.querySelectorAll<HTMLButtonElement>('button')].find(el => label.test(el.textContent ?? ''))
    expect(element, String(label)).toBeDefined()
    return element!
  }
  const click = (label: RegExp) => act(async () => button(label).click())
  const waitFor = (check: () => void) => vi.waitFor(async () => {
    await act(async () => {})
    check()
  })
  try {
    const { default: App } = await import('./App')
    await act(async () => root.render(<App />))
    await waitFor(() => expect(loadWorkspace().baseRevision).toBe(1))
    await click(/^\s*Settings\s*$/)
    await click(/Data management/i)
    const current = loadWorkspace()
    const file = new File([JSON.stringify(exportLocalBackup({ ...current, data: snapshot(1200) }, date))], 'backup.json')
    const input = host.querySelector<HTMLInputElement>('.cloud-backup-import input')!
    expect(input).not.toBeNull()
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
    await waitFor(() => expect(host.querySelectorAll('.cloud-conflict-row')).toHaveLength(1))
    expect(button(/Approve merge/).disabled).toBe(true)
    const select = async (label: string, amount: string) => {
      const option = [...host.querySelectorAll<HTMLLabelElement>('.cloud-conflict-row label')].find(el => el.textContent?.trim() === label)
      expect(option).toBeDefined()
      await act(async () => option!.querySelector('input')!.click())
      const value = [...host.querySelectorAll('.cloud-merge-review .migration-summary-grid > div')].find(el => el.querySelector('span')?.textContent === 'Asking value')
      expect(value?.querySelector('b')?.textContent).toBe(`$18.00 → ${amount} · cloud $18.00`)
    }
    await select('Keep local', '$12.00')
    await select('Keep cloud', '$18.00')
    await select(choice, expected)
    expect(writes).toBe(0)
    expect(loadWorkspace().data.items[0].askingCents).toBe(1800)
    await click(/Approve merge/)
    await waitFor(() => expect(loadWorkspace().baseRevision).toBe(2))
    expect(writes).toBe(1)
    expect(remote.data.items[0].askingCents).toBe(savedCents)
    expect(remote.data.units).toEqual(snapshot(savedCents).units)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    localStorage.clear()
    window.location.hash = ''
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  }
})
