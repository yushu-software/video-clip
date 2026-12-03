import { useEffect, useState, type RefObject } from 'react'

export interface ElementSize {
  width: number
  height: number
}

/** 监听元素尺寸，供进度条图层按实际显示尺寸计算像素几何。 */
export function useElementSize<T extends HTMLElement>(
  ref: RefObject<T | null>,
  active = true
): ElementSize {
  const [size, setSize] = useState<ElementSize>({ width: 0, height: 0 })

  useEffect(() => {
    if (!active) return
    const element = ref.current
    if (!element) return
    const update = (width: number, height: number): void => {
      setSize((current) =>
        Math.abs(current.width - width) < 0.5 && Math.abs(current.height - height) < 0.5
          ? current
          : { width, height }
      )
    }
    update(element.clientWidth, element.clientHeight)
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect) update(rect.width, rect.height)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref, active])

  return size
}
