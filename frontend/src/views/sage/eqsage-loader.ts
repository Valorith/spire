import { AppEnv } from '@/app/env/app-env'

type EqSageEmbedModule = {
  mountSpireZoneEditor: (
    container: HTMLElement,
    options: {
      spireBridge: unknown
      initialRouteState?: Record<string, unknown>
      onChromeChange?: (state: { immersive: boolean }) => void
      onStageChange?: (state: {
        stage: string
        detail?: string
        uiVisible?: boolean
      }) => void
    }
  ) => Promise<void>
  unmountSpireZoneEditor: (container: HTMLElement) => void
}

const defaultBaseUrl = '/eqsage-embed'
const cssId = 'eqsage-embed-style'
// A separately hosted editor may not exist when the Vue shell is built.
declare const __SPIRE_EDITOR_REVISION__: string
const embedRevision = typeof __SPIRE_EDITOR_REVISION__ === 'string'
  ? __SPIRE_EDITOR_REVISION__ : Date.now().toString(36)

const defaultEqDir = 'C:/EQEmuCW-Live'
const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

const trimTrailingSlash = (value: string) => value.replace(/\/+$/, '')

const normalizeDevBackendBaseUrl = (value: string) => {
  const trimmed = trimTrailingSlash(value)
  if (process.env.NODE_ENV === 'production') {
    return trimmed
  }

  try {
    const backendUrl = new URL(trimmed, window.location.origin)
    if (
      loopbackHosts.has(backendUrl.hostname) &&
      !loopbackHosts.has(window.location.hostname)
    ) {
      backendUrl.hostname = window.location.hostname
      return trimTrailingSlash(backendUrl.toString())
    }
  } catch {
    return trimmed
  }

  return trimmed
}

const getBackendBaseUrl = () =>
  normalizeDevBackendBaseUrl(
    process.env.VUE_APP_BACKEND_BASE_URL && process.env.NODE_ENV !== 'production'
      ? process.env.VUE_APP_BACKEND_BASE_URL
      : window.location.origin
  )

export const isLoopbackSageHost = () =>
  loopbackHosts.has(window.location.hostname) &&
  loopbackHosts.has(new URL(getBackendBaseUrl(), window.location.origin).hostname)

const getSageFsApiBase = () => `${getBackendBaseUrl()}/api/v1/app/sage-fs`

const getEmbedCacheKey = () => {
  const explicitCacheBust = new URLSearchParams(window.location.search).get('sageCacheBust')
  return explicitCacheBust
    ? `embed-${encodeURIComponent(explicitCacheBust)}-${embedRevision}`
    : `embed-${embedRevision}`
}

const getEmbedBaseUrl = () => {
  const windowConfig = (window as any).__SPIRE_EQSAGE_EMBED_URL__
  const envConfig = process.env.VUE_APP_EQSAGE_EMBED_URL
  return trimTrailingSlash(windowConfig || envConfig || defaultBaseUrl)
}

let releaseStyle: (() => void) | null = null
class EditorStyleLoadError extends Error {}

const loadStyle = (baseUrl: string, cacheKey: string) => {
  releaseStyle?.()
  return new Promise<void>((resolve, reject) => {
    const link = document.createElement('link')
    link.id = cssId
    link.rel = 'stylesheet'
    link.href = `${baseUrl}/eqsage-embed.css?v=${cacheKey}`
    link.onload = () => resolve()
    link.onerror = () => reject(new EditorStyleLoadError('Could not load the Game Editor stylesheet'))
    releaseStyle = () => {
      link.onload = link.onerror = null
      link.remove()
      releaseStyle = null
      // A removed link may never fire load or error. Let an obsolete visit finish.
      resolve()
    }
    document.head.appendChild(link)
  })
}

const sageDialogOverlayId = 'spire-sage-directory-dialog-overlay'
let closeSageNotice: (() => void) | null = null
let detachFileBridge: (() => void) | null = null

export const releaseEqSageEmbed = () => {
  closeSageNotice?.()
  detachFileBridge?.()
  releaseStyle?.()
}

