import { useEffect, useState } from 'react'

const cache = new Map<string, string | null>()
const inflight = new Map<string, Promise<string | null>>()

/** 带内存缓存的缩略图加载 hook。time 会按 0.1s 对齐以复用缓存。 */
export function useThumbnail(filePath: string | null, time = 0.5): string | null {
  const bucket = Math.round(time * 10) / 10
  const key = filePath ? `${filePath}|${bucket}` : ''
  const [url, setUrl] = useState<string | null>(() => (key ? cache.get(key) ?? null : null))

  useEffect(() => {
    if (!filePath) {
      setUrl(null)
      return
    }
    const cached = cache.get(key)
    if (cached !== undefined) {
      setUrl(cached)
      return
    }
    let alive = true
    let promise = inflight.get(key)
    if (!promise) {
      promise = window.api.media
        .thumbnail(filePath, bucket)
        .catch(() => null)
        .finally(() => {
          inflight.delete(key)
        })
      inflight.set(key, promise)
    }
    void promise.then((result) => {
      cache.set(key, result)
      if (alive) setUrl(result)
    })
    return () => {
      alive = false
    }
  }, [key, filePath, bucket])

  return url
}
