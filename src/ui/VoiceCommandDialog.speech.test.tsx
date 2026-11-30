// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InventoryItem, TrackerData } from '../domain'
import { recordQuickSale } from '../quickSale'
import type { QuickSaleInput } from '../quickSale'
import { getNativeSpeechSessionState, type SpeechRecognizer } from '../speechRecognition'
import { VoiceCommandDialog } from './VoiceCommandDialog'

class MockRecognition implements SpeechRecognizer {
  lang='';continuous=false;interimResults=false
  onresult:SpeechRecognizer['onresult']=null;onerror:SpeechRecognizer['onerror']=null;onstart:SpeechRecognizer['onstart']=null
  onaudiostart:SpeechRecognizer['onaudiostart']=null;onaudioend:SpeechRecognizer['onaudioend']=null
  onspeechstart:SpeechRecognizer['onspeechstart']=null;onspeechend:SpeechRecognizer['onspeechend']=null
  onnomatch:SpeechRecognizer['onnomatch']=null;onend:SpeechRecognizer['onend']=null
  startCalls=0;stopCalls=0;abortCalls=0;throwOnStart=false
  constructor(readonly owner:MockSpeechService){this.throwOnStart=owner.nextStartThrows;owner.nextStartThrows=false;owner.recognizers.push(this)}
  start(){this.startCalls++;if(this.throwOnStart)throw new Error('native start rejected');this.onstart?.()}
  stop(){this.stopCalls++}
  abort(){this.abortCalls++}
  audio(){this.onaudiostart?.()}
  speech(){this.onspeechstart?.()}
  final(transcript:string){this.onresult?.({resultIndex:0,results:[{isFinal:true,0:{transcript}}]})}
  end(){this.onend?.()}
}
class FakeUtterance {
  lang='';volume=1;rate=1
  onend:(()=>void)|null=null
  onerror:(()=>void)|null=null
  end(){this.onend?.()}
  fail(){this.onerror?.()}
}
class MockSpeechService {
  recognizers:MockRecognition[]=[];utterances:FakeUtterance[]=[];nextStartThrows=false;speak=vi.fn((utterance:SpeechSynthesisUtterance)=>this.utterances.push(utterance as unknown as FakeUtterance));cancel=vi.fn()
  get synthesis(){return {speak:this.speak,cancel:this.cancel,speaking:false,pending:false,paused:false} as unknown as SpeechSynthesis}
  constructor(){Object.defineProperty(window,'webkitSpeechRecognition',{configurable:true,value:class extends MockRecognition{constructor(){super(service)}}});Object.defineProperty(window,'speechSynthesis',{configurable:true,value:this.synthesis});vi.stubGlobal('SpeechSynthesisUtterance',FakeUtterance)}
}

const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve()}
const item:InventoryItem={id:'ace',title:'Ace Ventura Collection — Pet Detective / When Nature Calls',description:'DVD collection',category:'DVD collection',quantity:1,originalQuantity:1,lotId:null,costCents:100,askingCents:400,platform:'Vinted',status:'acquired'}
function dataFixture():TrackerData{return {lots:[],items:[{...item}],sales:[],expenses:[],credit:[],platforms:[{id:'vinted',name:'Vinted',kind:'sales'}],units:[{id:'ace-unit',itemId:'ace',copyNumber:1,status:'acquired'}]}}
const propsFor=(data:TrackerData,onConfirmSale:(selections:{itemId:string;quantity:number}[],input:QuickSaleInput)=>Promise<void>,onClose=vi.fn())=>({data,authenticated:true,verifySession:vi.fn().mockResolvedValue(undefined),onClose,onConfirmSale,onConfirmFinancial:vi.fn().mockResolvedValue(undefined),onOpenLot:vi.fn()})
function setValue(control:HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement,value:string){const prototype=control instanceof HTMLInputElement?HTMLInputElement.prototype:control instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLTextAreaElement.prototype;Object.getOwnPropertyDescriptor(prototype,'value')?.set?.call(control,value);control.dispatchEvent(new Event('input',{bubbles:true}));control.dispatchEvent(new Event('change',{bubbles:true}))}
function makeRendered(data:TrackerData,onConfirmSale:(selections:{itemId:string;quantity:number}[],input:QuickSaleInput)=>Promise<void>,onClose=vi.fn()){
  const host=document.createElement('div');document.body.append(host);const root:Root=createRoot(host);const props=propsFor(data,onConfirmSale,onClose)
  act(()=>root.render(<VoiceCommandDialog {...props}/>))
  return {host,root,props,onClose}
}
async function tapSpeak(host:HTMLElement,service:MockSpeechService){
  const button=host.querySelector<HTMLButtonElement>('button.voice-mic')!
  await act(async()=>{button.click();await flush()})
  const recognition=service.recognizers.at(-1)!
  const utterance=service.utterances.at(-1)
  if(utterance)await act(async()=>{utterance.end();await flush()})
  return recognition
}
async function finishRecognized(host:HTMLElement,recognition:MockRecognition,transcript:string){
  await act(async()=>{recognition.audio();recognition.speech();recognition.final(transcript);recognition.end();await flush()})
  expect(host.querySelector('textarea')?.value).toBe(transcript)
}

