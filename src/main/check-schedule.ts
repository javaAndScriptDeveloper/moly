export interface CheckSchedule {
  // Timers stand still while the computer sleeps, so waking counts the time that passed.
  wake(): void
  stop(): void
}

// Checks at once and then every everyMs, counted from the end of the last check; a turn that is not
// allowed runs no check.
export function scheduleChecks({
  everyMs,
  allowed = async () => true,
  check,
  onError
}: {
  everyMs: number
  allowed?: () => Promise<boolean>
  check: () => Promise<unknown>
  onError: (error: unknown) => void
}): CheckSchedule {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let last = 0
  let running = false
  function arm(delay: number): void {
    timer = setTimeout(() => void tick(), delay)
  }
  async function tick(): Promise<void> {
    running = true
    try {
      if ((await allowed()) && !stopped) {
        await check()
        last = Date.now()
      }
    } catch (error) {
      onError(error)
    } finally {
      running = false
      if (!stopped) arm(everyMs)
    }
  }
  arm(0)
  return {
    wake() {
      // A running check arms the next one itself.
      if (stopped || running) return
      clearTimeout(timer)
      arm(Math.max(0, everyMs - (Date.now() - last)))
    },
    stop() {
      stopped = true
      clearTimeout(timer)
    }
  }
}
