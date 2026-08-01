import { describe, it, expect } from 'vitest'
import type { NativeChatMessage } from '../../../../shared/native-chat-types'
import { foldToolMessages, splitNativeChatBlocks } from './native-chat-tool-fold'

function msg(
  overrides: Partial<NativeChatMessage> & Pick<NativeChatMessage, 'id'>
): NativeChatMessage {
  return {
    role: 'assistant',
    blocks: [],
    timestamp: 0,
    source: 'transcript',
    ...overrides
  }
}

describe('foldToolMessages', () => {
  it('merges a tool-only message into the preceding assistant turn', () => {
    const folded = foldToolMessages([
      msg({ id: 'a', role: 'assistant', blocks: [{ type: 'text', text: 'running it' }] }),
      msg({ id: 't', role: 'tool', blocks: [{ type: 'tool-result', output: 'done' }] })
    ])
    expect(folded).toHaveLength(1)
    expect(folded[0]?.id).toBe('a')
    expect(folded[0]?.blocks).toEqual([
      { type: 'text', text: 'running it' },
      { type: 'tool-result', output: 'done' }
    ])
  })

  it('merges a chain of tool-only assistant + tool messages into one turn', () => {
    const folded = foldToolMessages([
      msg({ id: 'a', role: 'assistant', blocks: [{ type: 'text', text: 'go' }] }),
      msg({ id: 'c', role: 'assistant', blocks: [{ type: 'tool-call', name: 'Bash', input: {} }] }),
      msg({ id: 'r', role: 'tool', blocks: [{ type: 'tool-result', output: 'ok' }] })
    ])
    expect(folded).toHaveLength(1)
    expect(folded[0]?.blocks).toHaveLength(3)
  })

  it('merges consecutive reasoning/tool activity into one assistant run', () => {
    const folded = foldToolMessages([
      msg({
        id: 'a1',
        role: 'assistant',
        blocks: [
          { type: 'text', text: 'thinking', isReasoning: true },
          { type: 'tool-call', name: 'Read', input: {} }
        ]
      }),
      msg({ id: 'r1', role: 'tool', blocks: [{ type: 'tool-result', output: 'one' }] }),
      msg({
        id: 'a2',
        role: 'assistant',
        blocks: [
          { type: 'text', text: 'more thinking', isReasoning: true },
          { type: 'tool-call', name: 'Edit', input: {} }
        ]
      }),
      msg({ id: 'r2', role: 'tool', blocks: [{ type: 'tool-result', output: 'two' }] }),
      msg({ id: 'a3', role: 'assistant', blocks: [{ type: 'text', text: 'final answer' }] })
    ])
    expect(folded.map((message) => message.id)).toEqual(['a1', 'a3'])
    expect(folded[0]?.blocks).toHaveLength(6)
    expect(folded[1]?.blocks).toEqual([{ type: 'text', text: 'final answer' }])
  })

  it('leaves an orphan tool message standalone when no assistant precedes it', () => {
    const folded = foldToolMessages([
      msg({ id: 'u', role: 'user', blocks: [{ type: 'text', text: 'hi' }] }),
      msg({ id: 't', role: 'tool', blocks: [{ type: 'tool-result', output: 'x' }] })
    ])
    expect(folded.map((m) => m.id)).toEqual(['u', 't'])
  })

  it('does not fold a message carrying prose alongside a tool block', () => {
    const folded = foldToolMessages([
      msg({ id: 'a', role: 'assistant', blocks: [{ type: 'text', text: 'first' }] }),
      msg({
        id: 'b',
        role: 'assistant',
        blocks: [
          { type: 'text', text: 'more' },
          { type: 'tool-call', name: 'Read', input: {} }
        ]
      })
    ])
    expect(folded.map((m) => m.id)).toEqual(['a', 'b'])
  })
})

describe('splitNativeChatBlocks', () => {
  it('separates prose from tool blocks', () => {
    const { prose, tools } = splitNativeChatBlocks([
      { type: 'text', text: 'thinking', isReasoning: true },
      { type: 'text', text: 'answer' },
      { type: 'tool-call', name: 'Bash', input: {} },
      { type: 'tool-result', output: 'ok' },
      { type: 'image-ref', path: '/x.png' }
    ])
    expect(prose.map((b) => b.type)).toEqual(['text', 'image-ref'])
    expect(tools.map((b) => b.type)).toEqual(['text', 'tool-call', 'tool-result'])
    expect(tools[0]).toMatchObject({ type: 'text', isReasoning: true })
  })
})
