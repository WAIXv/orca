import { describe, expect, it } from 'vitest'
import { decodePiTranscriptLine } from './transcript-line-decoders'

describe('decodePiTranscriptLine', () => {
  it('decodes a user message', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'entry-1',
      timestamp: '2026-06-18T00:00:00.000Z',
      message: { role: 'user', content: 'Fix the bug' }
    })
    expect(decodePiTranscriptLine(line, 'fb-1')).toEqual({
      id: 'entry-1',
      role: 'user',
      blocks: [{ type: 'text', text: 'Fix the bug' }],
      timestamp: Date.parse('2026-06-18T00:00:00.000Z'),
      source: 'transcript'
    })
  })

  it('decodes assistant text, thinking, and tool-call blocks in one message', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'entry-2',
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Let me check the file' },
          { type: 'text', text: 'Reading the file now.' },
          { type: 'toolCall', id: 'call-1', name: 'read_file', arguments: { path: 'a.ts' } }
        ]
      }
    })
    expect(decodePiTranscriptLine(line, 'fb-2')).toEqual({
      id: 'entry-2',
      role: 'assistant',
      blocks: [
        { type: 'text', text: 'Let me check the file', isReasoning: true },
        { type: 'text', text: 'Reading the file now.' },
        { type: 'tool-call', name: 'read_file', input: { path: 'a.ts' } }
      ],
      timestamp: null,
      source: 'transcript'
    })
  })

  it('drops the tool name pi records, leaving Orca to pair by FIFO ordinal', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'entry-3',
      message: {
        role: 'toolResult',
        toolCallId: 'call-1',
        toolName: 'read_file',
        content: [{ type: 'text', text: 'file contents' }]
      }
    })
    expect(decodePiTranscriptLine(line, 'fb-3')).toEqual({
      id: 'entry-3',
      role: 'tool',
      blocks: [{ type: 'tool-result', output: 'file contents' }],
      timestamp: null,
      source: 'transcript'
    })
  })

  it('flags an errored tool result', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'entry-4',
      message: {
        role: 'toolResult',
        isError: true,
        content: [{ type: 'text', text: 'ENOENT' }]
      }
    })
    expect(decodePiTranscriptLine(line, 'fb-4')).toMatchObject({
      role: 'tool',
      blocks: [{ type: 'tool-result', output: 'ENOENT', isError: true }]
    })
  })

  it('decodes a successful bash execution', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'entry-5',
      message: { role: 'bashExecution', command: 'ls', output: 'a.ts\nb.ts', exitCode: 0 }
    })
    expect(decodePiTranscriptLine(line, 'fb-5')).toMatchObject({
      role: 'system',
      blocks: [{ type: 'text', text: '$ ls\n```\na.ts\nb.ts\n```' }]
    })
  })

  it('marks a failed bash execution', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'entry-6',
      message: { role: 'bashExecution', command: 'false', output: '', exitCode: 1 }
    })
    const decoded = decodePiTranscriptLine(line, 'fb-6')
    expect(decoded?.blocks[0]).toMatchObject({ type: 'text' })
    const text = decoded?.blocks[0]?.type === 'text' ? decoded.blocks[0].text : ''
    expect(text).toContain('⚠️')
    expect(text).toContain('$ false')
  })

  it('decodes a custom message, defaulting text when content is empty', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'entry-7',
      message: { role: 'custom', customType: 'plan-update', content: 'Step 2 done' }
    })
    expect(decodePiTranscriptLine(line, 'fb-7')).toMatchObject({
      role: 'system',
      blocks: [{ type: 'text', text: '[plan-update] Step 2 done' }]
    })

    const emptyLine = JSON.stringify({
      type: 'message',
      id: 'entry-8',
      message: { role: 'custom', customType: 'plan-update', content: '' }
    })
    expect(decodePiTranscriptLine(emptyLine, 'fb-8')).toMatchObject({
      role: 'system',
      blocks: [{ type: 'text', text: '[plan-update]' }]
    })
  })

  it('decodes a top-level compaction entry', () => {
    const line = JSON.stringify({ type: 'compaction', id: 'entry-9', summary: 'Trimmed old turns' })
    expect(decodePiTranscriptLine(line, 'fb-9')).toMatchObject({
      role: 'system',
      blocks: [{ type: 'text', text: '📦 Compaction: Trimmed old turns' }]
    })
  })

  it('decodes a top-level branch_summary entry', () => {
    const line = JSON.stringify({
      type: 'branch_summary',
      id: 'entry-10',
      summary: 'Forked to try approach B'
    })
    expect(decodePiTranscriptLine(line, 'fb-10')).toMatchObject({
      role: 'system',
      blocks: [{ type: 'text', text: '🌿 Branch: Forked to try approach B' }]
    })
  })

  it('prefers the message timestamp over the entry timestamp', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'entry-11',
      timestamp: '2026-01-01T00:00:00.000Z',
      message: { role: 'user', content: 'hi', timestamp: 1750000000000 }
    })
    expect(decodePiTranscriptLine(line, 'fb-11')?.timestamp).toBe(1750000000000)
  })

  it('falls back to the entry timestamp when the message timestamp is invalid', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'entry-12',
      timestamp: '2026-01-01T00:00:00.000Z',
      message: { role: 'user', content: 'hi', timestamp: 'not-a-date' }
    })
    expect(decodePiTranscriptLine(line, 'fb-12')?.timestamp).toBe(
      Date.parse('2026-01-01T00:00:00.000Z')
    )
  })

  it('returns a null timestamp (not NaN) when neither timestamp is present', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'entry-13',
      message: { role: 'user', content: 'hi' }
    })
    expect(decodePiTranscriptLine(line, 'fb-13')?.timestamp).toBeNull()
  })

  it('keeps inline base64 images visible as an attachment ref', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'entry-14',
      message: {
        role: 'user',
        content: [
          { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
          { type: 'text', text: 'What is this?' }
        ]
      }
    })
    expect(decodePiTranscriptLine(line, 'fb-14')).toMatchObject({
      role: 'user',
      blocks: [
        { type: 'image-ref', alt: 'Image (image/png)' },
        { type: 'text', text: 'What is this?' }
      ]
    })
  })

  // Real sessions contain 34 such turns (stopReason aborted/error with empty
  // content). Without this they would render as nothing at all.
  it('surfaces an interrupted turn that produced no content', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'entry-15',
      message: {
        role: 'assistant',
        content: [],
        stopReason: 'aborted',
        errorMessage: 'Operation aborted',
        timestamp: 1785345583329
      }
    })
    expect(decodePiTranscriptLine(line, 'fb-15')).toMatchObject({
      role: 'system',
      blocks: [{ type: 'text', text: 'Conversation interrupted' }]
    })
  })

  it('surfaces a failed turn with the provider error message', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'entry-16',
      message: {
        role: 'assistant',
        content: [],
        stopReason: 'error',
        errorMessage: 'Request timed out.'
      }
    })
    expect(decodePiTranscriptLine(line, 'fb-16')).toMatchObject({
      role: 'system',
      blocks: [{ type: 'text', text: '⚠️ Request timed out.' }]
    })
  })

  it('still drops an empty assistant turn that ended normally', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'entry-17',
      message: { role: 'assistant', content: [], stopReason: 'stop' }
    })
    expect(decodePiTranscriptLine(line, 'fb-17')).toBeNull()
  })

  it('keeps partial text from an aborted turn instead of replacing it', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'entry-18',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Partial answer' }],
        stopReason: 'aborted'
      }
    })
    expect(decodePiTranscriptLine(line, 'fb-18')).toMatchObject({
      role: 'assistant',
      blocks: [{ type: 'text', text: 'Partial answer' }]
    })
  })

  it('marks an image returned inside a tool result', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'entry-19',
      message: {
        role: 'toolResult',
        toolCallId: 'call-9',
        toolName: 'screenshot',
        content: [
          { type: 'text', text: 'Captured:' },
          { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }
        ]
      }
    })
    expect(decodePiTranscriptLine(line, 'fb-19')).toMatchObject({
      role: 'tool',
      blocks: [{ type: 'tool-result', output: 'Captured:[image]' }]
    })
  })

  it.each(['session', 'thinking_level_change', 'label', 'session_info'])(
    'skips bookkeeping entry type %s',
    (type) => {
      expect(decodePiTranscriptLine(JSON.stringify({ type }), 'fb-skip')).toBeNull()
    }
  )

  it('renders a visible custom message entry and skips hidden ones', () => {
    const visible = decodePiTranscriptLine(
      JSON.stringify({
        type: 'custom_message',
        id: 'custom-visible',
        customType: 'plan-update',
        display: true,
        content: 'Step 2 done'
      }),
      'fb-custom-visible'
    )
    expect(visible).toMatchObject({
      role: 'system',
      blocks: [
        { type: 'text', text: '[plan-update]' },
        { type: 'text', text: 'Step 2 done' }
      ]
    })
    expect(
      decodePiTranscriptLine(
        JSON.stringify({
          type: 'custom_message',
          id: 'custom-hidden',
          customType: 'plan-update',
          display: false,
          content: 'hidden'
        }),
        'fb-custom-hidden'
      )
    ).toBeNull()
  })

  it('accepts the OMP model field in model-change entries', () => {
    expect(
      decodePiTranscriptLine(
        JSON.stringify({
          type: 'model_change',
          id: 'model-omp',
          provider: 'openai',
          model: 'gpt-5'
        }),
        'fb-model-omp'
      )
    ).toMatchObject({
      role: 'system',
      blocks: [{ type: 'text', text: '🔄 Model: openai/gpt-5' }]
    })
  })

  it('renders thinking as an activity block before a final answer', () => {
    expect(
      decodePiTranscriptLine(
        JSON.stringify({
          type: 'message',
          id: 'final-with-thinking',
          message: {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'private reasoning' },
              { type: 'text', text: 'Public answer' }
            ]
          }
        }),
        'fb-final-thinking'
      )
    ).toMatchObject({
      blocks: [
        { type: 'text', text: 'private reasoning', isReasoning: true },
        { type: 'text', text: 'Public answer' }
      ]
    })
  })

  // Real sessions record extension output as a top-level `custom` entry carrying
  // `data` (e.g. web-search-results). Pi's own tree view buckets these as
  // bookkeeping and hides them, so they must not reach the conversation feed.
  it('skips a top-level custom extension entry', () => {
    const line = JSON.stringify({
      type: 'custom',
      customType: 'web-search-results',
      data: { id: 'ms6', type: 'search', queries: [{ query: 'orca', answer: 'WebUI for PI' }] }
    })
    expect(decodePiTranscriptLine(line, 'fb-custom-entry')).toBeNull()
  })

  it('skips malformed and empty lines', () => {
    expect(decodePiTranscriptLine('not json', 'fb-bad')).toBeNull()
    expect(decodePiTranscriptLine('', 'fb-empty')).toBeNull()
    expect(
      decodePiTranscriptLine(
        JSON.stringify({ type: 'message', id: 'e', message: { role: 'user', content: [] } }),
        'fb-no-blocks'
      )
    ).toBeNull()
  })

  // Orca pairs tool calls to results by FIFO ordinal (native-chat-tool-fold.ts)
  // rather than by toolCallId. Verified against real pi sessions: result order
  // always matches the emitting toolCall order (1227/1227 across 45 sessions).
  it('emits parallel tool calls and results in the order Orca pairs them', () => {
    const rows = [
      { type: 'session', id: 's', cwd: '/repo' },
      { type: 'message', id: 'm1', message: { role: 'user', content: 'Check two files' } },
      {
        type: 'message',
        id: 'm2',
        message: {
          role: 'assistant',
          content: [
            { type: 'toolCall', id: 'tc-a', name: 'read', arguments: { path: 'a.ts' } },
            { type: 'toolCall', id: 'tc-b', name: 'read', arguments: { path: 'b.ts' } }
          ]
        }
      },
      {
        type: 'message',
        id: 'm3',
        message: { role: 'toolResult', toolCallId: 'tc-a', content: [{ type: 'text', text: 'A' }] }
      },
      {
        type: 'message',
        id: 'm4',
        message: { role: 'toolResult', toolCallId: 'tc-b', content: [{ type: 'text', text: 'B' }] }
      },
      { type: 'message', id: 'm5', message: { role: 'assistant', content: 'Both read.' } }
    ]

    const messages = rows
      .map((row, index) => decodePiTranscriptLine(JSON.stringify(row), `fb-turn-${index}`))
      .filter((message) => message !== null)

    expect(messages).toMatchObject([
      { role: 'user' },
      {
        role: 'assistant',
        blocks: [
          { type: 'tool-call', input: { path: 'a.ts' } },
          { type: 'tool-call', input: { path: 'b.ts' } }
        ]
      },
      { role: 'tool', blocks: [{ type: 'tool-result', output: 'A' }] },
      { role: 'tool', blocks: [{ type: 'tool-result', output: 'B' }] },
      { role: 'assistant', blocks: [{ type: 'text', text: 'Both read.' }] }
    ])
  })
})
