// Pi JSONL session line → NativeChatMessage decoder.
//
// Pi sessions are stored as JSONL under ~/.pi/agent/sessions/<project>/<ts>_<id>.jsonl.
// Each line is a typed session entry; `message` entries carry an AgentMessage whose
// content is an array of pi-ai content blocks (text, thinking, toolCall, image).
// This decoder maps them to Orca's NativeChatMessage model.
//
// Reference: pi session format verified against num-scope/pix
// packages/agent-runtime/src/{index,session-parity}.ts (projectSessionHistory,
// roleKindFromEntry) — the actual pi JSONL → history projection Pix itself uses.

import {
  NATIVE_CHAT_INTERRUPTED_STATUS_TEXT,
  type NativeChatBlock,
  type NativeChatMessage
} from '../../shared/native-chat-types'
import {
  parseJsonObject,
  extractString,
  timestampMs,
  asRecord
} from '../ai-vault/session-scanner-values'

// ─── Public entry point ────────────────────────────────────────────────────

export function decodePiTranscriptLine(line: string, fallbackId: string): NativeChatMessage | null {
  const entry = parseJsonObject(line)
  if (!entry) {
    return null
  }

  if (entry.type === 'message') {
    return decodePiMessageEntry(entry, fallbackId)
  }
  if (entry.type === 'compaction') {
    return decodePiCompactionEntry(entry, fallbackId)
  }
  if (entry.type === 'branch_summary') {
    return decodePiBranchSummaryEntry(entry, fallbackId)
  }
  if (entry.type === 'model_change') {
    return decodePiModelChangeEntry(entry, fallbackId)
  }
  if (entry.type === 'custom_message') {
    return entry.display === true ? decodePiCustomMessageEntry(entry, fallbackId) : null
  }
  return null
}

// ─── Timestamp resolution ──────────────────────────────────────────────────

/** Prefer the message's own recorded time, then the entry's — never invent
 *  one. `timestampMs` returns NaN (not undefined) on missing/invalid input,
 *  so a plain `?? ` chain would never fall through; normalize to null first. */
function parseTimestamp(entryTimestamp: unknown, messageTimestamp?: unknown): number | null {
  if (messageTimestamp !== undefined) {
    const fromMessage = timestampMs(messageTimestamp)
    if (Number.isFinite(fromMessage)) {
      return fromMessage
    }
  }
  const fromEntry = timestampMs(entryTimestamp)
  return Number.isFinite(fromEntry) ? fromEntry : null
}

// ─── Entry-type decoders ───────────────────────────────────────────────────

function decodePiMessageEntry(
  entry: Record<string, unknown>,
  fallbackId: string
): NativeChatMessage | null {
  const msg = asRecord(entry.message)
  if (!msg) {
    return null
  }

  const role = extractString(msg.role)
  const content = msg.content
  const id = extractString(entry.id) ?? fallbackId
  const ts = parseTimestamp(entry.timestamp, msg.timestamp)

  if (role === 'user') {
    return decodeUserMessage(id, content, ts)
  }
  if (role === 'assistant') {
    return decodeAssistantMessage(id, msg, content, ts)
  }
  if (role === 'toolResult') {
    return decodeToolResult(id, msg, ts)
  }
  if (role === 'bashExecution') {
    return decodeBashExecution(id, msg, ts)
  }
  if (role === 'custom') {
    return decodeCustomMessage(id, msg, ts)
  }
  return null
}

function decodePiCompactionEntry(
  entry: Record<string, unknown>,
  fallbackId: string
): NativeChatMessage | null {
  const summary = extractString(entry.summary)
  if (!summary) {
    return null
  }
  const id = extractString(entry.id) ?? fallbackId
  const ts = parseTimestamp(entry.timestamp)
  return {
    id,
    role: 'system',
    blocks: [{ type: 'text', text: `📦 Compaction: ${summary}` }],
    timestamp: ts,
    source: 'transcript'
  }
}

