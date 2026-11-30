export function useAudioGraph() {
  let ctx = null
  let source = null
  let gain = null
  let ready = false
  let failed = false

  const ensure = (element) => {
    if (ready) return true
    if (failed || !element) return false
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext
      if (!Ctx) {
        failed = true
        return false
      }
      ctx = new Ctx()
      source = ctx.createMediaElementSource(element)
      gain = ctx.createGain()
      gain.gain.value = 1
      source.connect(gain)
      gain.connect(ctx.destination)
      ready = true
      return true
    } catch {
      failed = true
      ready = false
      return false
    }
  }

  const resume = () => {
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => undefined)
    }
  }

  const isReady = () => ready

  const setNow = (value) => {
    if (!gain || !ctx) return
    gain.gain.cancelScheduledValues(ctx.currentTime)
    gain.gain.setValueAtTime(Math.max(0, value), ctx.currentTime)
  }

  const schedule = (points) => {
    if (!gain || !ctx || !points?.length) return
    const now = ctx.currentTime
    gain.gain.cancelScheduledValues(now)
    gain.gain.setValueAtTime(Math.max(0, points[0].value), now)
    for (let index = 1; index < points.length; index += 1) {
      const point = points[index]
      gain.gain.linearRampToValueAtTime(
        Math.max(0, point.value),
        now + Math.max(0.01, point.at),
      )
    }
  }

  const dispose = () => {
    try {
      source?.disconnect()
      gain?.disconnect()
      ctx?.close?.()
    } catch {
      // ignore
    }
    ctx = null
    source = null
    gain = null
    ready = false
    failed = false
  }

  return { ensure, resume, isReady, setNow, schedule, dispose }
}