const createSageDialog = (title: string) => {
  closeSageNotice?.()

  const overlay = document.createElement('div')
  overlay.id = sageDialogOverlayId
  overlay.setAttribute('data-testid', 'spire-sage-directory-dialog')
  Object.assign(overlay.style, {
    alignItems: 'center',
    background: 'rgba(3, 8, 15, 0.76)',
    display: 'flex',
    inset: '0',
    justifyContent: 'center',
    position: 'fixed',
    zIndex: '2147483647',
  })

  const dialog = document.createElement('div')
  dialog.setAttribute('aria-labelledby', 'spire-sage-directory-dialog-title')
  dialog.setAttribute('aria-modal', 'true')
  dialog.setAttribute('role', 'dialog')
  Object.assign(dialog.style, {
    background: '#0c1520',
    border: '1px solid #9b8549',
    borderRadius: '4px',
    boxShadow: '0 18px 50px rgba(0, 0, 0, 0.62)',
    color: '#f4f0df',
    fontFamily: 'Arial, sans-serif',
    maxWidth: '560px',
    padding: '24px',
    width: 'calc(100% - 48px)',
  })

  const heading = document.createElement('h2')
  heading.id = 'spire-sage-directory-dialog-title'
  heading.textContent = title
  Object.assign(heading.style, {
    fontSize: '20px',
    margin: '0 0 14px',
  })

  dialog.appendChild(heading)
  overlay.appendChild(dialog)
  document.body.appendChild(overlay)
  return { dialog, overlay }
}

const styleSageDialogButton = (button: HTMLButtonElement, primary = false) => {
  Object.assign(button.style, {
    background: primary ? '#177ddc' : '#182534',
    border: `1px solid ${primary ? '#55a8f3' : '#66788b'}`,
    borderRadius: '3px',
    color: '#fff',
    cursor: 'pointer',
    fontSize: '14px',
    padding: '8px 14px',
  })
}

const showSageNotice = (message: string) => new Promise<void>((resolve) => {
  const { dialog, overlay } = createSageDialog('EverQuest Directory')
  const body = document.createElement('p')
  body.textContent = message
  Object.assign(body.style, {
    lineHeight: '1.5',
    margin: '0 0 20px',
  })

  const closeButton = document.createElement('button')
  closeButton.type = 'button'
  closeButton.textContent = 'Close'
  styleSageDialogButton(closeButton, true)

  const close = () => {
    closeSageNotice = null
    document.removeEventListener('keydown', onKeyDown)
    overlay.remove()
    resolve()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      close()
    }
  }

  closeSageNotice = close
  closeButton.addEventListener('click', close, { once: true })
  document.addEventListener('keydown', onKeyDown)
  dialog.append(body, closeButton)
  closeButton.focus()
})

const sageFsUrl = (operation: string, root: string, filePath?: string) => {
  const params = new URLSearchParams({
    root,
    path: filePath || root,
  })
  return `${getSageFsApiBase()}/${operation}?${params.toString()}`
}

