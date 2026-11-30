import { describe, expect, it } from 'vitest'
import { beginSpeechDiagnosticAttempt, formatSpeechDiagnosticReport, getSpeechDiagnosticAttemptCount, getSpeechDiagnosticEvents, recordSpeechDiagnosticEvent } from './speechDiagnostics'

describe('copyable speech diagnostics', () => {
  it('reports API exposure, standalone mode, current state, errors, and bounded event history without transcripts', () => {
    const report = formatSpeechDiagnosticReport({
      apiAvailable: true,
      apiName: 'webkitSpeechRecognition',
      standalone: true,
      phase: 'error',
      interpretationAttempts: 0,
      errorCode: 'network',
      nativeSessionState:'termination-unconfirmed',
      events: Array.from({ length: 24 }, (_, index) => ({ attempt:1,sessionId:'S1',at: index * 1000, event: `event-${index}`, ...(index === 23 ? { code: 'network' } : {}) })),
    })
    expect(report).toContain('webkitSpeechRecognition')
    expect(report).toContain('Standalone app display: yes')
    expect(report).toContain('Last recognition error code: network')
    expect(report).toContain('Native recognition session: termination-unconfirmed')
    expect(report).toContain('Another microphone attempt permitted: no')
    expect(report).toContain('event-23')
    expect(report).not.toContain('event-0')
    expect(report).not.toContain('VI Music')
    expect(report).not.toContain('access_token')
    expect(report).toContain('transcript content omitted')
  })

  it('clearly identifies browsers that do not expose speech recognition', () => {
    expect(formatSpeechDiagnosticReport({ apiAvailable: false, apiName: 'unavailable', standalone: false, phase: 'ready', interpretationAttempts: 0, errorCode: '', events: [] })).toContain('Speech API exposed: no')
  })

  it('keeps a bounded transcript-free event history across recognition attempts in this app session',()=>{
    const before=getSpeechDiagnosticEvents().length
    const first=beginSpeechDiagnosticAttempt(false)
    recordSpeechDiagnosticEvent(first.attempt,first.sessionId,first.startedAt,'recognition_start')
    const second=beginSpeechDiagnosticAttempt(true)
    recordSpeechDiagnosticEvent(second.attempt,second.sessionId,second.startedAt,'audio_start')
    const events=getSpeechDiagnosticEvents().slice(before)
    expect(getSpeechDiagnosticAttemptCount()).toBeGreaterThanOrEqual(2)
    expect(events.map((event)=>event.sessionId)).toEqual([first.sessionId,first.sessionId,second.sessionId,second.sessionId,second.sessionId])
    expect(events[0].code).toBe('previous_recognizer_registered=no')
    expect(events[3].code).toBe('previous_recognizer_registered=yes')
    expect(formatSpeechDiagnosticReport({apiAvailable:true,apiName:'webkitSpeechRecognition',standalone:true,phase:'listening',interpretationAttempts:0,errorCode:'',events}).match(/start_requested_by_tap/g)).toHaveLength(2)
    expect(JSON.stringify(events)).not.toContain('VI Music')
  })

  it('records session release, blocked retries, and cue events without storing recognized words',()=>{
    const before=getSpeechDiagnosticEvents().length
    const current=beginSpeechDiagnosticAttempt(false)
    for(const event of ['webkit_priming_cue_started','webkit_priming_cue_ended','recognition_start_requested','audio_start','speech_start','final_transcript_received','recognition_end','cleanup_completed','next_attempt_permitted'])recordSpeechDiagnosticEvent(current.attempt,current.sessionId,current.startedAt,event)
    const events=getSpeechDiagnosticEvents().slice(before).filter((event)=>event.sessionId===current.sessionId)
    expect(events.map((event)=>event.event)).toEqual(['retry_requested','start_requested_by_tap','webkit_priming_cue_started','webkit_priming_cue_ended','recognition_start_requested','audio_start','speech_start','final_transcript_received','recognition_end','cleanup_completed','next_attempt_permitted'])
    expect(JSON.stringify(events)).not.toContain('How many items')
    expect(JSON.stringify(events)).not.toContain('Madden')
  })
})
