// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TrackerData, InventoryItem } from '../domain'
import { VoiceCommandDialog } from './VoiceCommandDialog'
import type { QuickSaleInput } from '../quickSale'

type ConfirmSale = (selections: {itemId:string;quantity:number}[], input:QuickSaleInput) => Promise<void>
type DialogProps = React.ComponentProps<typeof VoiceCommandDialog>
const titleSet = [
  ['ace-id', 'Ace Ventura Collection — Pet Detective / When Nature Calls'],
  ['lost-id', 'The Lost Boys Collection — The Lost Boys / Lost Boys: The Tribe'],
  ['laugh-id', 'The Laugh Out Loud — 6-Movie Collection'],
] as const

function inventory():TrackerData {
  const items:InventoryItem[]=titleSet.map(([id,title])=>({id,title,description:'DVD collection',category:'DVD collection',quantity:1,originalQuantity:1,lotId:null,costCents:100,askingCents:0,platform:'',status:'acquired'}))
  return {lots:[],items,sales:[],expenses:[],credit:[],platforms:[],units:items.map((item,index)=>({id:`unit-${index+1}`,itemId:item.id,copyNumber:1,status:'acquired'}))}
}

const commandText='I sold the Ace Ventura Collection DVD, The Lost Boys Collection DVD, and the Laugh Out Loud Six Movie Collection DVD as a bundle for nine dollars.'
const interpretButton=(host:HTMLElement)=>[...host.querySelectorAll('button')].find((button)=>button.textContent?.includes('Interpret command')) as HTMLButtonElement
const flush=async()=>{await Promise.resolve();await Promise.resolve()}
function setControlValue(control:HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement,value:string) {
  const prototype=control instanceof HTMLInputElement?HTMLInputElement.prototype:control instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLTextAreaElement.prototype
  Object.getOwnPropertyDescriptor(prototype,'value')?.set?.call(control,value)
  control.dispatchEvent(new Event('input',{bubbles:true}))
  control.dispatchEvent(new Event('change',{bubbles:true}))
}
function renderDialog(props:Partial<DialogProps>={}) {
  const host=document.createElement('div');document.body.append(host)
  const root:Root=createRoot(host)
  const onConfirmSale=props.onConfirmSale??vi.fn<ConfirmSale>().mockResolvedValue(undefined)
  const defaults:DialogProps={data:inventory(),authenticated:true,verifySession:vi.fn().mockResolvedValue(undefined),onClose:vi.fn(),onConfirmSale,onConfirmFinancial:vi.fn().mockResolvedValue(undefined),onOpenLot:vi.fn()}
  act(()=>root.render(<VoiceCommandDialog {...defaults} {...props} onConfirmSale={onConfirmSale}/>))
  return {host,root,onConfirmSale}
}
async function showBundleProposal(host:HTMLElement) {
  const command=host.querySelector('textarea')!
  await act(async()=>{setControlValue(command,commandText);await flush()})
  await act(async()=>{interpretButton(host).click();await flush()})
  expect(host.textContent).toContain('Proposed bundle sale · not saved')
  expect(host.textContent).toContain('3 title targets · 3 matched · 0 unresolved')
}
async function fillBundleForm(host:HTMLElement) {
  const form=host.querySelector<HTMLFormElement>('form.voice-sale-form')!
  await act(async()=>{
    setControlValue(form.querySelector<HTMLInputElement>('input[type="date"]')!,'2026-11-30')
    setControlValue(form.querySelector<HTMLSelectElement>('select[name="platform"]')!,'Vinted')
    const prices=form.querySelectorAll<HTMLInputElement>('input[type="number"]')
    setControlValue(prices[0],'9')
    setControlValue(prices[1],'0.00')
    setControlValue(prices[2],'1')
    setControlValue(prices[3],'2')
    const paid=form.querySelector<HTMLInputElement>('input[name="paymentReceived"]')!
    paid.click()
    await flush()
  })
  // Happy DOM currently misreports stepMismatch for valid number inputs with
  // step="0.01". Keep the native required/range checks under test while
  // avoiding that environment-specific decimal-step discrepancy.
  form.querySelectorAll<HTMLInputElement>('input[type="number"]').forEach((input)=>{input.step='any'})
  await act(async()=>{form.dispatchEvent(new Event('input',{bubbles:true}));await flush()})
  expect(form.checkValidity()).toBe(true)
  return form
}
function submit(form:HTMLFormElement) { form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})) }

beforeEach(()=>{Object.defineProperty(globalThis,'IS_REACT_ACT_ENVIRONMENT',{configurable:true,value:true})})
afterEach(()=>{act(()=>{for(const child of [...document.body.children])if(child.tagName==='DIV')child.remove()})})

