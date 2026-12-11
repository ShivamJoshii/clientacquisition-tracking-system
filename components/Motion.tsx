'use client'
import { useEffect } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'

// The interaction layer for every screen, by event delegation so pages stay plain server markup:
// 3D tilt on number cards, numbers that count up and pop when they change, a pending state on the
// pressed button, a shake on fields that fail, input clear with a dissolve, menus that close on an
// outside click, and confetti when a report goes in. All of it is skipped under reduced motion.

const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
const counting = new WeakMap<Element, { raf: number; last: string }>()
const celebrated = new WeakSet<Element>()

function countUp(el: HTMLElement) {
  const node = el.firstChild
  if (!node || node.nodeType !== 3 || el.childNodes.length !== 1) return
  const text = node.nodeValue ?? ''
  const running = counting.get(el)
  if (running && running.last === text) return // our own frame
  if (running) cancelAnimationFrame(running.raf)
  if (el.dataset.shown === text) return
  const m = text.match(/^([^\d-]*)(-?[\d,]*\.?\d+)(.*)$/)
  const from = Number(el.dataset.num ?? 0)
  el.dataset.shown = text
  if (!m) return
  const to = Number(m[2].replace(/,/g, ''))
  el.dataset.num = String(to)
  if (reduced() || from === to) return
  const decimals = (m[2].split('.')[1] ?? '').length
  const fmt = (n: number) => m[1] + n.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) + m[3]
  const start = performance.now(), dur = 650
  const state = { raf: 0, last: text }
  counting.set(el, state)
  el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop')
  const frame = (now: number) => {
    const p = Math.min(1, (now - start) / dur)
    const eased = 1 - Math.pow(1 - p, 3)
    state.last = p === 1 ? text : fmt(from + (to - from) * eased)
    node.nodeValue = state.last
    if (p < 1) state.raf = requestAnimationFrame(frame)
    else counting.delete(el)
  }
  state.raf = requestAnimationFrame(frame)
}

function confetti(origin: DOMRect) {
  const canvas = document.createElement('canvas')
  canvas.className = 'confetti'
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  canvas.width = innerWidth * dpr; canvas.height = innerHeight * dpr
  document.body.appendChild(canvas)
  const ctx = canvas.getContext('2d')!
  ctx.scale(dpr, dpr)
  const colors = ['#2456e6', '#0f9d6c', '#f5a524', '#e5484d', '#14161b']
  const x0 = origin.left + origin.width / 2, y0 = origin.top + origin.height / 2
  const bits = Array.from({ length: 110 }, () => {
    const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.3, v = 5 + Math.random() * 9
    return { x: x0, y: y0, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 2, w: 5 + Math.random() * 6, h: 3 + Math.random() * 4,
      r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, c: colors[(Math.random() * colors.length) | 0] }
  })
  const start = performance.now()
  const frame = (now: number) => {
    const t = (now - start) / 1900
    ctx.clearRect(0, 0, innerWidth, innerHeight)
    for (const b of bits) {
      b.vy += 0.28; b.vx *= 0.99; b.x += b.vx; b.y += b.vy; b.r += b.vr
      ctx.save(); ctx.globalAlpha = Math.max(0, 1 - t * t); ctx.translate(b.x, b.y); ctx.rotate(b.r)
      ctx.fillStyle = b.c; ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h); ctx.restore()
    }
    if (t < 1) requestAnimationFrame(frame)
    else canvas.remove()
  }
  requestAnimationFrame(frame)
}

function enhance() {
  document.querySelectorAll<HTMLElement>('.tile strong, [data-count]').forEach(countUp)
  document.querySelectorAll<HTMLElement>('.flash[data-celebrate]').forEach((el) => {
    if (celebrated.has(el)) return
    celebrated.add(el)
    if (!reduced()) confetti(el.getBoundingClientRect())
  })
}

export default function Motion() {
  const pathname = usePathname()
  const params = useSearchParams()

  // A navigation or a server action's redirect ends any pending button.
  useEffect(() => {
    document.querySelectorAll('.is-pending').forEach((b) => b.classList.remove('is-pending'))
    enhance()
  }, [pathname, params])

  useEffect(() => {
    let queued = 0
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(queued)
      queued = requestAnimationFrame(enhance)
    })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })

    const tiltOf = (t: EventTarget | null) => (t instanceof Element ? t.closest<HTMLElement>('.tile, [data-tilt]') : null)
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || reduced()) return
      const el = tiltOf(e.target)
      if (!el) return
      const r = el.getBoundingClientRect()
      const px = (e.clientX - r.left) / r.width - 0.5, py = (e.clientY - r.top) / r.height - 0.5
      el.style.setProperty('--ry', `${(px * 9).toFixed(2)}deg`)
      el.style.setProperty('--rx', `${(-py * 9).toFixed(2)}deg`)
      el.style.setProperty('--gx', `${((px + 0.5) * 100).toFixed(0)}%`)
      el.style.setProperty('--gy', `${((py + 0.5) * 100).toFixed(0)}%`)
      el.classList.add('tilting')
    }
    const onOut = (e: PointerEvent) => {
      const el = tiltOf(e.target)
      if (el && !(e.relatedTarget instanceof Node && el.contains(e.relatedTarget))) {
        el.classList.remove('tilting')
        el.style.removeProperty('--rx'); el.style.removeProperty('--ry')
      }
    }
    const onSubmit = (e: SubmitEvent) => {
      const btn = e.submitter
      if (!(btn instanceof HTMLElement) || btn.classList.contains('link')) return
      btn.classList.add('is-pending')
      setTimeout(() => btn.classList.remove('is-pending'), 12000)
    }
    const onInvalid = (e: Event) => {
      const el = e.target
      if (!(el instanceof HTMLElement)) return
      el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake')
    }
    const onClick = (e: MouseEvent) => {
      const t = e.target instanceof Element ? e.target : null
      const clear = t?.closest('[data-clear]')
      const input = clear?.previousElementSibling
      if (input instanceof HTMLInputElement && input.value) {
        input.classList.add('dissolving')
        setTimeout(() => {
          input.value = ''
          input.classList.remove('dissolving')
          input.focus()
        }, reduced() ? 0 : 260)
      }
      document.querySelectorAll<HTMLDetailsElement>('details[data-menu][open]').forEach((d) => {
        if (!t || !d.contains(t) || t.closest('a')) d.removeAttribute('open')
      })
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') document.querySelectorAll('details[data-menu][open]').forEach((d) => d.removeAttribute('open'))
    }
    document.addEventListener('pointermove', onMove, { passive: true })
    document.addEventListener('pointerout', onOut, { passive: true })
    document.addEventListener('submit', onSubmit, true)
    document.addEventListener('invalid', onInvalid, true)
    document.addEventListener('click', onClick)
    document.addEventListener('keydown', onKey)
    return () => {
      observer.disconnect()
      document.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerout', onOut)
      document.removeEventListener('submit', onSubmit, true)
      document.removeEventListener('invalid', onInvalid, true)
      document.removeEventListener('click', onClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [])
  return null
}
