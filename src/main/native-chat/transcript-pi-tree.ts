import { createReadStream } from 'node:fs'
import type { NativeChatMessage } from '../../shared/native-chat-types'
import { extractString, parseJsonObject } from '../ai-vault/session-scanner-values'
import { decodePiTranscriptLine } from './transcript-line-decoders-pi'
import { decodeTranscriptStream } from './transcript-stream-lines'

type PiTranscriptNode = {
  id: string
  parentId: string | null
  offset: number
  message: NativeChatMessage | null
}

export type PiTranscriptSnapshot = {
  messages: NativeChatMessage[]
  hasMore: boolean
  beforeOffset: number
  consumedTo: number
  leafId: string | null
}

/** Read the active Pi/OMP branch and return a bounded chronological window. */
export async function readPiTranscriptSnapshot(
  filePath: string,
  limit: number,
  beforeOffset?: number
): Promise<PiTranscriptSnapshot> {
  const nodes: PiTranscriptNode[] = []
  const byId = new Map<string, PiTranscriptNode>()
  let nextOffset = 0

  const stream = createReadStream(filePath, { encoding: 'utf-8' })
  const { consumedBytes } = await decodeTranscriptStream(
    stream,
    filePath,
    0,
    (line, fallbackId) => {
      const entry = parseJsonObject(line)
      const id = extractString(entry?.id)
      if (!entry || !id || entry.type === 'session') {
        nextOffset += Buffer.byteLength(line, 'utf8') + 1
        return null
      }

      const previous = nodes.at(-1)
      const parentId =
        typeof entry.parentId === 'string'
          ? entry.parentId
          : entry.parentId === null
            ? null
            : (previous?.id ?? null)
      const node: PiTranscriptNode = {
        id,
        parentId,
        offset: nextOffset,
        message: decodePiTranscriptLine(line, fallbackId)
      }
      nodes.push(node)
      byId.set(id, node)
      nextOffset += Buffer.byteLength(line, 'utf8') + 1
      return null
    },
    true
  )

  const leaf = nodes.at(-1)
  const activeNodes: PiTranscriptNode[] = []
  const visited = new Set<string>()
  let current = leaf
  while (current && !visited.has(current.id)) {
    visited.add(current.id)
    activeNodes.push(current)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  activeNodes.reverse()

  const activeMessages = activeNodes.flatMap((node) =>
    node.message && (beforeOffset === undefined || node.offset < beforeOffset)
      ? [{ message: node.message, offset: node.offset }]
      : []
  )
  const selected = limit > 0 ? activeMessages.slice(Math.max(0, activeMessages.length - limit)) : []

  return {
    messages: selected.map((entry) => entry.message),
    hasMore: limit > 0 && activeMessages.length > limit,
    beforeOffset: selected[0]?.offset ?? beforeOffset ?? consumedBytes,
    consumedTo: consumedBytes,
    leafId: leaf?.id ?? null
  }
}

export async function readPiTranscript(filePath: string): Promise<NativeChatMessage[]> {
  const snapshot = await readPiTranscriptSnapshot(filePath, Number.MAX_SAFE_INTEGER)
  return snapshot.messages
}
