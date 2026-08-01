import type {
  AgentType,
  NativeChatMessage,
  NativeChatTurnLifecycle
} from '../../shared/native-chat-types'
import { resolveNativeChatTranscriptAgent } from '../../shared/native-chat-agent-support'
import { extractString, parseJsonObject } from '../ai-vault/session-scanner-values'
import {
  readIncrementalTranscriptMessages,
  type IncrementalTranscriptState
} from './transcript-incremental-reader'
import type { NativeChatLineDecoder } from './transcript-tail-reader'
import { readNativeChatTranscriptTailFile } from './transcript-tail-reader'
import { readPiTranscriptSnapshot } from './transcript-pi-tree'

export type TranscriptWatchSnapshot = {
  messages: NativeChatMessage[]
  hasMore: boolean
  beforeOffset: number
  consumedTo: number
  lifecycle?: NativeChatTurnLifecycle
  leafId?: string | null
}

export function isPiTranscriptAgent(agent: AgentType): boolean {
  const transcriptAgent = resolveNativeChatTranscriptAgent(agent)
  return transcriptAgent === 'pi' || transcriptAgent === 'omp'
}

export function readTranscriptWatchSnapshot(
  filePath: string,
  limit: number,
  decode: NativeChatLineDecoder,
  decodeLifecycle: ((line: string, fallbackId: string) => NativeChatTurnLifecycle | null) | null,
  piTreeAgent: boolean
): Promise<TranscriptWatchSnapshot> {
  if (piTreeAgent) {
    return readPiTranscriptSnapshot(filePath, limit)
  }
  return readNativeChatTranscriptTailFile(
    filePath,
    limit,
    decode,
    false,
    undefined,
    decodeLifecycle
  )
}

export async function readTranscriptWatchAppends(args: {
  filePath: string
  state: IncrementalTranscriptState
  decode: NativeChatLineDecoder
  decodeLifecycle: ((line: string, fallbackId: string) => NativeChatTurnLifecycle | null) | null
  piTreeAgent: boolean
  piLeafId: string | null
  initialLimit?: number
  onAppend: (messages: NativeChatMessage[], lifecycle?: NativeChatTurnLifecycle) => void
  onReplace?: (
    messages: NativeChatMessage[],
    hasMore: boolean,
    beforeOffset: number,
    lifecycle?: NativeChatTurnLifecycle
  ) => void
  isClosed: () => boolean
}): Promise<{ leafId: string | null }> {
  const {
    filePath,
    state,
    decode,
    decodeLifecycle,
    piTreeAgent,
    initialLimit,
    onAppend,
    onReplace,
    isClosed
  } = args
  let lifecycle: NativeChatTurnLifecycle | undefined
  let branchChanged = false
  let nextLeafId = args.piLeafId
  const remaining = await readIncrementalTranscriptMessages(
    filePath,
    state,
    decode,
    piTreeAgent ? undefined : (messages) => !isClosed() && onAppend(messages),
    decodeLifecycle ?? undefined,
    (nextLifecycle) => {
      lifecycle = nextLifecycle
    },
    piTreeAgent
      ? (line) => {
          const entry = parseJsonObject(line)
          const id = extractString(entry?.id)
          if (!entry || !id || entry.type === 'session') {
            return
          }
          const parentId =
            typeof entry.parentId === 'string'
              ? entry.parentId
              : entry.parentId === null
                ? null
                : nextLeafId
          if (nextLeafId !== null && parentId !== nextLeafId) {
            branchChanged = true
          }
          nextLeafId = id
        }
      : undefined
  )

  if (piTreeAgent && branchChanged && onReplace && initialLimit !== undefined) {
    const snapshot = await readPiTranscriptSnapshot(filePath, initialLimit)
    if (!isClosed()) {
      state.offset = snapshot.consumedTo
      state.pendingStart = state.offset
      onReplace(snapshot.messages, snapshot.hasMore, snapshot.beforeOffset)
      return { leafId: snapshot.leafId }
    }
    return { leafId: nextLeafId }
  }
  if (!isClosed() && (remaining.length > 0 || lifecycle)) {
    onAppend(remaining, lifecycle)
  }
  return { leafId: piTreeAgent ? nextLeafId : args.piLeafId }
}