let service:MockSpeechService
let rendered:{host:HTMLElement;root:Root;props:ReturnType<typeof propsFor>;onClose:ReturnType<typeof vi.fn>}|null=null
let userAgentDescriptor:PropertyDescriptor|undefined
let platformDescriptor:PropertyDescriptor|undefined
let recognitionDescriptor:PropertyDescriptor|undefined
let synthesisDescriptor:PropertyDescriptor|undefined

beforeEach(()=>{
  Object.defineProperty(globalThis,'IS_REACT_ACT_ENVIRONMENT',{configurable:true,value:true})
  userAgentDescriptor=Object.getOwnPropertyDescriptor(navigator,'userAgent');platformDescriptor=Object.getOwnPropertyDescriptor(navigator,'platform')
  recognitionDescriptor=Object.getOwnPropertyDescriptor(window,'webkitSpeechRecognition');synthesisDescriptor=Object.getOwnPropertyDescriptor(window,'speechSynthesis')
  Object.defineProperty(navigator,'userAgent',{configurable:true,value:'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'})
  Object.defineProperty(navigator,'platform',{configurable:true,value:'iPhone'})
  service=new MockSpeechService()
})
afterEach(()=>{
  if(rendered){act(()=>rendered!.root.unmount());rendered!.host.remove();rendered=null}
  for(const child of [...document.body.children])if(child.tagName==='DIV')child.remove()
  vi.useRealTimers();vi.unstubAllGlobals()
  if(userAgentDescriptor)Object.defineProperty(navigator,'userAgent',userAgentDescriptor);else delete (navigator as {userAgent?:string}).userAgent
  if(platformDescriptor)Object.defineProperty(navigator,'platform',platformDescriptor);else delete (navigator as {platform?:string}).platform
  if(recognitionDescriptor)Object.defineProperty(window,'webkitSpeechRecognition',recognitionDescriptor);else Reflect.deleteProperty(window,'webkitSpeechRecognition')
  if(synthesisDescriptor)Object.defineProperty(window,'speechSynthesis',synthesisDescriptor);else Reflect.deleteProperty(window,'speechSynthesis')
})

