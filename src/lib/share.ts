// Web Share dispatch with graceful fallbacks. The navigator object is
// injected so the decision tree is testable without a browser: real callers
// pass globalThis.navigator, tests pass fakes.

// Returns 'shared-file' | 'shared-url' | 'copied' | 'cancelled'.
export async function shareRoute({ navigatorObj, clipboardWrite, file, url, title, text }: {
  navigatorObj?: {
    canShare?: (data: ShareData) => boolean
    share?: (data: ShareData) => Promise<void>
  } | null
  clipboardWrite: (url: string) => void | Promise<void>
  file?: File
  url: string
  title?: string
  text?: string
}): Promise<'shared-file' | 'shared-url' | 'copied' | 'cancelled'> {
  const canShareFiles = (() => {
    try {
      return !!file && typeof navigatorObj?.canShare === 'function' && navigatorObj.canShare({ files: [file as File] })
    } catch {
      return false
    }
  })()
  if (canShareFiles) {
    try {
      // canShareFiles above already proved navigatorObj.share and file exist.
      await navigatorObj!.share!({ files: [file as File], title, text })
      return 'shared-file'
    } catch (error) {
      if ((error as Error)?.name === 'AbortError') return 'cancelled'
      // A file share that fails for another reason still has the URL path.
    }
  }
  if (typeof navigatorObj?.share === 'function') {
    try {
      await navigatorObj.share({ title, text, url })
      return 'shared-url'
    } catch (error) {
      if ((error as Error)?.name === 'AbortError') return 'cancelled'
    }
  }
  await clipboardWrite(url)
  return 'copied'
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Non-secure contexts and older browsers lack the async API.
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.append(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}
