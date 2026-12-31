"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { Dialog as DialogPrimitive } from "radix-ui"
import { AnimatePresence, m } from "motion/react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { XIcon } from "lucide-react"
import { ModalShield, useCloseTooltips, useReturnFocus } from "@/components/ui/modal-shield"
import {
  createOpenContext,
  overlayTransition,
  overlayVariants,
  popVariants,
  springFast,
  useControllableOpen,
} from "@/components/motion/kit"

const [DialogOpenProvider, useDialogOpen] = createOpenContext("Dialog")
const ShieldedContext = React.createContext(false)

type ContentProps = React.ComponentProps<typeof DialogPrimitive.Content>

const SHIELDED_CONTENT: ContentProps = {
  "aria-modal": true,
  onFocusOutside: (event) => event.preventDefault(),
  onPointerDownOutside: (event) => {
    const { button, ctrlKey } = event.detail.originalEvent
    const onToast = event.target instanceof Element && event.target.closest("[data-sonner-toaster]")
    if (onToast || button === 2 || (button === 0 && ctrlKey)) event.preventDefault()
  },
}

function useShielded(requested: boolean, open: boolean) {
  const [session, setSession] = React.useState({ open: false, shielded: requested })
  if (session.open === open) return session.shielded
  const coversModal = open && document.body.style.pointerEvents === "none"
  const shielded = open ? requested && !coversModal : session.shielded
  setSession({ open, shielded })
  return shielded
}

function Dialog({
  open,
  defaultOpen,
  onOpenChange,
  shielded: requested = false,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root> & { shielded?: boolean }) {
  const [value, change] = useControllableOpen({ open, defaultOpen, onOpenChange })
  const shielded = useShielded(requested, value)
  return (
    <DialogOpenProvider value={value}>
      <ShieldedContext.Provider value={shielded}>
        <DialogPrimitive.Root
          data-slot="dialog"
          open={value}
          onOpenChange={change}
          modal={!shielded}
          {...props}
        />
      </ShieldedContext.Provider>
    </DialogOpenProvider>
  )
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  instant = false,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay> & { instant?: boolean }) {
  const shielded = React.useContext(ShieldedContext)
  const overlay = (
    <m.div
      data-slot="dialog-overlay"
      className={cn("pointer-events-auto fixed inset-0 isolate z-50", className)}
      variants={overlayVariants}
      initial={instant ? false : "hidden"}
      animate="visible"
      exit="hidden"
      transition={overlayTransition}
      onMouseDown={shielded ? (event) => event.preventDefault() : undefined}
    />
  )
  if (shielded) return overlay
  return (
    <DialogPrimitive.Overlay forceMount asChild {...props}>
      {overlay}
    </DialogPrimitive.Overlay>
  )
}

function DialogShield() {
  return <ModalShield active={useDialogOpen() ?? false} />
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  overlayClassName = "bg-black/40 supports-backdrop-filter:backdrop-blur-sm dark:bg-black/60",
  instant = false,
  ...props
}: ContentProps & {
  showCloseButton?: boolean
  overlayClassName?: string
  instant?: boolean
}) {
  const open = useDialogOpen()
  const shielded = React.useContext(ShieldedContext)
  const returnFocus = useReturnFocus(props)
  useCloseTooltips(open)
  const { t } = useTranslation()
  return (
    <AnimatePresence>
      {open ? (
        <DialogPortal key="dialog-portal" forceMount>
          <DialogOverlay className={overlayClassName} instant={instant} />
          <DialogPrimitive.Content
            data-slot="dialog-content"
            forceMount
            asChild
            {...(shielded ? SHIELDED_CONTENT : { onPointerDownOutside: SHIELDED_CONTENT.onPointerDownOutside })}
            {...props}
            {...(shielded ? undefined : returnFocus)}
          >
            <m.div
              className={cn(
                "fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] gap-4 rounded-xl border border-border/60 bg-popover p-4 text-sm text-popover-foreground shadow-2xl outline-none sm:max-w-sm",
                className
              )}
              style={instant ? undefined : { x: "-50%", y: "-50%" }}
              variants={popVariants}
              initial={instant ? false : "hidden"}
              animate="visible"
              exit="hidden"
              transition={springFast}
            >
              {shielded && <DialogShield />}
              {children}
              {showCloseButton && (
                <DialogPrimitive.Close data-slot="dialog-close" asChild>
                  <Button
                    variant="ghost"
                    className="absolute top-2 right-2"
                    size="icon-sm"
                  >
                    <XIcon />
                    <span className="sr-only">{t("common.close")}</span>
                  </Button>
                </DialogPrimitive.Close>
              )}
            </m.div>
          </DialogPrimitive.Content>
        </DialogPortal>
      ) : null}
    </AnimatePresence>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-1.5 pb-1", className)}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  const { t } = useTranslation()
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 sm:flex-row sm:flex-wrap sm:justify-end",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">{t("common.close")}</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "font-heading text-base leading-none font-medium",
        className
      )}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
