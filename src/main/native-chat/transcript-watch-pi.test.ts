import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../shared/native-chat-types'
import { decodePiTranscriptLine } from './transcript-line-decoders-pi'
import { readPiTranscriptSnapshot } from './transcript-pi-tree'
import { readTranscriptWatchAppends } from './transcript-watch-pi'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })))
  roots.length = 0
})

function lines(records: unknown[]): string {
  return `${records.map((record) => JSON.stringify(record)).join('\n')}\n`
}

describe('readTranscriptWatchAppends (Pi tree)', () => {
  it('replaces the active snapshot when an append starts a new branch', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-native-chat-pi-watch-'))
    roots.push(root)
    const filePath = join(root, 'session.jsonl')
    await writeFile(
      filePath,
      lines([
        { type: 'session', id: 'header', version: 3 },
        { type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: 'start' } },
        {
          type: 'message',
          id: 'a1',
          parentId: 'u1',
          message: { role: 'assistant', content: [{ type: 'text', text: 'old' }] }
        }
      ])
    )
    const initial = await readPiTranscriptSnapshot(filePath, 100)
    const state = {
      offset: initial.consumedTo,
      pendingChunks: [],
      pendingStart: initial.consumedTo,
      pendingBytes: 0,
      droppingOversizedRecord: false
    }
    await appendFile(
      filePath,
      lines([
        {
          type: 'message',
          id: 'a2',
          parentId: 'u1',
          message: { role: 'assistant', content: [{ type: 'text', text: 'new' }] }
        }
      ])
    )

    const onReplace = vi.fn()
    const onAppend = vi.fn<(messages: NativeChatMessage[]) => void>()
    const result = await readTranscriptWatchAppends({
      filePath,
      state,
      decode: decodePiTranscriptLine,
      decodeLifecycle: null,
      piTreeAgent: true,
      piLeafId: initial.leafId,
      initialLimit: 100,
      onAppend,
      onReplace,
      isClosed: () => false
    })

    expect(onAppend).not.toHaveBeenCalled()
    expect(onReplace).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ id: 'u1' }),
        expect.objectContaining({ id: 'a2' })
      ]),
      false,
      expect.any(Number)
    )
    expect(result.leafId).toBe('a2')
    expect(state.offset).toBeGreaterThan(initial.consumedTo)
  })
})
