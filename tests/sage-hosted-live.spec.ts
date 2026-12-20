import { expect, test } from '@playwright/test'
import * as fs from 'node:fs'
import * as https from 'node:https'
import * as path from 'node:path'

const { createPreviewServer } = require('../scripts/serve-sage-preview.js')
const client = process.env.SPIRE_SAGE_EQ_DIR || 'C:/EQEmuCW-Live'
// The female human borrows the female elf's animation rig.
const archives = ['befallen.s3d', 'befallen_obj.s3d', 'globalhuf_chr.s3d', 'globalelf_chr.s3d']
const hostname = 'spire.test'
const token = 'hosted-test-session'
// The Vue development server supplies this dependency. An API-only checkout
// can still collect this suite without installing or building the frontend.
let selfsigned: string | undefined
try {
  selfsigned = require.resolve('selfsigned', { paths: [path.resolve(__dirname, '../frontend')] })
} catch {}

test.use({
  channel: process.env.SPIRE_SAGE_BROWSER_CHANNEL || 'chromium',
  ignoreHTTPSErrors: true,
  launchOptions: { args: [`--host-resolver-rules=MAP ${hostname} 127.0.0.1`, '--enable-unsafe-swiftshader'] },
})

for (const scenario of ['operator', 'viewer', 'account change']) {
  const operator = scenario !== 'viewer'
  const title = scenario === 'account change' ? 'hosted Sage drops a pending command when another tab changes accounts'
    : `hosted Sage loads local assets and streams a scoped ${scenario} session over HTTPS`
  test(title, async ({ page }) => {
    test.skip(!selfsigned || !archives.every(name => fs.existsSync(path.join(client, name))),
      'requires the frontend dependencies and local Befallen and player archives')
    test.setTimeout(150000)
    const cert = require(selfsigned!).generate([{ name: 'commonName', value: hostname }], {
      keySize: 2048, algorithm: 'sha256', days: 1,
    })
    const preview = createPreviewServer({ databaseBridge: null, isolatedCache: true })
    const requests: string[] = []
    const violations: string[] = []
    const commands: unknown[] = []
    const errors: string[] = []
    let streams = 0
    let allowActions = true
    let denied = 0
    let renew!: () => void
    const server = https.createServer({ key: cert.private, cert: cert.cert }, (req, res) => {
      const url = new URL(req.url!, `https://${hostname}`)
      const api = url.pathname.replace(/^\/api\/v1\//, '')
      const json = (data: unknown) => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(data))
      }
      if (api.startsWith('app/sage-fs/') || api.startsWith('/__sage-preview-fs/')) {
        violations.push(api)
        res.writeHead(403).end()
        return
      }
      if (api === 'app/env') {
        return json({ data: {
          env: 'production', version: '5.6.1', os: 'linux', settings: [],
          is_spire_initialized: true, features: { github_auth_enabled: true },
        } })
      }
      if (['me', 'permissions/me', 'eqemuserver/live-positions', 'eqemuserver/live-action'].includes(api)) {
        if (req.headers.authorization !== 'Bearer ' + token || url.search.includes(token)) violations.push(api)
        requests.push(url.searchParams.get('action') || api)
      }
      if (api === 'me') return json({ id: 7, is_admin: false, user_name: 'Operator', provider: 'github' })
      if (api === 'permissions/me') return json({
        connection_id: 8, read_all: false, write_all: false, read: ['eqemuserver/live-positions'],
        write: operator ? ['eqemuserver/live-action'] : [],
      })
      if (api === 'eqemuserver/live-positions') {
        if (url.searchParams.get('action') === 'check') return json({ status: 'enabled' })
        if (url.searchParams.get('action') === 'instances') return json({ status: 'ok', instances: [0], actions: true })
        if (denied) return res.writeHead(denied).end()
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'X-Spire-Live-Actions': String(allowActions) })
        streams++
        renew = () => res.end(JSON.stringify({ status: 'renew' }) + '\n')
        const frame = { status: 'ok', removed: [], changes: [] }
        const actor = [7, 0, 0, -81, 3.75, 256, 'Mirae', 0, 0, 1, 1, 0, 6, 3.75, 25, 102, 119]
        res.write(JSON.stringify({ ...frame, full: true, changes: [actor] }) + '\n')
        const timer = setInterval(() => res.write(JSON.stringify(frame) + '\n'), 2000)
        res.once('close', () => { clearInterval(timer); streams-- })
        return
      }
      if (api === 'eqemuserver/live-action') {
        let body = ''
        req.on('data', chunk => { body += chunk })
        req.once('end', () => {
          commands.push(JSON.parse(body))
          json({ status: 'ok' })
        })
        return
      }
      preview.server.emit('request', req, res)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No HTTPS listener')
    const origin = `https://${hostname}:${address.port}`
    try {
      page.on('pageerror', error => errors.push(error.message))
      await page.routeWebSocket('**/api/v1/websocket*', () => {})
      await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
      await page.addInitScript(session => {
        localStorage.setItem('spire-web-access-token-' + location.host, session)
        localStorage.setItem('eqdir', 'C:/SavedPath')
        // Substitute only the native chooser. The actual file handles, cache,
        // archive conversion and all requests use the browser's normal APIs.
        ;(window as any).showDirectoryPicker = async () =>
          (await navigator.storage.getDirectory()).getDirectoryHandle('EverQuest', { create: true })
      }, token)
      await page.goto(origin + '/sage?sageEqDir=C:/OldPath')
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await expect(button('Select EQ Directory')).toBeVisible({ timeout: 30000 })
      expect(await page.evaluate(() => window.isSecureContext && !(window as any).electronFS)).toBe(true)
      for (const name of ['eqclient.ini', ...archives]) {
        const data = name === 'eqclient.ini' ? '' : (await fs.promises.readFile(path.join(client, name))).toString('base64')
        await page.evaluate(async ({ name, data }) => {
          const root = await (window as any).showDirectoryPicker()
          const stream = await (await root.getFileHandle(name, { create: true })).createWritable()
          await stream.write(Uint8Array.from(atob(data), c => c.charCodeAt(0)))
          await stream.close()
        }, { name, data })
      }
      // Exercise both hardware budgets and a browser that refuses workers.
      // File reads, conversion and publication still run in the browser.
      const characterWorkers: string[] = []
      page.on('worker', worker => {
        if (worker.url().includes('character-worker-')) characterWorkers.push(new URL(worker.url()).origin)
      })
      const conversion = await page.evaluateHandle(scenario => {
        Object.defineProperties(navigator, {
          hardwareConcurrency: { value: scenario === 'account change' ? 4 : 8, configurable: true },
          deviceMemory: { value: 8, configurable: true },
        })
        const result = { blocked: 0, completed: [] as string[] }
        window.Worker = class extends Worker {
          constructor(url: string | URL, options?: WorkerOptions) {
            const character = options?.name === 'Sage character conversion'
            if (character && scenario === 'viewer') {
              result.blocked++
              throw new DOMException('Worker blocked', 'SecurityError')
            }
            super(url, options)
            if (character) this.addEventListener('message', ({ data }) => {
              if (data.processed && data.assets.some((asset: any) =>
                asset.folder === 'models' && asset.name === 'huf.glb' && asset.data.byteLength > 0)) {
                result.completed.push(new URL(url, location.href).origin)
              }
            })
          }
        }
        return result
      }, scenario)
      await button('Select EQ Directory').click()
      await page.getByRole('combobox', { name: 'Zone', exact: true }).fill('befallen')
      await page.getByRole('option', { name: 'Befallen - befallen', exact: true }).click()
      await button('Enter Zone Editor').click()
      await expect(button('Live')).toBeVisible({ timeout: 90000 })
      expect(await page.evaluate(async () => {
        const root = await (window as any).showDirectoryPicker()
        const cache = await root.getDirectoryHandle('eqsage')
        const zones = await cache.getDirectoryHandle('zones')
        return (await (await zones.getFileHandle('befallen.glb')).getFile()).size
      })).toBeGreaterThan(0)
      // Live prefetch and rendering can resolve Mirae's model concurrently.
      // Hold both results after real conversion, before either can mount it.
      const modelGate = scenario === 'operator' ? await page.evaluateHandle(() => {
        const spawns = (window as any).gameController.SpawnController
        const resolveModel = spawns.resolveAvailableSpawnModel
        let resume!: () => void
        const held = new Promise<void>(resolve => { resume = resolve })
        const gate = {
          waiting: false,
          release() {
            spawns.resolveAvailableSpawnModel = resolveModel
            resume()
          },
        }
        spawns.resolveAvailableSpawnModel = async function (...args: any[]) {
          const model = await resolveModel.apply(this, args)
          if (model === 'huf') {
            gate.waiting = true
            await held
          }
          return model
        }
        return gate
      }) : null
      const progress = page.getByRole('progressbar', { name: 'Loading models', exact: true })
      try {
        await button('Live').click()
        if (modelGate) {
          await expect.poll(() => modelGate.evaluate(gate => gate.waiting), { timeout: 45000 }).toBe(true)
          await expect(progress).toBeVisible()
          await expect(progress).toHaveAttribute('aria-valuenow', '0')
          await expect(progress).toHaveAttribute('aria-valuemax', '1')
        }
        await button('Go to Mirae').click(modelGate ? { timeout: 5000 } : undefined)
        await expect(page.getByRole('complementary', { name: 'Live target' })).toContainText('Mirae')
        if (modelGate) await expect(progress).toBeVisible()
      } finally {
        await modelGate?.evaluate(gate => gate.release())
      }
      // Browser storage is case-sensitive. A failed skin lookup can leave a
      // working nameplate and some body parts while hiding the face and hands.
      await expect.poll(() => page.evaluate(() => {
        const scene = (window as any).gameController.ZoneController.scene
        return scene.meshes
          .filter((mesh: any) => mesh.name.startsWith('live-body-huf-') && mesh.isEnabled() &&
            mesh.thinInstanceCount === 1 && mesh.material?.alpha > 0 &&
            mesh.material.getActiveTextures().every((texture: any) => texture.isReady()))
          .map((mesh: any) => mesh.material.name.toLowerCase())
      }), { timeout: 45000 }).toEqual(expect.arrayContaining(['hufhesk01', 'hufhnsk01', 'hufch0003']))
      if (modelGate) await expect(progress).toHaveCount(0)
      expect(await conversion.jsonValue()).toEqual(scenario === 'viewer'
        ? { blocked: 1, completed: [] }
        : { blocked: 0, completed: [origin] })
      expect(characterWorkers).toEqual(scenario === 'viewer' ? [] :
        scenario === 'operator' ? [origin, origin] : [origin])
      expect(streams).toBe(1)
      const expectLiveCleanup = async () => {
        await expect.poll(() => streams).toBe(0)
        await expect.poll(() => page.evaluate(() => {
          const scene = (window as any).gameController.ZoneController.scene
          return [...scene.meshes, ...scene.transformNodes].map(node => node.name)
            .filter(name => name.startsWith('live-'))
        })).toEqual([])
      }
      if (scenario === 'account change') {
        await button('Kick').click()
        await expect(page.locator('.live-confirm')).toBeVisible()
        // A click can run before another tab's storage event is delivered.
        await button('Kick').evaluate((button, session) => {
          const key = 'spire-web-access-token-' + location.host
          localStorage.setItem(key, 'replacement')
          if (button instanceof HTMLButtonElement) button.click()
          localStorage.setItem(key, session)
        }, token)
        await expect(page.locator('.sage-live-target [role="alert"]')).toContainText('permission')
        const other = await page.context().newPage()
        await other.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<title>Sign in</title>' }))
        await other.goto(origin + '/login')
        await other.evaluate(() => localStorage.setItem('spire-web-access-token-' + location.host, 'replacement'))
        await other.close()
        await expect(button('Exit Live')).toHaveCount(0)
        await expect(button('Live')).toHaveCount(0)
        await expect(page.locator('.live-confirm')).toHaveCount(0)
        await expectLiveCleanup()
        expect(await page.evaluate(() => localStorage.getItem('spire-web-access-token-' + location.host))).toBe('replacement')
        expect(requests.filter(step => step === 'stream')).toHaveLength(1)
        expect(commands).toEqual([])
        expect(violations).toEqual([])
        expect(errors).toEqual([])
        return
      }
      if (operator) {
        await button('Heal').click()
        await expect(page.locator('.sage-live-notice')).toHaveText('Healed Mirae')
        expect(commands).toEqual([{ id: 7, kind: 0, name: 'Mirae', token: 102, action: 'heal' }])
        // Simulate an operator losing the write grant at the next lease.
        allowActions = false
        renew()
        await expect.poll(() => requests.filter(step => step === 'stream').length).toBe(2)
        await expect(button('Heal')).toHaveCount(0)
        await expect(button('Follow')).toBeVisible()
      } else {
        await expect(button('Heal')).toHaveCount(0)
        await expect(button('Follow')).toBeVisible()
        expect(commands).toEqual([])
      }
      // Losing the session and losing access are terminal for this feed.
      denied = operator ? 401 : 403
      renew()
      if (operator) {
        await expect(page.getByText('Session expired', {exact: true})).toBeVisible()
        await expect(button('Sign in')).toBeVisible()
        await button('Edit').click()
      } else {
        await expect(button('Exit Live')).toHaveCount(0)
        await expect(button('Live')).toHaveCount(0)
      }
      await expect(button('Reconnect')).toHaveCount(0)
      await expect(button('Go to Mirae')).toHaveCount(0)
      await expectLiveCleanup()
      expect(requests).toContain('permissions/me')
      expect(requests.filter(step => step !== 'permissions/me' && step !== 'me')).toEqual(operator
        ? ['check', 'instances', 'stream', 'eqemuserver/live-action', 'stream', 'stream']
        : ['check', 'instances', 'stream', 'stream'])
      expect(violations).toEqual([])
      expect(errors).toEqual([])
    } finally {
      await page.close()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
}
