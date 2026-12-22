import * as React from "react"
import { Accordion as AccordionPrimitive } from "radix-ui"
import { AnimatePresence, m } from "motion/react"
import { ChevronDown } from "lucide-react"

import { cn } from "@/lib/utils"
import { Rotate, easeOutSoft } from "@/components/motion/kit"

type AccordionProps = React.ComponentProps<typeof AccordionPrimitive.Root>

const AccordionOpenSetContext = React.createContext<ReadonlySet<string> | null>(null)
const AccordionItemOpenContext = React.createContext(false)
const EMPTY_OPEN_SET: ReadonlySet<string> = new Set()

function toOpenSet(value: string | string[] | undefined): ReadonlySet<string> {
  if (Array.isArray(value)) return value.length > 0 ? new Set(value) : EMPTY_OPEN_SET
  return value ? new Set([value]) : EMPTY_OPEN_SET
}

function Accordion({
  className,
  ...props
}: AccordionProps) {
  const isControlled = props.value !== undefined
  const [uncontrolledValue, setUncontrolledValue] = React.useState<string | string[] | undefined>(
    () => props.defaultValue,
  )
  const currentValue = isControlled ? props.value : uncontrolledValue
  const openKey = Array.isArray(currentValue) ? currentValue.join("\0") : (currentValue ?? "")
  const openSet = React.useMemo(
    () => toOpenSet(currentValue),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- openKey captures value equality across inline arrays
    [openKey],
  )
  const onValueChange = props.onValueChange as ((value: string | string[]) => void) | undefined

  const handleValueChange = React.useCallback(
    (next: string | string[]) => {
      if (!isControlled) setUncontrolledValue(next)
      onValueChange?.(next)
    },
    [isControlled, onValueChange],
  )

  return (
    <AccordionOpenSetContext.Provider value={openSet}>
      <AccordionPrimitive.Root
        data-slot="accordion"
        className={cn("w-full", className)}
        {...props}
        onValueChange={handleValueChange as never}
      />
    </AccordionOpenSetContext.Provider>
  )
}

function AccordionItem({
  className,
  ...props
}: React.ComponentProps<typeof AccordionPrimitive.Item>) {
  const openSet = React.useContext(AccordionOpenSetContext)
  const open = openSet ? openSet.has(props.value) : false
  return (
    <AccordionItemOpenContext.Provider value={open}>
      <AccordionPrimitive.Item
        data-slot="accordion-item"
        className={cn(className)}
        {...props}
      />
    </AccordionItemOpenContext.Provider>
  )
}

function AccordionTrigger({
  className,
  children,
  ...props
}: React.ComponentProps<typeof AccordionPrimitive.Trigger>) {
  const open = React.useContext(AccordionItemOpenContext)
  return (
    <AccordionPrimitive.Header className="flex w-full min-w-0">
      <AccordionPrimitive.Trigger
        data-slot="accordion-trigger"
        className={cn(
          "group flex min-h-0 min-w-0 flex-1 items-center justify-between gap-3 rounded-md py-3 pr-1 text-left text-sm font-medium outline-none hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50",
          className
        )}
        {...props}
      >
        {children}
        <Rotate open={open} className="pointer-events-none shrink-0">
          <ChevronDown className="size-4 text-muted-foreground" />
        </Rotate>
      </AccordionPrimitive.Trigger>
    </AccordionPrimitive.Header>
  )
}

function AccordionContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof AccordionPrimitive.Content>) {
  const open = React.useContext(AccordionItemOpenContext)
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <AccordionPrimitive.Content
          key="accordion-content"
          data-slot="accordion-content"
          forceMount
          asChild
          {...props}
        >
          <m.div
            className={cn("text-sm", className)}
            style={{ overflow: "hidden" }}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={easeOutSoft}
          >
            <div className="pt-0 pb-4">{children}</div>
          </m.div>
        </AccordionPrimitive.Content>
      ) : null}
    </AnimatePresence>
  )
}

export { Accordion, AccordionItem, AccordionTrigger, AccordionContent }