const validateSageFsRoot = async (
  root: string
): Promise<{ root: string | null; error?: string }> => {
  try {
    const response = await fetch(`${getSageFsApiBase()}/validate`, {
      body: JSON.stringify({ root }),
      headers: {
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    if (!response.ok) {
      let error = `Selected EverQuest directory was rejected (${response.status})`
      try {
        const payload = await response.json()
        if (typeof payload.error === 'string') {
          error = payload.error
        }
      } catch {
        // Keep the generic status message when the response is not JSON.
      }
      return { root: null, error }
    }

    const payload = await response.json()
    return {
      root: typeof payload.root === 'string' ? payload.root : null,
    }
  } catch {
    return { root: null }
  }
}

const disableSageHostZoom = () => {
  const hostApi = (window as any).electronAPI
  if (typeof hostApi?.setZoomFactor === 'function') {
    try {
      hostApi.setZoomFactor(1)
    } catch {
      // Host zoom is best-effort; the integrated viewer must still load without it.
    }
  }

  ;(window as any).__spireSageDisableHostZoom = true
  ;(window as any).electronAPI = hostApi && typeof hostApi === 'object' ? hostApi : {}
  ;(window as any).electronAPI.setZoomFactor = () => {}
}

const installSpireSageFileBridge = async (isCurrent: () => boolean) => {
  const params = new URLSearchParams(window.location.search)
  const autoZone = params.get('sageZone') || params.get('sagePreviewZone')
  const host = window as any
  const previousApi = host.electronAPI
  const previousFs = host.electronFS
  ;(window as any).__spireSagePreview = true
  disableSageHostZoom()
  if (previousFs && previousApi?.selectDirectory) {
    if (autoZone) host.__spireSagePreviewZone = autoZone
    return
  }
  host.__spireSagePreviewZone = autoZone
  detachFileBridge = () => {
    host.electronAPI = previousApi
    host.electronFS = previousFs
    delete host.__spireSagePreviewZone
    detachFileBridge = null
  }

  // A private forward can make a production site look like localhost.
  // Only a local Spire process can serve the desktop filesystem bridge.
  if (!AppEnv.isAppLocal() || !isLoopbackSageHost()) return

  // Converting assets can write to this directory. A rejected selection
  // must lead back to the picker, even if another installation is valid.
  const selected = params.get('sageEqDir') ?? params.get('sagePreviewEqDir')
    ?? localStorage.getItem('eqdir') ?? (process.env.VUE_APP_EQSAGE_EQ_DIR || defaultEqDir)
  const resolved = selected.trim()
    ? await validateSageFsRoot(selected.trim())
    : { root: null }
  // An earlier visit can finish validating after a new one has connected.
  if (!isCurrent()) return

  let activeRoot = resolved.root
  if (activeRoot) {
    localStorage.setItem('eqdir', activeRoot)
  }

  const requestOk = async (operation: string, filePath: string, init: RequestInit = {}) => {
    if (!activeRoot) {
      throw new Error('Select an EverQuest directory before accessing Game Editor files')
    }
    const response = await fetch(sageFsUrl(operation, activeRoot, filePath), init)
    if (!response.ok) {
      let detail = ''
      try {
        const body = await response.json()
        detail = String(body?.error || '').trim()
      } catch (_error) {
        // Preserve the status-only error when the response has no JSON body.
      }
      throw new Error(
        `Game Editor filesystem ${operation} failed${detail ? `: ${detail}` : ''} (${response.status})`
      )
    }
    // fetch resolves at the headers. Finish the small acknowledgement before
    // releasing the transfer slot, even when the caller needs no payload.
    if (init.method === 'POST' || init.method === 'DELETE') {
      await response.arrayBuffer()
    }
    return response
  }

  // Keep reads and mutations in separate bounded pools so concurrent texture
  // reads can saturate the HTTP/1.1 connection limit without stalling behind
  // cache writes or risking socket/memory pressure during bulk refreshes.
  const createSlotLimiter = (maxConcurrent: number) => {
    let active = 0
    const pending: Array<() => void> = []
    return {
      async acquire() {
        if (active >= maxConcurrent) {
          await new Promise<void>((resolve) => pending.push(resolve))
        }
        active += 1
      },
      release() {
        active -= 1
        pending.shift()?.()
      },
    }
  }
  const readTransferSlots = createSlotLimiter(6)
  const writeTransferSlots = createSlotLimiter(4)
  const sageFsErrorStatus = (error: unknown) =>
    Number(String(error).match(/\((\d+)\)$/)?.[1] || 0)
  const isRetryableSageFsError = (error: unknown) => {
    const status = sageFsErrorStatus(error)
    return status === 0 || status >= 500
  }
  const isWindowsFileLockError = (error: unknown) =>
    /(?:EPERM|EBUSY|operation not permitted|resource busy)/i.test(String(error))
  const hasReadableExistingFile = async (filePath: string) => {
    try {
      const response = await requestOk('read-file', filePath, { method: 'GET' })
      const missing = response.headers.get('X-Sage-Preview-Missing') === '1'
      await response.body?.cancel().catch(() => undefined)
      return !missing
    } catch (_error) {
      return false
    }
  }
  const waitBeforeRetry = (attempt: number) =>
    new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)))
  const readTransferRequests = new Map<string, Promise<ArrayBuffer | null>>()
  const readWithRetryUnshared = async (filePath: string) => {
    await readTransferSlots.acquire()
    try {
      // A large character zone can briefly contend with model-cache writes on
      // the same local HTTP bridge. Give transient transport failures a small,
      // bounded recovery window; missing files still return immediately.
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          const response = await requestOk('read-file', filePath, { method: 'GET' })
          if (response.headers.get('X-Sage-Preview-Missing') === '1') {
            return null
          }
          return await response.arrayBuffer()
        } catch (error) {
          const status = sageFsErrorStatus(error)
          const retryable = status === 422 || isRetryableSageFsError(error)
          if (!retryable || attempt === 4) {
            throw error
          }
          await waitBeforeRetry(attempt)
        }
      }
      throw new Error(`Game Editor filesystem read-file exhausted retries: ${filePath}`)
    } finally {
      readTransferSlots.release()
    }
  }
  const readWithRetry = async (filePath: string) => {
    // Character materials are shared by many spawns. Coalescing identical
    // in-flight reads prevents one zone from opening dozens of HTTP requests
    // for the same texture and makes the retry result deterministic for every
    // consumer. Large model buffers remain independent to avoid cloning them.
    if (!/\.(?:png|jpe?g|json)$/i.test(filePath)) {
      return readWithRetryUnshared(filePath)
    }

    const existing = readTransferRequests.get(filePath)
    if (existing) {
      const shared = await existing
      return shared?.slice(0) ?? null
    }

    const request = readWithRetryUnshared(filePath)
      .finally(() => readTransferRequests.delete(filePath))
    readTransferRequests.set(filePath, request)
    return request
  }
  const writeWithRetry = async (
    filePath: string,
    data: ArrayBuffer | ArrayBufferView | string
  ) => {
    await writeTransferSlots.acquire()
    try {
      // Capturing successive large model and animation request bodies can
      // stall an inspected browser. Reuse one binary upload across retries.
      const size = typeof data === 'string' ? data.length : data.byteLength
      const body = size >= 1024 * 1024
        ? new Blob([data], { type: 'application/octet-stream' })
        : data
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          await requestOk('write-file', filePath, {
            body,
            method: 'POST',
          })
          return
        } catch (error) {
          const status = sageFsErrorStatus(error)
          const retryable = status === 422 || isRetryableSageFsError(error)
          if (
            isWindowsFileLockError(error) &&
            await hasReadableExistingFile(filePath)
          ) {
            // Antivirus scanners and a concurrent Sage tab can briefly retain
            // an existing cache file on Windows. Keeping a confirmed-readable
            // asset is safer than aborting the entire zone load.
            return
          }
          if (!retryable || attempt === 2) {
            throw error
          }
          await waitBeforeRetry(attempt)
        }
      }
    } finally {
      writeTransferSlots.release()
    }
  }
  const deleteWithRetry = async (
    operation: 'delete-file' | 'delete-folder',
    filePath: string
  ) => {
    // Cache refreshes can issue many overlapping removals for a texture shared
    // by multiple character archives. Bound those requests like reads/writes,
    // and retry conflicts plus temporary Windows file locks. A failed cache
    // cleanup is nonfatal after the retry window because the existing asset is
    // still usable; malformed, unauthorized paths remain fatal.
    await writeTransferSlots.acquire()
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          await requestOk(operation, filePath, { method: 'DELETE' })
          return
        } catch (error) {
          const status = sageFsErrorStatus(error)
          const fatalDeleteStatus = status === 400 || status === 401 || status === 403
          if (fatalDeleteStatus) {
            throw error
          }
          if (isWindowsFileLockError(error)) {
            return
          }
          const retryable =
            status === 404 ||
            status === 409 ||
            status === 422 ||
            isRetryableSageFsError(error)
          if (retryable && attempt === 2) {
            // Cache removal is idempotent. If another refresh already removed
            // the entry or Windows still has the old texture open, retain that
            // usable cached asset and allow the zone load to continue.
            return
          }
          if (!retryable || attempt === 2) {
            throw error
          }
          await waitBeforeRetry(attempt)
        }
      }
    } finally {
      writeTransferSlots.release()
    }
  }

  // An explicit picker decision supersedes the path in a launch URL.
  const clearDirectoryQuery = () => {
    const url = new URL(window.location.href)
    url.searchParams.delete('sageEqDir')
    url.searchParams.delete('sagePreviewEqDir')
    window.history.replaceState(window.history.state, '', url)
  }

  const selectRootFromPath = async (candidate: string | null) => {
    if (!candidate || !isCurrent()) {
      return null
    }
    const result = await validateSageFsRoot(candidate)
    if (!isCurrent()) return null
    if (!result.root) {
      await showSageNotice(
        result.error ||
        'Selected directory does not look like an accessible EverQuest client directory.'
      )
      return null
    }
    activeRoot = result.root
    localStorage.setItem('eqdir', activeRoot)
    clearDirectoryQuery()
    return activeRoot
  }

  ;(window as any).electronFS = {
    async readDir(filePath: string) {
      const response = await requestOk('readdir', filePath, { method: 'GET' })
      return response.json()
    },
    async readFile(filePath: string) {
      return readWithRetry(filePath)
    },
    async createIfNotExist(_filePath: string) {
      return true
    },
    async writeFile(filePath: string, data: ArrayBuffer | ArrayBufferView | string) {
      await writeWithRetry(filePath, data)
    },
    async deleteFile(filePath: string) {
      await deleteWithRetry('delete-file', filePath)
    },
    async deleteFolder(filePath: string) {
      await deleteWithRetry('delete-folder', filePath)
    },
  }

  ;(window as any).electronAPI = {
    async hasStandalone() { return true },
    getActiveEqDirectory() { return activeRoot },
    unlinkEqDirectory() {
      if (!isCurrent()) return
      // An empty value is a deliberate unlink. Only first use (null) may
      // automatically try the installation configured by the host.
      activeRoot = null
      localStorage.setItem('eqdir', '')
      clearDirectoryQuery()
    },
    async selectDirectory() {
      let response: Response
      try {
        response = await fetch(`${getSageFsApiBase()}/select-directory`, {
          method: 'POST',
        })
      } catch (_error) {
        if (!isCurrent()) return ''
        await showSageNotice(
          'The local Spire filesystem bridge is unavailable. Start or restart the local Spire backend, then try again.'
        )
        return ''
      }
      if (!isCurrent() || response.status === 204) {
        return ''
      }
      if (!response.ok) {
        let detail = `The directory selector failed (${response.status}).`
        try {
          const payload = await response.json()
          detail = String(payload?.error || detail)
        } catch (_error) {
          // Keep the status-only message when the response is not JSON.
        }
        if (isCurrent()) await showSageNotice(detail)
        return ''
      }
      const payload = await response.json()
      const selectedRoot = typeof payload?.root === 'string' ? payload.root : ''
      return (await selectRootFromPath(selectedRoot)) || ''
    },
    getPath(file: { path?: string }) { return file?.path || activeRoot || '' },
    onMessage() {},
    proxyFetch(input: RequestInfo | URL, init?: RequestInit) { return fetch(input, init) },
    setZoomFactor() {},
  }

  disableSageHostZoom()

  console.log('[SageBridge] local Spire filesystem bridge ready', { root: activeRoot })
}

