import { useLayoutEffect, useRef } from "react"

function isHidden(element: Element) {
  const value = element.getAttribute("aria-hidden")
  return value !== null && value !== "false"
}

export function backgroundOf(content: Element): Element[] {
  const keep = [content, ...document.querySelectorAll("[aria-live]")]
  const background: Element[] = []
  const visit = (parent: Element) => {
    for (const child of parent.children) {
      if (keep.includes(child)) continue
      if (keep.some((element) => child.contains(element))) visit(child)
      else background.push(child)
    }
  }
  visit(document.body)
  return background
}

export function ModalShield({ active }: { active: boolean }) {
  const markerRef = useRef<HTMLSpanElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const lastFocusRef = useRef<HTMLElement | null>(null)

  useLayoutEffect(() => {
    const content = markerRef.current?.parentElement
    if (!content) return
    const current = document.activeElement
    const focused = current instanceof HTMLElement && current !== document.body ? current : null
    const inside = content.contains(focused)
    if (!active) {
      if (!focused || inside) returnFocusRef.current?.focus({ preventScroll: true })
      returnFocusRef.current = null
      return
    }

    if (!inside) returnFocusRef.current = focused
    let background: Element[] = []
    let hidden: Element[] = []

    const shield = () => {
      background = backgroundOf(content)
      hidden = background.filter((element) => !isHidden(element))
      for (const element of hidden) element.setAttribute("aria-hidden", "true")
    }
    const onFocusIn = ({ target }: FocusEvent) => {
      if (!(target instanceof HTMLElement)) return
      if (content.contains(target)) {
        lastFocusRef.current = target
        if (!background.length) shield()
      } else if (background.some((element) => element.contains(target))) {
        const last = lastFocusRef.current
        const back = last?.isConnected ? last : content
        back.focus({ preventScroll: true })
      }
    }

    document.addEventListener("focusin", onFocusIn)
    if (inside) {
      lastFocusRef.current = focused
      shield()
    } else lastFocusRef.current?.focus({ preventScroll: true })
    return () => {
      document.removeEventListener("focusin", onFocusIn)
      for (const element of hidden) element.removeAttribute("aria-hidden")
    }
  }, [active])

  return <span ref={markerRef} hidden />
}
