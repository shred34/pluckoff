export class InputManager {
  constructor(canvas) {
    this.x = 0; this.y = 0
    this.pressed = false
    this.justPressed = false
    this.justReleased = false
    this.holdDuration = 0

    const pos = e => {
      const r = canvas.getBoundingClientRect()
      return { x: e.clientX - r.left, y: e.clientY - r.top }
    }

    canvas.addEventListener('mousedown', e => {
      const p = pos(e); this.x = p.x; this.y = p.y
      this.pressed = true; this.justPressed = true; this.holdDuration = 0
    })
    canvas.addEventListener('mouseup', e => {
      const p = pos(e); this.x = p.x; this.y = p.y
      this.pressed = false; this.justReleased = true
    })
    canvas.addEventListener('mousemove', e => {
      const p = pos(e); this.x = p.x; this.y = p.y
    })
    canvas.addEventListener('touchstart', e => {
      e.preventDefault()
      const p = pos(e.touches[0]); this.x = p.x; this.y = p.y
      this.pressed = true; this.justPressed = true; this.holdDuration = 0
    }, { passive: false })
    canvas.addEventListener('touchend', e => {
      e.preventDefault()
      const p = pos(e.changedTouches[0]); this.x = p.x; this.y = p.y
      this.pressed = false; this.justReleased = true
    }, { passive: false })
    canvas.addEventListener('touchmove', e => {
      e.preventDefault()
      const p = pos(e.touches[0]); this.x = p.x; this.y = p.y
    }, { passive: false })
  }

  update(dt) {
    if (this.pressed) this.holdDuration += dt
    this.justPressed = false
    this.justReleased = false
  }
}