// Native import() failures differ across Chromium, Firefox and WebKit.
// A regular mount error must never cause the application to run twice.
export const isEditorAssetLoadError = (error: unknown) =>
  error instanceof EditorStyleLoadError ||
  (error instanceof TypeError &&
    /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed/i.test(error.message))

// Browsers remember failed module imports for the life of the document.
// Reuse a successful recovery on same-tab navigation until the build or host changes.
let recovered: { baseUrl: string, revision: string, cacheKey: string } | undefined

export const createEqSageLoader = (isCurrent: () => boolean) => {
  const baseUrl = getEmbedBaseUrl()
  ;(window as any).__SPIRE_EQSAGE_EMBED_CONFIG__ = {
    assetBase: baseUrl,
  }
  // One bridge per visit, even if an outdated entry fails before validation
  // finishes. Start loading code and styles without waiting for the bridge.
  const bridge = installSpireSageFileBridge(isCurrent)
  const revision = getEmbedCacheKey()
  const initialKey = recovered?.baseUrl === baseUrl && recovered.revision === revision
    ? recovered.cacheKey : revision
  return async (fresh = false) => {
    const cacheKey = fresh ? `${revision}-retry-${Date.now()}` : initialKey
    const [, module] = await Promise.all([
      bridge,
      import(/* webpackIgnore: true */ `${baseUrl}/eqsage-embed.js?v=${cacheKey}`) as Promise<EqSageEmbedModule>,
      loadStyle(baseUrl, cacheKey),
    ])
    if (!isCurrent()) return null
    return {
      embed: module,
      markReady() {
        if (fresh && isCurrent()) recovered = { baseUrl, revision, cacheKey }
      },
    }
  }
}
