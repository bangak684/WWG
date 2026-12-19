import { useRef, type PointerEvent } from 'react'
import { backdropPointer, closesDialog } from './store'

// 안에서 끌어 밖에서 떼면 클릭 대상만으로는 바깥 누르기와 구별할 수 없다.
export function useBackdropClose(enabled = true) {
  const down = useRef<number | null>(null)
  return {
    onPointerDown(e: PointerEvent<HTMLDialogElement>) {
      down.current = enabled ? backdropPointer(e, e.currentTarget.getBoundingClientRect()) : null
    },
    onPointerUp(e: PointerEvent<HTMLDialogElement>) {
      const start = down.current
      down.current = null
      if (enabled && closesDialog(start, backdropPointer(e, e.currentTarget.getBoundingClientRect()))) e.currentTarget.close()
    },
    onPointerCancel() {
      down.current = null
    },
  }
}
