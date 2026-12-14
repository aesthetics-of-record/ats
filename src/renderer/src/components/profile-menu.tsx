import { Popover } from '@base-ui/react/popover'
import { CircleUserRound, Settings } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'

export function ProfileMenu({
  onSettings,
  shortcut,
}: {
  onSettings: () => void
  shortcut: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        render={
          <Button
            variant="ghost"
            size="icon-lg"
            className="rounded-full text-muted-foreground"
            aria-label="프로필 메뉴"
          />
        }
      >
        <CircleUserRound className="size-6" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="right" align="end" sideOffset={10} className="z-40">
          <Popover.Popup className="w-44 rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg outline-none">
            <Button
              variant="ghost"
              className="h-9 w-full justify-start gap-2.5 px-2.5 text-xs font-normal"
              onClick={() => {
                setOpen(false)
                onSettings()
              }}
            >
              <Settings className="size-3.5" />
              설정
              <span className="ml-auto text-[10px] text-muted-foreground/70">{shortcut}</span>
            </Button>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