describe('voice sale form submission',()=>{
  it('snapshots a three-item $9 bundle before async auth, preserves details, and ignores repeat submits',async()=>{
    let releaseAuth!:()=>void,releaseSave!:()=>void
    const authGate=new Promise<void>((resolve)=>{releaseAuth=resolve}),saveGate=new Promise<void>((resolve)=>{releaseSave=resolve})
    const verifySession=vi.fn().mockResolvedValueOnce(undefined).mockReturnValueOnce(authGate)
    const onConfirmSale=vi.fn<ConfirmSale>().mockReturnValue(saveGate)
    const {host,root}=renderDialog({verifySession,onConfirmSale})
    try {
      await showBundleProposal(host)
      expect(onConfirmSale).not.toHaveBeenCalled() // Interpreting speech only proposes a sale.
      const form=await fillBundleForm(host)
      await act(async()=>{(form.querySelector('button[type="submit"]') as HTMLButtonElement).click();await flush()})
      expect(verifySession).toHaveBeenCalledTimes(2)
      expect(onConfirmSale).not.toHaveBeenCalled()
      await act(async()=>{submit(form);submit(form);await flush()})
      await act(async()=>{releaseAuth();await authGate;await flush()})
      expect(onConfirmSale).toHaveBeenCalledTimes(1)
      const [selections,input]=onConfirmSale.mock.calls[0]
      expect(selections).toEqual([{itemId:'ace-id',quantity:1},{itemId:'lost-id',quantity:1},{itemId:'laugh-id',quantity:1}])
      expect(input).toMatchObject({date:'2026-11-30',platform:'Vinted',grossCents:900,feeCents:0,shippingCents:100,otherExpenseCents:200,quantity:3,paymentReceived:true,externalSource:'voice-command'})
      expect(input.externalId).toMatch(/^voice-/)
      await act(async()=>{submit(form);releaseSave();await saveGate;await flush()})
      expect(onConfirmSale).toHaveBeenCalledTimes(1)
      expect(host.textContent).not.toContain('Sale recorded')
    } finally {act(()=>root.unmount())}
  })

  it('does not call the sale callback when asynchronous session verification fails',async()=>{
    const verifySession=vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Session expired.'))
    const {host,root,onConfirmSale}=renderDialog({verifySession})
    try {
      await showBundleProposal(host)
      const form=await fillBundleForm(host)
      await act(async()=>{(form.querySelector('button[type="submit"]') as HTMLButtonElement).click();await flush()})
      expect(onConfirmSale).not.toHaveBeenCalled()
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('Session expired.')
    } finally {act(()=>root.unmount())}
  })

  it('reports a rejected transaction without showing a successful sale',async()=>{
    const onConfirmSale=vi.fn<ConfirmSale>().mockRejectedValue(new Error('Cloud save failed.'))
    const {host,root}=renderDialog({onConfirmSale})
    try {
      await showBundleProposal(host)
      const form=await fillBundleForm(host)
      await act(async()=>{(form.querySelector('button[type="submit"]') as HTMLButtonElement).click();await flush();await flush()})
      expect(onConfirmSale).toHaveBeenCalledTimes(1)
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('Cloud save failed.')
      expect(host.textContent).not.toContain('Sale recorded')
    } finally {act(()=>root.unmount())}
  })

  it('keeps single-item voice sale confirmation working with the same async form snapshot',async()=>{
    const item=inventory().items[0]
    const verifySession=vi.fn().mockResolvedValue(undefined)
    const onConfirmSale=vi.fn<ConfirmSale>().mockResolvedValue(undefined)
    const {host,root}=renderDialog({data:{...inventory(),items:[item],units:[{id:'unit-1',itemId:item.id,copyNumber:1,status:'acquired'}],platforms:[{id:'vinted',name:'Vinted',kind:'sales'}]},verifySession,onConfirmSale})
    try {
      await act(async()=>{setControlValue(host.querySelector('textarea')!,'Sold Ace Ventura Collection for four dollars on Vinted.');await flush()})
      await act(async()=>{interpretButton(host).click();await flush()})
      expect(host.textContent).toContain('Proposed sale · not saved')
      expect(onConfirmSale).not.toHaveBeenCalled()
      const form=host.querySelector<HTMLFormElement>('form.voice-sale-form')!
      form.querySelectorAll<HTMLInputElement>('input[type="number"]').forEach((input)=>{input.step='any'})
      expect(form.checkValidity()).toBe(true)
      await act(async()=>{(form.querySelector('button[type="submit"]') as HTMLButtonElement).click();await flush()})
      expect(onConfirmSale).toHaveBeenCalledTimes(1)
      expect(onConfirmSale.mock.calls[0][0]).toEqual([{itemId:'ace-id',quantity:1}])
      expect(onConfirmSale.mock.calls[0][1]).toMatchObject({platform:'Vinted',grossCents:400,feeCents:0,shippingCents:0,paymentReceived:false})
    } finally {act(()=>root.unmount())}
  })
})
