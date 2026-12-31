import { useEffect, useLayoutEffect, useRef, useState } from "react"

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

type AutoFocusProps = {
  onOpenAutoFocus?: (event: Event) => void
  onCloseAutoFocus?: (event: Event) => void
}

export function useReturnFocus({ onOpenAutoFocus, onCloseAutoFocus }: AutoFocusProps): AutoFocusProps {
  const openerRef = useRef<Element | null>(null)
  return {
    onOpenAutoFocus: (event) => {
      openerRef.current = document.activeElement
      onOpenAutoFocus?.(event)
    },
    onCloseAutoFocus: (event) => {
      onCloseAutoFocus?.(event)
      const opener = openerRef.current
      if (event.defaultPrevented || !(opener instanceof HTMLElement) || opener === document.body || !opener.isConnected) return
      event.preventDefault()
      const now = document.activeElement
      if (!now || now === document.body || (event.currentTarget as Element).contains(now)) opener.focus({ preventScroll: true })
    },
  }
}

export function useCloseTooltips(open: boolean | undefined) {
  useEffect(() => {
    if (open) document.dispatchEvent(new CustomEvent("tooltip.open"))
  }, [open])
}

export function ModalShield({ active }: { active: boolean }) {
  const markerRef = useRef<HTMLSpanElement>(null)
  const [opener] = useState(() => document.activeElement)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const lastFocusRef = useRef<HTMLElement | null>(null)
  const returnRef = useRef(() => {})

  useLayoutEffect(() => {
    const content = markerRef.current?.parentElement
    if (!content) return
    const returnFocus = () => {
      const now = document.activeElement
      if (!now || now === document.body || content.contains(now)) {
        returnFocusRef.current?.focus({ preventScroll: true })
      }
      returnFocusRef.current = null
    }
    returnRef.current = returnFocus
    if (!active) {
      returnFocus()
      return
    }

    const current = document.activeElement
    const inside = content.contains(current)
    const from = inside ? opener : current
    returnFocusRef.current = from instanceof HTMLElement && from !== document.body ? from : null
    let background: Element[] = []
    let hidden: Element[] = []

    const shield = () => {
      background = backgroundOf(content)
      hidden = background.filter((element) => !isHidden(element))
      for (const element of hidden) element.setAttribute("aria-hidden", "true")
    }
    const onFocusIn = (event: FocusEvent) => {
      const { target } = event
      if (!(target instanceof HTMLElement)) return
      if (content.contains(target)) {
        lastFocusRef.current = target
        if (!background.length) shield()
      } else if (background.some((element) => element.contains(target))) {
        event.stopPropagation()
        if (!returnFocusRef.current?.isConnected) returnFocusRef.current = target
        const last = lastFocusRef.current
        const back = last?.isConnected ? last : content
        back.focus({ preventScroll: true })
      }
    }

    document.addEventListener("focusin", onFocusIn, true)
    if (inside) {
      lastFocusRef.current = current as HTMLElement
      shield()
    } else lastFocusRef.current?.focus({ preventScroll: true })
    return () => {
      document.removeEventListener("focusin", onFocusIn, true)
      for (const element of hidden) element.removeAttribute("aria-hidden")
    }
  }, [active, opener])

  useLayoutEffect(() => () => returnRef.current(), [])

  return <span ref={markerRef} hidden />
}