describe('iPhone WebKit Command microphone integration',()=>{
  it('interprets five consecutive commands in one mounted Command dialog',async()=>{
    const save=vi.fn<ReturnType<typeof propsFor>['onConfirmSale']>().mockResolvedValue(undefined)
    rendered=makeRendered(dataFixture(),save)
    for(let attempt=1;attempt<=5;attempt++){
      const recognition=await tapSpeak(rendered.host,service)
      expect(recognition.startCalls).toBe(1)
      expect(recognition.continuous).toBe(false)
      expect(service.utterances[attempt-1].volume).toBeGreaterThan(0)
      await finishRecognized(rendered.host,recognition,'How many items do I have available?')
      expect(rendered.host.textContent).toContain('Inventory result')
    }
    expect(service.recognizers).toHaveLength(5)
    expect(service.utterances).toHaveLength(5)
    expect(rendered.host.textContent).toContain('Interpretation 5')
    expect(save).not.toHaveBeenCalled()
    expect(getNativeSpeechSessionState()).toBe('idle')
  })

  it('records one confirmed sale, closes and reopens Command, then recognizes a second query',async()=>{
    let current=dataFixture();let nextId=0
    const save=vi.fn(async(selections:{itemId:string;quantity:number}[],input:QuickSaleInput)=>{const result=recordQuickSale(current,selections[0].itemId,input,()=>`synthetic-${++nextId}`);current=result.data})
    rendered=makeRendered(current,save)
    const first=await tapSpeak(rendered.host,service)
    await finishRecognized(rendered.host,first,'Sold Ace Ventura Collection for four dollars on Vinted.')
    const form=rendered.host.querySelector<HTMLFormElement>('form.voice-sale-form')!
    form.querySelectorAll<HTMLInputElement>('input[type="number"]').forEach(input=>{input.step='any'})
    setValue(form.querySelector<HTMLInputElement>('input[name="saleAmountEntry"]')!,'4.00')
    form.querySelector<HTMLInputElement>('input[name="paymentReceived"]')!.click()
    expect(form.checkValidity()).toBe(true)
    await act(async()=>{form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();await flush()})
    expect(save).toHaveBeenCalledTimes(1)
    expect(current.sales).toHaveLength(1)
    expect(current.sales[0].grossCents).toBe(400)
    expect(current.sales[0].paymentStatus).toBe('paid')
    expect(current.items[0].quantity).toBe(0)
    expect(current.units?.[0].status).toBe('completed')
    await act(async()=>{rendered!.host.querySelector<HTMLButtonElement>('button[aria-label="Close voice command"]')!.click();await flush()})
    expect(rendered.onClose).toHaveBeenCalledTimes(1)
    act(()=>rendered!.root.render(null))
    const props=propsFor(current,save)
    act(()=>rendered!.root.render(<VoiceCommandDialog {...props}/>))
    const second=await tapSpeak(rendered.host,service)
    await finishRecognized(rendered.host,second,'How many items have sold?')
    expect(rendered.host.textContent).toContain('Inventory result')
    expect(save).toHaveBeenCalledTimes(1)
    expect(current.sales).toHaveLength(1)
  })

  it('cancels a pending WebKit readiness cue without aborting an unstarted native recognizer',async()=>{
    const save=vi.fn<ReturnType<typeof propsFor>['onConfirmSale']>().mockResolvedValue(undefined)
    rendered=makeRendered(dataFixture(),save)
    await act(async()=>{rendered!.host.querySelector<HTMLButtonElement>('button.voice-mic')!.click();await flush()})
    const unstarted=service.recognizers[0]
    expect(unstarted.startCalls).toBe(0)
    await act(async()=>{rendered!.host.querySelector<HTMLButtonElement>('button.voice-mic')!.click();await flush()})
    expect(unstarted.abortCalls).toBe(0)
    expect(getNativeSpeechSessionState()).toBe('idle')
    const fresh=await tapSpeak(rendered!.host,service)
    await finishRecognized(rendered!.host,fresh,'How many items do I have available?')
    expect(save).not.toHaveBeenCalled()
  })

  it('preserves a transcript without onend, blocks overlap, and permits retry after a delayed native end',async()=>{
    vi.useFakeTimers()
    const save=vi.fn<ReturnType<typeof propsFor>['onConfirmSale']>().mockResolvedValue(undefined)
    rendered=makeRendered(dataFixture(),save)
    const first=await tapSpeak(rendered.host,service)
    await act(async()=>{first.audio();first.final('How many items do I have available?');await flush()})
    await act(async()=>{await vi.advanceTimersByTimeAsync(7200);await flush()})
    expect(rendered.host.textContent).toContain('Inventory result')
    expect(first.abortCalls).toBe(0)
    expect(getNativeSpeechSessionState()).toBe('termination-unconfirmed')
    expect(rendered.host.textContent).toContain('retry blocked')
    expect(service.recognizers).toHaveLength(1)
    await act(async()=>{first.end();await flush()})
    expect(getNativeSpeechSessionState()).toBe('idle')
    const retry=await tapSpeak(rendered.host,service)
    await finishRecognized(rendered.host,retry,'How many items have sold?')
    expect(service.recognizers).toHaveLength(2)
    expect(save).not.toHaveBeenCalled()
  })

  it('retains the native-session guard across cancel, close, and dialog remount when WebKit refuses to end',async()=>{
    vi.useFakeTimers()
    const save=vi.fn<ReturnType<typeof propsFor>['onConfirmSale']>().mockResolvedValue(undefined)
    rendered=makeRendered(dataFixture(),save)
    const old=await tapSpeak(rendered.host,service)
    await act(async()=>{rendered!.host.querySelector<HTMLButtonElement>('button.voice-cancel')!.click();await flush()})
    expect(old.stopCalls).toBe(1)
    expect(old.abortCalls).toBe(0)
    await act(async()=>{rendered!.host.querySelector<HTMLButtonElement>('button[aria-label="Close voice command"]')!.click();await flush()})
    act(()=>rendered!.root.render(null))
    await act(async()=>{await vi.advanceTimersByTimeAsync(1200);await flush()})
    const props=propsFor(dataFixture(),save)
    act(()=>rendered!.root.render(<VoiceCommandDialog {...props}/>))
    const recognizersBefore=service.recognizers.length
    await act(async()=>{rendered!.host.querySelector<HTMLButtonElement>('button.voice-mic')!.click();await flush()})
    expect(service.recognizers).toHaveLength(recognizersBefore)
    expect(rendered!.host.querySelector('[role="alert"]')?.textContent).toContain('will not start overlapping')
    await act(async()=>{old.end();await flush()})
    const fresh=await tapSpeak(rendered!.host,service)
    await finishRecognized(rendered!.host,fresh,'How many items do I have available?')
    expect(service.recognizers).toHaveLength(recognizersBefore+1)
    expect(save).not.toHaveBeenCalled()
  })

  it('uses a graceful stop after a WebKit listening timeout rather than aborting the native service',async()=>{
    vi.useFakeTimers()
    const save=vi.fn<ReturnType<typeof propsFor>['onConfirmSale']>().mockResolvedValue(undefined)
    rendered=makeRendered(dataFixture(),save)
    const stalled=await tapSpeak(rendered.host,service)
    await act(async()=>{stalled.audio();await vi.advanceTimersByTimeAsync(45_000);await flush()})
    expect(stalled.stopCalls).toBe(1)
    expect(stalled.abortCalls).toBe(0)
    expect(getNativeSpeechSessionState()).toBe('listening')
    await act(async()=>{stalled.end();await flush()})
    expect(getNativeSpeechSessionState()).toBe('idle')
    expect(rendered.host.textContent).toContain('speech service returned no transcript')
    expect(save).not.toHaveBeenCalled()
  })

  it('surfaces a deaf second session, preserves typing fallback, and ignores stale first-session events',async()=>{
    vi.useFakeTimers()
    const save=vi.fn<ReturnType<typeof propsFor>['onConfirmSale']>().mockResolvedValue(undefined)
    rendered=makeRendered(dataFixture(),save)
    const first=await tapSpeak(rendered!.host,service)
    await finishRecognized(rendered!.host,first,'How many items do I have available?')
    const second=await tapSpeak(rendered!.host,service)
    await act(async()=>{second.audio();await flush()})
    await act(async()=>{await vi.advanceTimersByTimeAsync(10_000);await flush()})
    expect(rendered!.host.textContent).toContain('No recognized words have arrived yet')
    await act(async()=>{rendered!.host.querySelector<HTMLButtonElement>('button.voice-cancel')!.click();await flush()})
    await act(async()=>{second.end();await flush()})
    const text=rendered!.host.querySelector('textarea')!
    await act(async()=>{setValue(text,'How many items have been sold?');await flush()})
    await act(async()=>{[...rendered!.host.querySelectorAll('button')].find(button=>button.textContent?.includes('Interpret command'))!.click();await flush()})
    expect(rendered!.host.textContent).toContain('Inventory result')
    await act(async()=>{first.final('stale prior command');await flush()})
    expect(rendered.host.querySelector('textarea')?.value).toBe('How many items have been sold?')
    expect(save).not.toHaveBeenCalled()
  })

  it('cleans up a failed second start and retries only after its delayed end event',async()=>{
    const save=vi.fn<ReturnType<typeof propsFor>['onConfirmSale']>().mockResolvedValue(undefined)
    rendered=makeRendered(dataFixture(),save)
    const first=await tapSpeak(rendered.host,service)
    await finishRecognized(rendered.host,first,'How many items do I have available?')
    service.nextStartThrows=true
    const second=await tapSpeak(rendered.host,service)
    expect(rendered.host.querySelector('[role="alert"]')?.textContent).toContain('could not start speech recognition')
    expect(getNativeSpeechSessionState()).toBe('termination-unconfirmed')
    await act(async()=>{second.end();await flush()})
    const third=await tapSpeak(rendered.host,service)
    await finishRecognized(rendered.host,third,'How many items have sold?')
    expect(service.recognizers).toHaveLength(3)
    expect(save).not.toHaveBeenCalled()
  })
})
