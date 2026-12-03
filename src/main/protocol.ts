import { protocol } from 'electron'
import { createReadStream, promises as fs } from 'node:fs'
import { Readable } from 'node:stream'
import path from 'node:path'

export const MEDIA_SCHEME = 'vidclip'

const allowedPaths = new Set<string>()

function normalizeKey(filePath: string): string {
  return path.resolve(filePath).toLowerCase()
}

export function registerMediaPaths(paths: string[]): void {
  for (const p of paths) {
    if (typeof p === 'string' && p.trim()) allowedPaths.add(normalizeKey(p))
  }
}

export function isMediaPathAllowed(filePath: string): boolean {
  return allowedPaths.has(normalizeKey(filePath))
}

/** 必须在 app ready 之前调用。 */
export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: MEDIA_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        bypassCSP: true
      }
    }
  ])
}

const MIME_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo',
  '.wmv': 'video/x-ms-wmv',
  '.mpg': 'video/mpeg',
  '.mpeg': 'video/mpeg',
  '.ts': 'video/mp2t',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif'
}

function mimeFor(filePath: string): string {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
}

function parseRange(
  header: string,
  size: number
): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match) return null
  const [, startRaw, endRaw] = match
  let start: number
  let end: number
  if (!startRaw && endRaw) {
    const suffixLength = parseInt(endRaw, 10)
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return null
    start = Math.max(0, size - suffixLength)
    end = size - 1
  } else {
    start = startRaw ? parseInt(startRaw, 10) : 0
    end = endRaw ? parseInt(endRaw, 10) : size - 1
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  end = Math.min(end, size - 1)
  if (start > end || start >= size) return null
  return { start, end }
}

async function serveMedia(request: Request): Promise<Response> {
  let url: URL
  try {
    url = new URL(request.url)
  } catch {
    return new Response('Bad request', { status: 400 })
  }
  if (url.hostname !== 'media') return new Response('Not found', { status: 404 })

  let filePath: string
  try {
    filePath = Buffer.from(url.pathname.replace(/^\//, ''), 'base64url').toString('utf8')
  } catch {
    return new Response('Bad request', { status: 400 })
  }
  if (!filePath || !isMediaPathAllowed(filePath)) {
    return new Response('Forbidden', { status: 403 })
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405 })
  }

  let size: number
  try {
    const stat = await fs.stat(filePath)
    if (!stat.isFile()) return new Response('Not found', { status: 404 })
    size = stat.size
  } catch {
    return new Response('Not found', { status: 404 })
  }

  const mime = mimeFor(filePath)
  const baseHeaders: Record<string, string> = {
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache'
  }

  const rangeHeader = request.headers.get('range')
  if (rangeHeader) {
    const range = parseRange(rangeHeader, size)
    if (!range) {
      return new Response(null, {
        status: 416,
        headers: { ...baseHeaders, 'Content-Range': `bytes */${size}` }
      })
    }
    const length = range.end - range.start + 1
    const headers = {
      ...baseHeaders,
      'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
      'Content-Length': String(length)
    }
    if (request.method === 'HEAD') return new Response(null, { status: 206, headers })
    const stream = createReadStream(filePath, { start: range.start, end: range.end })
    return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
      status: 206,
      headers
    })
  }

  const headers = { ...baseHeaders, 'Content-Length': String(size) }
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers })
  const stream = createReadStream(filePath)
  return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
    status: 200,
    headers
  })
}

export function handleMediaProtocol(): void {
  protocol.handle(MEDIA_SCHEME, (request) => serveMedia(request))
}