function decodePiBranchSummaryEntry(
  entry: Record<string, unknown>,
  fallbackId: string
): NativeChatMessage | null {
  const summary = extractString(entry.summary)
  const id = extractString(entry.id) ?? fallbackId
  const ts = parseTimestamp(entry.timestamp)
  return {
    id,
    role: 'system',
    blocks: [{ type: 'text', text: summary ? `🌿 Branch: ${summary}` : '🌿 Branch point' }],
    timestamp: ts,
    source: 'transcript'
  }
}

function decodePiModelChangeEntry(
  entry: Record<string, unknown>,
  fallbackId: string
): NativeChatMessage | null {
  const provider = extractString(entry.provider) ?? ''
  const modelId = extractString(entry.modelId) ?? extractString(entry.model) ?? ''
  const id = extractString(entry.id) ?? fallbackId
  const ts = parseTimestamp(entry.timestamp)
  return {
    id,
    role: 'system',
    blocks: [{ type: 'text', text: `🔄 Model: ${provider}/${modelId}` }],
    timestamp: ts,
    source: 'transcript'
  }
}

function decodePiCustomMessageEntry(
  entry: Record<string, unknown>,
  fallbackId: string
): NativeChatMessage | null {
  const customType = extractString(entry.customType) ?? 'custom'
  const blocks = piContentToBlocks(entry.content)
  if (blocks.length === 0) {
    return {
      id: extractString(entry.id) ?? fallbackId,
      role: 'system',
      blocks: [{ type: 'text', text: `[${customType}]` }],
      timestamp: parseTimestamp(entry.timestamp),
      source: 'transcript'
    }
  }
  return {
    id: extractString(entry.id) ?? fallbackId,
    role: 'system',
    blocks: [{ type: 'text', text: `[${customType}]` }, ...blocks],
    timestamp: parseTimestamp(entry.timestamp),
    source: 'transcript'
  }
}

// ─── Message content decoders ──────────────────────────────────────────────

function decodeUserMessage(
  id: string,
  content: unknown,
  ts: number | null
): NativeChatMessage | null {
  const blocks = piContentToBlocks(content)
  if (blocks.length === 0) {
    return null
  }
  return { id, role: 'user', blocks, timestamp: ts, source: 'transcript' }
}

/**
 * Assistant content is an array of blocks: text, thinking, toolCall, image.
 * Thinking blocks fold into a plain text block within the same assistant
 * message (matching how Orca's Claude decoder handles inline `thinking`
 * content — Orca has no reasoning-role split for interleaved content, only
 * for providers like Codex that log reasoning as its own standalone record).
 */
function decodeAssistantMessage(
  id: string,
  msg: Record<string, unknown>,
  content: unknown,
  ts: number | null
): NativeChatMessage | null {
  const blocks = piContentToBlocks(content)
  if (blocks.length === 0) {
    return decodeAssistantOutcome(id, msg, ts)
  }
  return { id, role: 'assistant', blocks, timestamp: ts, source: 'transcript' }
}

/**
 * A turn can close with empty content when the user interrupted it or the
 * provider failed; pi records the reason (and an `errorMessage`) on the
 * message. Surfacing it keeps the turn from disappearing entirely — pi's own
 * tree view likewise keeps error/aborted rows that have no text.
 */
function decodeAssistantOutcome(
  id: string,
  msg: Record<string, unknown>,
  ts: number | null
): NativeChatMessage | null {
  const stopReason = extractString(msg.stopReason)
  if (stopReason !== 'aborted' && stopReason !== 'error') {
    return null
  }
  const errorMessage = extractString(msg.errorMessage)
  const text =
    stopReason === 'aborted'
      ? NATIVE_CHAT_INTERRUPTED_STATUS_TEXT
      : `⚠️ ${errorMessage ?? 'Request failed'}`
  return {
    id,
    role: 'system',
    blocks: [{ type: 'text', text }],
    timestamp: ts,
    source: 'transcript'
  }
}

