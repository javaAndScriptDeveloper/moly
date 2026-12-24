// A modal or a popover dialog is on screen, so keys typed now belong to it.
export function dialogOpen(): boolean {
  return document.querySelector('dialog[open], [role="dialog"]') !== null
}

// Anything drawn over the page that the native preview view would cover.
export function overlayOpen(): boolean {
  return dialogOpen() || document.querySelector('[data-session-switcher]') !== null
}

export function isTextEntry(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.closest('input, textarea, select, [role="textbox"]') !== null)
  )
}

// The CSS rule that stops animations under reduced motion does not reach element.animate.
export function reducedMotion(): boolean {
  return matchMedia('(prefers-reduced-motion: reduce)').matches
}
