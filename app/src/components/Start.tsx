import { useLayoutEffect, useRef, useState } from 'react'
import './Start.css'

export function Start({ opening }: { opening: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [visible, setVisible] = useState(opening)

  useLayoutEffect(() => {
    const node = dialog.current
    if (!node) return
    node.showModal?.()
    node.focus()
    return () => node.close?.()
  }, [visible])

  useLayoutEffect(() => {
    if (opening || !visible) return
    const timer = window.setTimeout(() => {
      const page = dialog.current?.closest('main')
      dialog.current?.close?.()
      setVisible(false)
      if (page) {
        page.tabIndex = -1
        page.focus({ preventScroll: true })
      }
    }, 240)
    return () => window.clearTimeout(timer)
  }, [opening, visible])

  if (!visible) return null
  return <dialog role="dialog" aria-label="Start Wickwar" ref={dialog} tabIndex={-1}
    className={opening ? 'start-screen' : 'start-screen closing'}
    onCancel={event => event.preventDefault()} onKeyDown={event => event.preventDefault()}>
    <div className="city" aria-hidden="true"/>
    <strong>WICK<em>WAR</em></strong>
    <b>PRESS START</b>
    <small>Click, tap or press any key</small>
  </dialog>
}