function decodeToolResult(
  id: string,
  msg: Record<string, unknown>,
  ts: number | null
): NativeChatMessage | null {
  // Pi records `toolName` here too, but Orca's tool-result block carries no
  // name field — the name is taken from the paired toolCall on the preceding
  // assistant message. Orca pairs call↔result by FIFO ordinal (see
  // shared/native-chat-tool-fold.ts); verified against real pi sessions, whose
  // toolResult order always matches the emitting toolCall order.
  const isError = msg.isError === true
  const output = piResultOutput(msg.content)

  return {
    id,
    role: 'tool',
    blocks: [{ type: 'tool-result', output, ...(isError ? { isError: true } : {}) }],
    timestamp: ts,
    source: 'transcript'
  }
}

function decodeBashExecution(
  id: string,
  msg: Record<string, unknown>,
  ts: number | null
): NativeChatMessage | null {
  const command = extractString(msg.command) ?? 'shell'
  const output = extractString(msg.output) ?? ''
  const exitCode = typeof msg.exitCode === 'number' ? msg.exitCode : undefined
  const isError = exitCode !== undefined && exitCode !== 0

  const text = [
    `${isError ? '⚠️ ' : ''}$ ${command}`,
    output ? `\`\`\`\n${output.trimEnd()}\n\`\`\`` : `(exit ${exitCode ?? '?'})`
  ].join('\n')

  return {
    id,
    role: 'system',
    blocks: [{ type: 'text', text }],
    timestamp: ts,
    source: 'transcript'
  }
}

function decodeCustomMessage(
  id: string,
  msg: Record<string, unknown>,
  ts: number | null
): NativeChatMessage | null {
  const customType = extractString(msg.customType) ?? 'custom'
  const text = extractString(msg.content)
  return {
    id,
    role: 'system',
    blocks: [{ type: 'text', text: text ? `[${customType}] ${text}` : `[${customType}]` }],
    timestamp: ts,
    source: 'transcript'
  }
}

// ─── Content block helpers ─────────────────────────────────────────────────

type PiContentBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string }
  | { type: 'toolCall'; id: string; name: string; arguments: Record<string, unknown> }
  | { type: 'image'; data: string; mimeType: string }

function piContentToBlocks(content: unknown): NativeChatBlock[] {
  // Simple string content (legacy or compacted).
  if (typeof content === 'string') {
    const trimmed = content.trim()
    return trimmed ? [{ type: 'text', text: trimmed }] : []
  }
  // Array of content blocks.
  if (!Array.isArray(content)) {
    return []
  }

  const blocks: NativeChatBlock[] = []
  for (const item of content) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const block = item as PiContentBlock

    if (block.type === 'text' && typeof block.text === 'string') {
      blocks.push({ type: 'text', text: block.text })
    } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
      blocks.push({ type: 'text', text: block.thinking, isReasoning: true })
    } else if (block.type === 'toolCall' && typeof block.name === 'string') {
      blocks.push({
        type: 'tool-call',
        name: block.name,
        input: block.arguments ?? {}
      })
    } else if (block.type === 'image') {
      // Pi inlines images as base64 with no path/url. Emit an alt-only ref so
      // the attachment chip still appears instead of the image vanishing; the
      // renderer labels from `alt` when path and url are absent.
      blocks.push({ type: 'image-ref', alt: imageAltLabel(block.mimeType) })
    }
  }
  return blocks
}

function imageAltLabel(mimeType: unknown): string {
  return typeof mimeType === 'string' && mimeType ? `Image (${mimeType})` : 'Image'
}

function piResultOutput(content: unknown): string {
  if (typeof content === 'string') {
    return content
  }
  if (Array.isArray(content)) {
    const parts: string[] = []
    for (const item of content) {
      if (!item || typeof item !== 'object') {
        continue
      }
      const block = item as PiContentBlock
      if (block.type === 'text' && typeof block.text === 'string' && block.text) {
        parts.push(block.text)
      } else if (block.type === 'image') {
        // Tool results (e.g. screenshot tools) can return an inline image.
        // A tool-result block is plain text, so mark it rather than drop it.
        parts.push('[image]')
      }
    }
    return parts.join('') || '(empty output)'
  }
  return '(no output)'
}
