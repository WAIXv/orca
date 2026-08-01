import { open } from 'node:fs/promises'

export async function transcriptBoundaryFingerprint(
  filePath: string,
  offset: number
): Promise<string> {
  if (offset <= 0) {
    return ''
  }
  const start = Math.max(0, offset - 64)
  const handle = await open(filePath, 'r')
  try {
    const buffer = Buffer.allocUnsafe(offset - start)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
    return buffer.subarray(0, bytesRead).toString('base64')
  } finally {
    await handle.close()
  }
}
