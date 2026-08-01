import {
  isReasoningTextBlock,
  isToolCallBlock,
  isToolResultBlock,
  type NativeChatBlock,
  type NativeChatMessage,
  type NativeChatToolCallBlock,
  type NativeChatToolResultBlock
} from './native-chat-types'

function isActivityBlock(block: NativeChatBlock): boolean {
  return isReasoningTextBlock(block) || isToolCallBlock(block) || isToolResultBlock(block)
}

function isActivityOnlyMessage(message: NativeChatMessage): boolean {
  return message.blocks.length > 0 && message.blocks.every(isActivityBlock)
}

function hasActivity(message: NativeChatMessage): boolean {
  return message.blocks.some(isActivityBlock)
}

function canCarryActivity(role: NativeChatMessage['role']): boolean {
  return role === 'assistant' || role === 'reasoning'
}

/** Fold consecutive reasoning/tool activity into the assistant turn that owns it. */
export function foldToolMessages(messages: readonly NativeChatMessage[]): NativeChatMessage[] {
  const output: NativeChatMessage[] = []
  let mutableAssistantIndex = -1
  for (const message of messages) {
    const previous = output.at(-1)
    const activity = message.blocks.filter(isActivityBlock)
    const prose = message.blocks.filter((block) => !isActivityBlock(block))
    const previousCanCarry = previous !== undefined && canCarryActivity(previous.role)
    const mergeActivity =
      activity.length > 0 &&
      previousCanCarry &&
      (message.role === 'tool' || isActivityOnlyMessage(message) || hasActivity(previous!))

    if (mergeActivity) {
      const index = output.length - 1
      if (mutableAssistantIndex !== index) {
        output[index] = { ...previous!, blocks: [...previous!.blocks] }
        mutableAssistantIndex = index
      }
      output[index]!.blocks.push(...activity)
      if (prose.length > 0) {
        output.push({ ...message, blocks: prose })
        mutableAssistantIndex = -1
      }
      continue
    }

    output.push(message)
    mutableAssistantIndex = -1
  }
  return output
}

export type NativeChatToolPair = {
  call?: NativeChatToolCallBlock
  result?: NativeChatToolResultBlock
}

/** Pair calls and results by FIFO ordinal because transcript blocks carry no tool ids. */
export function pairToolBlocks(
  blocks: readonly NativeChatBlock[],
  limit = Infinity
): NativeChatToolPair[] {
  const pairs: NativeChatToolPair[] = []
  const callSlots: (number | null)[] = []
  let resultOrdinal = 0
  for (const block of blocks) {
    if (block.type === 'tool-call') {
      if (pairs.length < limit) {
        callSlots.push(pairs.length)
        pairs.push({ call: block })
      } else {
        callSlots.push(null)
      }
      continue
    }
    if (block.type !== 'tool-result') {
      continue
    }
    const slot = callSlots[resultOrdinal]
    if (slot === undefined) {
      if (pairs.length < limit) {
        pairs.push({ result: block })
      }
    } else {
      resultOrdinal += 1
      if (slot !== null) {
        pairs[slot]!.result = block
      }
    }
  }
  return pairs
}

export function splitNativeChatBlocks(blocks: readonly NativeChatBlock[]): {
  prose: NativeChatBlock[]
  tools: NativeChatBlock[]
} {
  const prose: NativeChatBlock[] = []
  const tools: NativeChatBlock[] = []
  for (const block of blocks) {
    if (isReasoningTextBlock(block) || isToolCallBlock(block) || isToolResultBlock(block)) {
      tools.push(block)
    } else {
      prose.push(block)
    }
  }
  return { prose, tools }
}
