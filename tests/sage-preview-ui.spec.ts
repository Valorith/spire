import { expect, type Locator, type Page, type Route, test } from '@playwright/test'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const { createPreviewServer } = require('../scripts/serve-sage-preview.js')

let preview: ReturnType<typeof createPreviewServer>
let previewBaseUrl = ''
const clientFixture = process.env.SPIRE_SAGE_EQ_DIR || 'C:/EQEmuCW-Live'
const webgpuChannel = process.env.SPIRE_SAGE_WEBGPU_CHANNEL
// Headless Shell can inject buttonless moves to (0, 0) during pointer lock.
// Use bundled Chromium's full headless mode for real drag and release events.
test.use({ channel: webgpuChannel || process.env.SPIRE_SAGE_BROWSER_CHANNEL || 'chromium' })

const gameEditor = (page: Page) => page.getByRole('main', { name: 'Game Editor', exact: true })
const zoneSearch = (page: Page) => gameEditor(page).getByRole('combobox', { name: 'Zone', exact: true })
const open3DButton = (page: Page) => gameEditor(page).getByRole('button', { name: 'Open 3D editor', exact: true })

async function openGameEditorMenu(page: Page) {
  const menu = page.getByRole('button', { name: 'Game Editor menu', exact: true })
  if (await menu.getAttribute('aria-expanded') !== 'true') await menu.click()
}

async function chooseGameEditorMenuItem(page: Page, name: string) {
  const item = page.getByRole('button', { name, exact: true })
  // The scene keeps the tool rail visible while a drawer is docked.
  if (!await item.isVisible()) await openGameEditorMenu(page)
  await item.click()
}

async function directoryPicker(page: Page) {
  await chooseGameEditorMenuItem(page, 'Link EQ Directory')
  const dialog = page.getByRole('dialog', { name: 'Game Editor', exact: true })
  const select = dialog.getByRole('button', { name: 'Select EQ Directory', exact: true })
  await expect(select).toBeVisible()
  return select
}

async function selectOriginalBefallen(page: Page) {
  const filter = gameEditor(page).getByRole('combobox', { name: 'Expansion Filter' })
  await filter.click()
  await page.getByRole('option', { name: 'Original', exact: true }).click()
  await page.keyboard.press('Escape')
  await zoneSearch(page).click()
  await page.getByRole('option', { name: 'Befallen - befallen', exact: true }).click()
  await expect(gameEditor(page).getByText('Befallen', { exact: true })).toBeVisible()
}

async function withArchiveFixture(page: Page, archives: string[], run: (root: string) => Promise<void>) {
  test.skip(!archives.every(name => fs.existsSync(path.join(clientFixture, name))),
    'requires the local EQ character and prop archives')
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'spire-sage-archives-'))
  try {
    await fs.promises.writeFile(path.join(root, 'eqclient.ini'), '')
    for (const name of archives) {
      await fs.promises.copyFile(path.join(clientFixture, name), path.join(root, name))
    }
    await run(root)
  } finally {
    // Playwright may already have closed the page after a timeout.
    await page.goto('about:blank').catch(() => {})
    await fs.promises.rm(root, { recursive: true, force: true })
  }
}

async function enterDoorArchive(page: Page, root: string, zone: string, count: number) {
  await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(root))
  await zoneSearch(page).fill(zone)
  await page.getByRole('option', { name: new RegExp(' - ' + zone + '$') }).click()
  await open3DButton(page).click()
  await waitForRealZoneReadiness(page)
  expect(await page.evaluate(() => (window as any).__spireSageDoorStats)).toMatchObject({
    pass: true, requested: count, sceneDoorCount: count, missingModels: [], duplicateVisualIdCount: 0,
  })
}

async function seedEqDirectory(page: Page, recent = [{
  expansion: 0, id: 183, long_name: 'The Mines of Gloomingdeep', short_name: 'tutorial', version: 0, zoneidnumber: 183,
}]) {
  await page.addInitScript(recent => {
    const encodeJson = (value: unknown) =>
      new TextEncoder().encode(JSON.stringify(value)).buffer

    class MockFileSystemHandle {
      async queryPermission() {
        return 'granted'
      }

      async requestPermission() {
        return 'granted'
      }
    }

    window.FileSystemHandle = MockFileSystemHandle as any
    ;(window as any).electronFS = {
      async readDir(filePath: string) {
        const normalized = String(filePath).replaceAll('\\\\', '/')
        if (/eqsage\/data\/?$/i.test(normalized)) {
          return [
            {
              isDirectory: false,
              isFile     : true,
              name       : 'global.json',
              path       : `${normalized}/global.json`,
            },
            {
              isDirectory: false,
              isFile     : true,
              name       : 'version.json',
              path       : `${normalized}/version.json`,
            },
          ]
        }

        if (/eqsage\/zones\/?$/i.test(normalized)) {
          return [
            {
              isDirectory: false,
              isFile     : true,
              name       : 'tutorial.json',
              path       : `${normalized}/tutorial.json`,
            },
            {
              isDirectory: false,
              isFile     : true,
              name       : 'tutorial.glb',
              path       : `${normalized}/tutorial.glb`,
            },
          ]
        }

        if (/eqsage\/?$/i.test(normalized)) {
          return [
            {
              isDirectory: true,
              isFile     : false,
              name       : 'data',
              path       : `${normalized}/data`,
            },
            {
              isDirectory: true,
              isFile     : false,
              name       : 'zones',
              path       : `${normalized}/zones`,
            },
          ]
        }

        return [
          {
            isDirectory: true,
            isFile     : false,
            name       : 'eqsage',
            path       : `${normalized}/eqsage`,
          },
          {
            isDirectory: false,
            isFile     : true,
            name       : 'global_chr.s3d',
            path       : `${normalized}/global_chr.s3d`,
          },
          {
            isDirectory: false,
            isFile     : true,
            name       : 'tutorial.s3d',
            path       : `${normalized}/tutorial.s3d`,
          },
        ]
      },
      async readFile(filePath: string) {
        const normalized = String(filePath).replaceAll('\\\\', '/').toLowerCase()
        if (normalized.endsWith('/eqsage/data/global.json')) {
          return encodeJson({ version: 1.8 })
        }
        if (normalized.endsWith('/eqsage/data/version.json')) {
          return encodeJson({ version: 2.05 })
        }
        if (normalized.endsWith('/eqsage/zones/tutorial.json')) {
          return encodeJson({
            lights : [],
            objects: {},
            regions: [],
            version: 2.05,
          })
        }
        return new Uint8Array([0, 1, 2, 3]).buffer
      },
      async deleteFile() {},
      async deleteFolder() {},
      async createIfNotExist() {},
      async writeFile() {},
    }
    ;(window as any).electronAPI = {
      async hasStandalone() {
        return true
      },
      async selectDirectory() {
        return 'C:/EQEmuCW-Live'
      },
      getPath() {
        return 'C:/EQEmuCW-Live'
      },
      onMessage() {},
      setZoomFactor() {},
      async proxyFetch(input: RequestInfo | URL, init?: RequestInit) {
        return fetch(input, init)
      },
    }

    localStorage.setItem('eqdir', 'C:/EQEmuCW-Live')
    localStorage.setItem('recent-zones', JSON.stringify(recent))
  }, recent)
}

// Without a saved folder the shell looks for a default client installation,
// so results would depend on what is installed on this machine.
async function startUnlinked(page: Page) {
  await page.addInitScript(() => {
    if (localStorage.getItem('eqdir') === null) localStorage.setItem('eqdir', '')
  })
}

async function expectElementTopmost(locator: Locator) {
  await expect(locator).toBeVisible()
  await expect(
    await locator.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      const x = Math.min(Math.max(rect.left + 10, 0), window.innerWidth - 1)
      const y = Math.min(
        Math.max(rect.top + rect.height / 2, 0),
        window.innerHeight - 1
      )
      const topElement = document.elementsFromPoint(x, y)[0]

      return topElement === element || element.contains(topElement)
    })
  ).toBe(true)
}

type SageReadinessSnapshot = {
  cameraFraming: unknown
  loadingText: string | null
  validationReady: boolean
  viewerError: string | null
  zoneLoaded: boolean
}

const readSageReadiness = (page: Page) =>
  page.evaluate((): SageReadinessSnapshot => {
    const viewerError = (window as any).__spireSageViewerError
    const bar = document.querySelector('[role="dialog"] [role="progressbar"]')
    const dialog = bar?.closest('[role="dialog"]')
    const step = dialog?.querySelector('p')?.textContent?.match(/\d+\s+of\s+\d+/i)?.[0]
    const loadingText = bar ? [bar.getAttribute('aria-label'), step].filter(Boolean).join(' ') : null

    return {
      cameraFraming : (window as any).__spireSageCameraFraming ?? null,
      loadingText,
      validationReady: Boolean((window as any).__spireSageLastZoneValidation),
      viewerError   : viewerError?.stack || viewerError?.message || null,
      zoneLoaded    : (window as any).gameController?.ZoneController?.zoneLoaded ?? false,
    }
  })

async function waitForRealZoneReadiness(page: Page) {
  const hardTimeoutMs = 360000
  const idleTimeoutMs = 90000
  const startedAt = Date.now()
  let latestSnapshot = await readSageReadiness(page)
  let lastProgressAt = startedAt
  let previousSnapshot = latestSnapshot

  while (Date.now() - startedAt < hardTimeoutMs) {
    latestSnapshot = await readSageReadiness(page)
    if (latestSnapshot.viewerError) throw new Error(latestSnapshot.viewerError)
    if (
      latestSnapshot.zoneLoaded &&
      latestSnapshot.validationReady &&
      latestSnapshot.cameraFraming
    ) {
      return latestSnapshot
    }

    if (
      latestSnapshot.loadingText !== previousSnapshot.loadingText ||
      latestSnapshot.zoneLoaded !== previousSnapshot.zoneLoaded ||
      latestSnapshot.validationReady !== previousSnapshot.validationReady ||
      Boolean(latestSnapshot.cameraFraming) !== Boolean(previousSnapshot.cameraFraming)
    ) {
      previousSnapshot = latestSnapshot
      lastProgressAt = Date.now()
    }

    if (Date.now() - lastProgressAt >= idleTimeoutMs) {
      throw new Error(
        `Sage zone loading stalled for ${idleTimeoutMs}ms: ${JSON.stringify(latestSnapshot)}`
      )
    }

    await new Promise<void>((resolve) => setTimeout(resolve, 250))
  }

  throw new Error(
    `Sage zone loading exceeded ${hardTimeoutMs}ms: ${JSON.stringify(latestSnapshot)}`
  )
}

// Keep the move in flight through the click even when a slow frame lasts
// longer than the autosave delay. The earlier handler supplies the failure.
async function addWaypointDuringMove(page: Page, url: string, x: Locator, value: number, add: Locator) {
  let release!: () => void
  const clicked = new Promise<void>(resolve => { release = resolve })
  await page.route(url, async route => {
    await clicked
    return route.fallback()
  }, { times: 1 })
  try {
    await x.fill(String(value))
    await add.click()
    await expect(add).toBeDisabled()
  } finally {
    release()
  }
}

async function holdSpawnRecovery(page: Page, url: string) {
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  let reads = 0
  await page.route(url, async route => {
    expect(route.request().method()).toBe('GET')
    if (++reads === 1) return route.fulfill({ status: 503, json: { error: 'offline' } })
    await blocked
    await route.continue()
  }, { times: 2 })
  return { waitForRetry: () => expect.poll(() => reads).toBe(2), release }
}

async function selectSpawnFromScene(page: Page, spawnId: number) {
  await page.evaluate((id) => {
    const spawnController = (window as any).gameController?.SpawnController
    const visual = spawnController?.spawns?.[id]
    const pickedMesh = [
      visual?.rootNode,
      ...(visual?.rootNode?.getChildMeshes?.(false) ?? []),
    ].find((mesh) => Number(mesh?.metadata?.spawn?.id) === Number(id))
    if (!pickedMesh) {
      throw new Error(`No pickable scene mesh found for spawn ${id}`)
    }
    spawnController.sceneMouseDown({
      type    : 1,
      pickInfo: { hit: true, pickedMesh },
    })
  }, spawnId)
}

async function openSpawnDetails(page: Page) {
  await page.getByRole('complementary', { name: 'Spawn editor' })
    .getByRole('button', { name: 'Advanced ›', exact: true }).click()
}

async function selectAdvancedSpawn(page: Page, spawnId: number) {
  await selectSpawnFromScene(page, spawnId)
  await openSpawnDetails(page)
}

const readSpawnSceneState = (page: Page, spawnId: number) =>
  page.evaluate((id) => {
    const spawnController = (window as any).gameController?.SpawnController
    const visual = spawnController?.spawns?.[id]
    const root = visual?.rootNode
    const metadataReferences = [
      root,
      ...(root?.getChildMeshes?.(false) ?? []),
      visual?.instance,
      visual?.nameplateMesh,
    ].filter(Boolean).map((node) => ({
      id: node.metadata?.spawn?.id ?? null,
      x : node.metadata?.spawn?.x ?? null,
      y : node.metadata?.spawn?.y ?? null,
      z : node.metadata?.spawn?.z ?? null,
    }))

    return {
      controllerCount: Object.keys(spawnController?.spawns ?? {}).length,
      exists         : Boolean(visual && root && !root.isDisposed?.()),
      groundY        : visual?.getGroundReferenceWorldY?.() ?? null,
      metadataReferences,
      modelName      : visual?.modelName ?? null,
      position       : root
        ? { x: root.position.x, y: root.position.y, z: root.position.z }
        : null,
      selectedSpawnId: spawnController?.selectedSpawnId ?? null,
      spawnEntry     : visual?.spawnEntry
        ? {
          id          : visual.spawnEntry.id,
          spawnentries: visual.spawnEntry.spawnentries?.length ?? 0,
          x           : visual.spawnEntry.x,
          y           : visual.spawnEntry.y,
          z           : visual.spawnEntry.z,
        }
        : null,
      stats: (window as any).__spireSageSpawnStats ?? null,
    }
  }, spawnId)

async function expectPickedCoordinate(field: Locator, stored: number) {
  const displayed = String(Number(stored.toFixed(3)))
  await expect(field).toHaveValue(displayed)
  expect(await field.evaluate(input => input.scrollWidth <= input.clientWidth)).toBe(true)
  if (displayed !== String(stored)) {
    await expect(field).toHaveAttribute('title', String(stored))
  }
  await field.focus()
  await expect(field).toHaveValue(displayed)
  await field.blur()
  await expect(field).toHaveValue(displayed)
}

const readDoorSceneState = (page: Page, doorId?: number) =>
  page.evaluate((id) => {
    const controller = (window as any).gameController?.ZoneController
    const meshes = (controller?.doorNode?.getChildren?.() ?? [])
      .filter((mesh: any) => mesh?.dataReference)
    const mesh = id === undefined
      ? null
      : meshes.find((candidate: any) =>
        Number(candidate.dataReference?.id) === Number(id)
      )
    const world = mesh?.computeWorldMatrix(true).m
    return {
      worldPosition: world ? { x: world[12], y: world[13], z: world[14] } : null,
      worldRoll: world ? Math.atan2(world[1], world[5]) : null,
      worldForward: world ? { x: world[8], z: world[10] } : null,
      exists  : id === undefined ? undefined : Boolean(mesh && !mesh.isDisposed?.()),
      ids     : meshes.map((candidate: any) => candidate.dataReference?.id),
      position: mesh
        ? { x: mesh.position.x, y: mesh.position.y, z: mesh.position.z }
        : null,
      reference: mesh
        ? {
          heading: mesh.dataReference.heading,
          id     : mesh.dataReference.id,
          pos_x  : mesh.dataReference.pos_x,
          pos_y  : mesh.dataReference.pos_y,
          pos_z  : mesh.dataReference.pos_z,
          size   : mesh.dataReference.size,
        }
        : null,
      rotationYDegrees: mesh
        ? Math.round(mesh.rotation.y * (180 / Math.PI) * 1_000_000) / 1_000_000
        : null,
      scale           : mesh?.scaling?.y ?? null,
      sceneDoorCount  : meshes.length,
      stats           : (window as any).__spireSageDoorStats ?? null,
    }
  }, doorId)

// A hinge or the base of a prop can be several units from the center
// of the rendered model, especially after editing its size or heading.
async function placementView(page: Page, doorId?: number) {
  return page.evaluate(id => {
    const { ZoneController: zone, currentScene: scene, canvas } = (window as any).gameController
    const mesh = id === undefined
      ? scene.getMeshByName('location-object-preview')
      : zone.doorNode.getChildren().find((candidate: any) => candidate.dataReference?.id === id)
    const camera = scene.activeCamera
    const vector = camera.position.constructor
    const { min, max } = mesh.getHierarchyBoundingVectors(true)
    const center = vector.Center(min, max)
    camera.getViewMatrix(true)
    const projected = vector.TransformCoordinates(center, camera.getTransformationMatrix())
    const ray = camera.getForwardRay()
    center.subtractToRef(camera.position, ray.direction)
    const distance = ray.direction.length()
    ray.length = distance
    ray.direction.normalize()
    const hit = scene.pickWithRay(ray, (candidate: any) => zone.terrainMeshes.has(candidate))
    return {
      x: (projected.x + 1) * canvas.clientWidth / 2, y: projected.y,
      width: canvas.clientWidth, height: max.y - min.y, distance, blocked: hit.hit,
    }
  }, doorId)
}

// Draw calls alone don't prove that the frame reached the browser.
async function expectWarmPixels(page: Page, clip: { x: number, y: number, width: number, height: number }) {
  await expect.poll(async () => {
    const png = await page.screenshot({ clip })
    return page.evaluate(async encoded => {
      const img = new Image()
      img.src = 'data:image/png;base64,' + encoded
      await img.decode()
      const ctx = document.createElement('canvas').getContext('2d')!
      ctx.canvas.width = img.width
      ctx.canvas.height = img.height
      ctx.drawImage(img, 0, 0)
      const pixels = ctx.getImageData(0, 0, img.width, img.height).data
      let warm = 0
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] > 68 && pixels[i] > pixels[i + 2] + 15) warm++
      }
      return warm
    }, png.toString('base64'))
  }, { timeout: 10000 }).toBeGreaterThan(1200)
}

function trackGpuErrors(page: Page, errors: string[]) {
  page.on('console', msg => {
    if (/GPUValidationError|uncaptured error|destroyed texture/i.test(msg.text())) errors.push(msg.text())
  })
}

async function visibleTerrain(page: Page) {
  return page.evaluate(() => {
    const { ZoneController: zone, canvas } = (window as any).gameController
    const rect = canvas.getBoundingClientRect()
    for (const y of [0.6, 0.75, 0.9, 0.5, 0.3]) {
      for (const x of [0.42, 0.3, 0.55, 0.2]) {
        const clientX = Math.round(rect.left + rect.width * x)
        const clientY = Math.round(rect.top + rect.height * y)
        const point = zone.pickZonePoint({ clientX, clientY })
        if (point && document.elementFromPoint(clientX, clientY) === canvas) {
          return { clientX, clientY, x: point.z, y: point.x, z: point.y }
        }
      }
    }
    throw new Error('No visible terrain for placement')
  })
}

async function previewCacheFile(page: Page, root: string, ...parts: string[]) {
  const params = new URLSearchParams({ root, path: path.join(root, 'eqsage', ...parts) })
  const response = await page.request.get(`${previewBaseUrl}/api/v1/app/sage-fs/read-file?${params}`)
  expect(response.ok()).toBe(true)
  return response.headers()['x-sage-preview-missing'] ? null : response.body()
}

async function measureModelProjection(page: Page) {
  return page.evaluate(() => {
    const scene = (window as any).gameController.currentScene
    const camera = scene.activeCamera
    const viewport = camera.viewport.toGlobal(scene.getEngine().getRenderWidth(), scene.getEngine().getRenderHeight())
    const Vector = camera.position.constructor
    let low = Infinity
    let high = -Infinity
    for (const mesh of scene.meshes) {
      if (!mesh.isEnabled() || !mesh.isVisible || !mesh.visibility || !mesh.getTotalVertices()) continue
      const p = mesh.getPositionData(true, true)
      const world = mesh.computeWorldMatrix(true)
      for (let i = 0; i < p.length; i += 3) {
        const { y } = Vector.Project(new Vector(p[i], p[i + 1], p[i + 2]), world, scene.getTransformMatrix(), viewport)
        low = Math.min(low, y)
        high = Math.max(high, y)
      }
    }
    return { height: (high - low) / viewport.height, elevation: camera.position.y - camera.target.y }
  })
}

function jsonGlb(document: object) {
  const json = Buffer.from(JSON.stringify(document))
  const size = Math.ceil(json.length / 4) * 4
  const glb = Buffer.alloc(20 + size, 32)
  for (const [i, n] of [0x46546c67, 2, glb.length, size, 0x4e4f534a].entries()) glb.writeUInt32LE(n, 4 * i)
  json.copy(glb, 20)
  return glb
}

function inspectZoneGlb(bytes: Buffer) {
  expect(bytes.subarray(0, 4).toString()).toBe('glTF')
  expect(bytes.readUInt32LE(4)).toBe(2)
  expect(bytes.readUInt32LE(8)).toBe(bytes.length)
  const json = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString())
  expect(json.images.length).toBeGreaterThan(0)
  expect(json.images.every((image: any) => image.bufferView != null && !image.uri)).toBe(true)
  expect(JSON.stringify(json.nodes)).not.toMatch(/spawn[-_]|labelPlane|textPlane|waypoint|Sage Validation|door-/)
  // Repeated props share mesh data. Count each placement in the scene.
  const instances = json.nodes.filter((node: any) => node.mesh != null)
  const primitives = instances.flatMap((node: any) => json.meshes[node.mesh].primitives)
  expect(primitives.every((p: any) => (p.mode ?? 4) === 4)).toBe(true)
  // An unindexed triangle list stores three positions per face.
  const triangles = primitives.reduce((sum: number, p: any) =>
    sum + json.accessors[p.indices ?? p.attributes.POSITION].count / 3, 0)
  return { triangles, instances: instances.length, meshes: json.meshes.length }
}

async function enterZoneByName(page: Page, shortName: string, optionName: string) {
  const search = zoneSearch(page)
  await search.fill(shortName)
  await expect(gameEditor(page).getByRole('option', { name: optionName, exact: true })).toBeVisible()
  await search.press('Enter')
}

async function openBefallen(page: Page, { fromHome = false } = {}) {
  test.setTimeout(150000)
  const eqRoot = clientFixture
  test.skip(!fs.existsSync(path.join(eqRoot, 'eqsage', 'zones', 'befallen.glb')),
    'requires local Sage generated zone assets')
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.stack || error.message))
  if (fromHome) {
    // Follow the Vue router link. A direct load exercises beforeunload instead.
    await page.goto(previewBaseUrl + '/')
    await page.evaluate(root => localStorage.setItem('eqdir', root), eqRoot)
    await page.getByRole('link', { name: /\bGame Editor$/ }).click()
  } else {
    await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(eqRoot)}`)
  }
  // The exact short name goes straight to 3D. Keep the scene's Live stream
  // assertions independent of the separate feed opened by a zone map.
  await enterZoneByName(page, 'befallen', 'Befallen - befallen')
  await waitForRealZoneReadiness(page)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  page.setDefaultTimeout(10000)
  return errors
}

async function locationsPanel(page: Page, tab: string) {
  const base = previewBaseUrl + '/api/v1'
  const panel = page.getByRole('complementary', { name: 'Locations' })
  const open = () => chooseGameEditorMenuItem(page, 'Locations')
  const btn = (name: string) => panel.getByRole('button', { name, exact: true })
  const num = (name: string) => panel.getByRole('spinbutton', { name, exact: true })
  const list = panel.getByRole('combobox', { name: new RegExp('^' + tab + ' \\(') })
  const read = async (resource: string) => (await page.request.get(base + '/' + resource)).json()
  const remove = async () => {
    await btn('Delete').click()
    const deleted = page.waitForResponse(response =>
      response.request().method() === 'DELETE' && response.url().startsWith(base + '/'))
    await page.getByRole('dialog').getByRole('button', { name: /OK|Confirm/i }).click()
    expect((await deleted).ok()).toBe(true)
    // The confirmation dialog temporarily hides the whole drawer from role queries.
    await expect(list).toBeEnabled()
    await expect(btn('Delete')).toHaveCount(0)
  }
  const place = async () => {
    const hit = await visibleTerrain(page)
    await btn('Place').click()
    await page.mouse.click(hit.clientX, hit.clientY)
    await expect(btn('Move')).toBeEnabled()
    return hit
  }
  const markers = () => page.evaluate(() => {
    const gc = (window as any).gameController
    const scene = gc.currentScene
    return {
      meshes: scene.meshes.filter((m: any) => m.name.startsWith('location-')).map((m: any) => m.name).sort(),
      materials: scene.materials.filter((m: any) => m.name.startsWith('location-')).length,
      active: gc.ZoneController.pickingRaycast,
    }
  })
  const close = async () => {
    await btn('Close Locations').click()
    await expect(panel).toHaveCount(0)
    await expect.poll(markers).toEqual({ meshes: [], materials: 0, active: false })
  }
  await open()
  await btn(tab).click()
  await expect(list).toBeEnabled()
  return { base, panel, open, btn, num, list, read, place, remove, markers, close }
}

test.describe('Sage preview UI', () => {
  test.beforeEach(async () => {
    preview = createPreviewServer({ databaseBridge: null, isolatedCacheRoot: clientFixture })

    await new Promise<void>((resolve) => {
      preview.server.listen(0, '127.0.0.1', resolve)
    })

    const address = preview.server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind sage preview server')
    }

    previewBaseUrl = `http://127.0.0.1:${address.port}`
  })

  test.afterEach(async () => {
    await preview?.close()
  })

  test('a late dismissal of one notice cannot hide a new save warning', async ({ page }) => {
    await page.goto(previewBaseUrl + '/sage')
    await page.waitForFunction(() => typeof (window as any).__spireSageOpenAlert === 'function')
    const alert = page.locator('.sage-notice [role=alert]')
    await page.evaluate(() => (window as any).__spireSageOpenAlert('Saving a spawn', 'info'))
    await expect(alert).toHaveText('Saving a spawn')
    // Deliver a save warning in the same turn as the previous notice's close.
    await alert.getByRole('button', { name: 'Close' }).evaluate(button => {
      ;(window as any).__spireSageOpenAlert('Spawn changed on the server', 'warning')
      ;(button as HTMLElement).click()
    })
    await expect(alert).toHaveText('Spawn changed on the server')
    await expect(alert).toBeVisible()
    await alert.getByRole('button', { name: 'Close' }).click()
    await expect(alert).toHaveCount(0)
  })

  test('loads the Game Editor map without opening quests or a directory prompt', async ({ page }) => {
    await page.goto(`${previewBaseUrl}/sage`, { waitUntil: 'load' })

    await expect(gameEditor(page).getByRole('region', { name: 'Norrath' })).toBeVisible()
    await expect(zoneSearch(page)).toBeEditable()
    await expect(page.locator('iframe')).toHaveCount(0)
    await expect(page.locator('text=Unable to load Game Editor.')).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.locator('#renderCanvas')).toHaveCount(0)
  })

  test('world map city pins stay clear of the continent titles', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(previewBaseUrl + '/game-editor')
    const pins = gameEditor(page).locator('.atlas-pin')
    await expect(pins.first()).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: width * 5 / 8 })
      await expect.poll(() => pins.evaluateAll(markers => {
        const titles = Array.from(document.querySelectorAll('.atlas-continent'), title => title.getBoundingClientRect())
        if (titles.length !== 5 || markers.length < 5) return ['waiting for the world map']
        return markers.filter(marker => {
          const r = marker.getBoundingClientRect()
          return titles.some(t => r.left < t.right && r.right > t.left && r.top < t.bottom && r.bottom > t.top)
        }).map(marker => marker.getAttribute('aria-label'))
      })).toEqual([])
    }
  })

  test('world map keeps major cities selectable when eight other zones are occupied', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const zones = [17, 36, 68, 65, 59, 78, 110, 37].map(zone => ({ zone, version: 0, instance: 0, players: 2 }))
    await page.route('**/eqemuserver/live-positions?*', route =>
      route.fulfill({ json: new URL(route.request().url()).searchParams.get('action') === 'atlas'
        ? { status: 'enabled', zones } : { status: 'disabled' } }))
    await page.goto(previewBaseUrl + '/game-editor')
    const world = gameEditor(page).getByRole('region', { name: 'Norrath' })
    await expect(world.locator('.atlas-pin.populated')).toHaveCount(zones.length)
    for (const name of ['South Qeynos', 'The Greater Faydark', 'The City of Thurgadin']) {
      await expect(world.getByRole('button', { name, exact: true })).toBeInViewport()
    }
    await world.getByRole('button', { name: 'South Qeynos', exact: true }).click()
    await expect(gameEditor(page).getByRole('region', { name: 'South Qeynos map' })).toBeVisible()
  })

  test('Game Editor recovers once, then offers a fresh manual retry without losing the link', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    const revisions: string[] = []
    page.on('request', request => {
      const url = new URL(request.url())
      if (url.pathname === '/eqsage-embed/eqsage-embed.js') revisions.push(url.searchParams.get('v')!)
    })
    await page.route('**/eqsage-embed/eqsage-embed.js?*', async route => {
      await hold
      await route.abort()
    }, { times: 2 })
    const bar = page.getByRole('progressbar', { name: 'Opening Game Editor' })
    try {
      await page.goto(previewBaseUrl + '/sage?sageCacheBust=old&example=one%20two#saved', { waitUntil: 'domcontentloaded' })
      await expect(bar).toBeInViewport()
      expect(await bar.getAttribute('aria-valuenow')).toBeNull()
      expect(await bar.evaluate(el => getComputedStyle(el, '::before').animationName)).toBe('none')
    } finally {
      release()
    }
    const retry = page.getByRole('alert').getByRole('link', { name: 'Retry' })
    await expect(retry).toBeInViewport()
    await expect(bar).toHaveCount(0)
    expect(revisions).toHaveLength(2)
    const freshLink = new URL((await retry.getAttribute('href'))!, previewBaseUrl)
    expect(freshLink.searchParams.get('sageCacheBust')).not.toBe('old')
    expect(freshLink.searchParams.get('example')).toBe('one two')
    expect(freshLink.hash).toBe('#saved')
    await retry.click()
    await expect(gameEditor(page)).toBeVisible()
    await expect(retry).toHaveCount(0)
    expect(revisions).toHaveLength(3)
    expect(new Set(revisions).size).toBe(3)
  })

  for (const [asset, pattern] of [
    ['map module', '**/eqsage-embed/assets/zone-chooser-dialog-*.js'],
    ['stylesheet', '**/eqsage-embed/eqsage-embed.css?*'],
  ] as const) {
    test(`Game Editor recovers from a missing ${asset} without leaving a blank screen`, async ({ page }) => {
      const fail = (route: Route) => route.fulfill({ status: 404, body: '' })
      await page.route(pattern, fail)
      await page.goto(previewBaseUrl + '/game-editor')
      const retry = page.getByRole('alert').getByRole('link', { name: 'Retry' })
      await expect(retry).toBeInViewport()
      await expect(gameEditor(page)).toHaveCount(0)
      await page.unroute(pattern, fail)
      await retry.click()
      await expect(gameEditor(page).getByRole('region', { name: 'Norrath' })).toBeVisible()
      await expect(page.locator('#eqsage-embed-style')).toHaveCount(1)
    })
  }

  test('keeps the visible and accessible progress below 100 until the last spawn', async ({ page }) => {
    await page.goto(`${previewBaseUrl}/sage`)
    await page.waitForFunction(() => (window as any).GlobalStore?.actions)
    const bar = page.getByRole('progressbar', { name: 'Loading Spawns' })
    for (const [loaded, percent] of [[0, 0], [278, 50], [555, 99], [556, 100]]) {
      await page.evaluate(n => {
        const actions = (window as any).GlobalStore.actions
        actions.setLoadingTitle('Loading Spawns')
        actions.setLoadingText(`Loaded ${n} of 556 spawns`)
        actions.setLoading(true)
      }, loaded)
      await expect(bar).toHaveAttribute('aria-valuenow', String(percent))
      await expect(page.getByText(percent + '%', { exact: true })).toBeVisible()
    }
    await page.evaluate(() => (window as any).GlobalStore.actions.setLoadingText('Preparing geometry'))
    await expect(bar).not.toHaveAttribute('aria-valuenow')
    await expect(page.getByText('100%', { exact: true })).toHaveCount(0)
    await page.evaluate(() => (window as any).GlobalStore.actions.setLoading(false))
    await expect(bar).toHaveCount(0)
  })

  test('shows an in-page notice when the directory bridge is unavailable', async ({ page }) => {
    await page.route('**/api/v1/app/sage-fs/select-directory', route => route.abort())

    await page.goto(`${previewBaseUrl}/sage`, { waitUntil: 'load' })
    await expect.poll(() => page.evaluate(() => Boolean((window as any).electronAPI))).toBe(true)
    const selection = page.evaluate(() => (window as any).electronAPI.selectDirectory())

    const notice = page.getByRole('dialog', { name: 'EverQuest Directory' })
    await expect(notice).toBeVisible()
    await expect(notice).toContainText('local Spire filesystem bridge is unavailable')
    const closeButton = notice.getByRole('button', { name: 'Close' })
    await expect(closeButton).toBeFocused()
    await closeButton.click()
    await expect(selection).resolves.toBe('')
  })

  test('opening a zone map preserves existing files without a current cache marker', async ({ page }) => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'spire-sage-cache-'))
    try {
      await fs.promises.writeFile(path.join(root, 'eqclient.ini'), '')
      await fs.promises.writeFile(path.join(root, 'tutorial.s3d'), 'placeholder')
      const data = path.join(root, 'eqsage', 'data')
      await fs.promises.mkdir(data, { recursive: true })
      const writes: string[] = []
      page.on('request', request => {
        const url = new URL(request.url())
        if (/sage-fs\/(?:delete-|write-)/.test(url.pathname)) writes.push(url.pathname)
      })
      for (const version of [undefined, 1.99]) {
        await fs.promises.writeFile(path.join(data, 'objectPaths.json'), '{}')
        if (version) await fs.promises.writeFile(path.join(data, 'version.json'), JSON.stringify({ version }))
        await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(root))
        await zoneSearch(page).fill('befallen')
        await page.getByRole('option', { name: 'Befallen - befallen', exact: true }).click()
        await expect(gameEditor(page).getByRole('region', { name: 'Befallen map' })).toBeVisible()
        await expect(open3DButton(page)).toBeEnabled()
        expect(writes).toEqual([])
        expect((await previewCacheFile(page, root, 'data', 'objectPaths.json'))?.toString()).toBe('{}')
      }
    } finally {
      await page.goto('about:blank').catch(() => {})
      await fs.promises.rm(root, { recursive: true, force: true })
    }
  })

  test('confirming unlink forgets the client across reloads until a new choice', async ({ page }) => {
    const first = 'C:/ClientA'
    const next = 'C:/ClientB'
    const validated: string[] = []
    await page.route('**/api/v1/app/sage-fs/validate', route => {
      const { root } = route.request().postDataJSON()
      validated.push(root)
      return route.fulfill({ json: { root } })
    })
    await page.route('**/api/v1/app/sage-fs/select-directory', route => route.fulfill({ json: { root: next } }))
    await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(first) + '&other=1')
    const zone = zoneSearch(page)
    await expect(zone).toBeVisible()
    await chooseGameEditorMenuItem(page, 'Unlink EQ Directory')
    const prompt = page.getByRole('dialog', { name: 'Unlink EQ Directory' })
    await Promise.all([
      page.waitForEvent('load'),
      prompt.getByRole('button', { name: 'Unlink', exact: true }).click(),
    ])
    await expect(zone).toBeVisible()
    await openGameEditorMenu(page)
    await expect(gameEditor(page).getByRole('button', { name: 'Link EQ Directory', exact: true })).toBeVisible()
    expect(new URL(page.url()).search).toBe('?other=1')
    expect(await page.evaluate(() => localStorage.getItem('eqdir'))).toBe('')
    await page.reload()
    const select = await directoryPicker(page)
    expect(validated).toEqual([first])
    await select.click()
    await expect(zone).toBeVisible()
    await page.reload()
    await expect(zone).toBeVisible()
    await openGameEditorMenu(page)
    await expect(gameEditor(page).getByRole('button', { name: 'Unlink EQ Directory' })).toBeVisible()
    expect(validated).toEqual([first, next, next])
    expect(await page.evaluate(() => localStorage.getItem('eqdir'))).toBe(next)
  })

  test('returning after a completed visit validates the current client again', async ({ page }) => {
    const first = 'C:/ClientA'
    const second = 'C:/ClientB'
    const validated: string[] = []
    await page.route('**/api/v1/app/sage-fs/validate', route => {
      const { root } = route.request().postDataJSON()
      validated.push(root)
      return route.fulfill({ json: { root } })
    })
    await page.goto(previewBaseUrl + '/')
    const home = page.getByRole('link', { name: /\bGame Editor$/ })
    const zone = zoneSearch(page)
    for (const root of [first, second]) {
      // Another tab can choose a new installation between visits.
      await page.evaluate(value => localStorage.setItem('eqdir', value), root)
      await home.click()
      await expect(zone).toBeVisible()
      expect(await page.evaluate(() => (window as any).electronAPI.getActiveEqDirectory())).toBe(root)
      await page.goBack()
      await expect(home).toBeVisible()
    }
    expect(validated).toEqual([first, second])
  })

  test('a file drop cannot masquerade as a client or bypass directory validation', async ({ page }) => {
    await page.route('**/api/v1/app/sage-fs/validate', route => route.fulfill({ status: 400, json: {} }))
    await page.goto(previewBaseUrl + '/sage?sageEqDir=invalid')
    const select = await directoryPicker(page)
    await select.evaluate(button => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File(['ignored'], 'not-a-directory.txt'))
      button.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
    })
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(await page.evaluate(() => localStorage.getItem('eqdir'))).toBeNull()
    await expect(select).toBeVisible()
    await expect(zoneSearch(page)).toHaveCount(0)
    await page.getByRole('button', { name: 'Back to map', exact: true }).click()
    await expect(zoneSearch(page)).toBeVisible()
    await openGameEditorMenu(page)
    await expect(gameEditor(page).getByRole('button', { name: 'Link EQ Directory', exact: true })).toBeVisible()
  })

  test('leaving the directory picker closes its notice and ignores a late selection', async ({ page }) => {
    await page.goto(previewBaseUrl + '/')
    const home = page.getByRole('link', { name: /\bGame Editor$/ })
    await page.route('**/api/v1/app/sage-fs/validate', route => {
      const { root } = route.request().postDataJSON()
      return root === 'C:/Moved' ? route.fulfill({ status: 400, json: {} }) : route.fulfill({ json: { root } })
    })
    await page.evaluate(() => localStorage.setItem('eqdir', 'C:/Moved'))
    const picker = '**/api/v1/app/sage-fs/select-directory'
    await page.route(picker, route => route.fulfill({ status: 503, json: { error: 'Directory unavailable' } }))
    await home.click()
    const select = await directoryPicker(page)
    await select.click()
    const notice = page.getByRole('dialog', { name: 'EverQuest Directory' })
    await expect(notice).toBeVisible()
    await page.goBack()
    await expect(home).toBeVisible()
    await expect(notice).toHaveCount(0)
    await home.click()
    await directoryPicker(page)
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    await page.route(picker, async route => {
      await wait
      await route.fulfill({ json: { root: 'C:/LateChoice' } })
    })
    const requested = page.waitForRequest(picker)
    const choice = page.evaluate(() => (window as any).electronAPI.selectDirectory())
    try {
      await requested
      await page.goBack()
      await expect(home).toBeVisible()
    } finally {
      release()
    }
    await expect(choice).resolves.toBe('')
    expect(await page.evaluate(() => localStorage.getItem('eqdir'))).toBe('C:/Moved')
  })

  test('a slow first visit cannot replace the directory chosen on the next visit', async ({ page }) => {
    const first = 'C:/FirstClient'
    const second = 'C:/NextClient'
    await page.goto(previewBaseUrl + '/')
    const home = page.getByRole('link', { name: /\bGame Editor$/ })
    const validated: string[] = []
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    const validate = '**/api/v1/app/sage-fs/validate'
    await page.route(validate, async route => {
      const { root } = route.request().postDataJSON()
      validated.push(root)
      if (root === first) await wait
      await route.fulfill({ json: { root } })
    })
    const open = async (root: string) => {
      await page.evaluate(value => localStorage.setItem('eqdir', value), root)
      await home.click()
    }
    const response = page.waitForResponse(r => r.url().endsWith('/sage-fs/validate') &&
      r.request().postDataJSON().root === first)
    try {
      await open(first)
      await expect.poll(() => validated).toEqual([first])
      await page.goBack()
      await expect(home).toBeVisible()
      await open(second)
      await expect(zoneSearch(page)).toBeVisible()
    } finally {
      release()
    }
    await (await response).finished()
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(validated).toEqual([first, second])
    expect(await page.evaluate(() => localStorage.getItem('eqdir'))).toBe(second)
    expect(await page.evaluate(() => (window as any).electronAPI.getPath({}))).toBe(second)
  })

  test('a rejected client path never opens another installation from storage', async ({ page }) => {
    const rejected = 'C:/MissingClient'
    const saved = 'C:/SavedClient'
    const validated: string[] = []
    await page.addInitScript(root => localStorage.setItem('eqdir', root), saved)
    await page.route('**/api/v1/app/sage-fs/validate', route => {
      const { root } = route.request().postDataJSON()
      validated.push(root)
      return root === rejected
        ? route.fulfill({ status: 400, json: { error: 'Directory unavailable' } })
        : route.fulfill({ json: { root } })
    })
    await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(rejected))
    await expect(zoneSearch(page)).toBeEditable()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await directoryPicker(page)
    const back = page.getByRole('button', { name: 'Back to map', exact: true })
    await back.click()
    await chooseGameEditorMenuItem(page, 'Open Model Review')
    const picker = page.getByRole('dialog', { name: 'Game Editor', exact: true })
    await expect(picker.getByRole('button', { name: 'Select EQ Directory' })).toBeVisible()
    expect(new URL(page.url()).searchParams.get('sageModelReview')).toBe('1')
    await back.click()
    await expect(gameEditor(page).getByRole('region', { name: 'Norrath' })).toBeVisible()
    expect(new URL(page.url()).searchParams.has('sageModelReview')).toBe(false)
    expect(validated).toEqual([rejected])
    expect(await page.evaluate(() => (window as any).electronAPI.getActiveEqDirectory())).toBeNull()
    expect(await page.evaluate(() => localStorage.getItem('eqdir'))).toBe(saved)
  })

  test('validates the native directory selection and preserves it on cancel', async ({ page }) => {
    const selectedRoot = 'D:/EverQuest'
    const picker = '**/api/v1/app/sage-fs/select-directory'
    await page.goto(`${previewBaseUrl}/sage`, { waitUntil: 'load' })
    await expect.poll(() => page.evaluate(() => Boolean((window as any).electronAPI))).toBe(true)

    const validated: string[] = []
    await page.route('**/api/v1/app/sage-fs/validate', route => {
      validated.push(route.request().postDataJSON().root)
      return route.fulfill({ json: { root: selectedRoot } })
    })
    await page.route(picker, route => route.fulfill({ json: { root: selectedRoot } }))
    const selectDirectory = () => page.evaluate(() => (window as any).electronAPI.selectDirectory())
    await expect(selectDirectory()).resolves.toBe(selectedRoot)
    expect(await page.evaluate(() => localStorage.getItem('eqdir'))).toBe(selectedRoot)

    await page.route(picker, route => route.fulfill({ status: 204 }))
    await expect(selectDirectory()).resolves.toBe('')
    expect(validated).toEqual([selectedRoot])
    expect(await page.evaluate(() => localStorage.getItem('eqdir'))).toBe(selectedRoot)
  })

  test('opens the integrated zone editor canvas after directory and zone selection', async ({ page }) => {
    await seedEqDirectory(page)
    await page.goto(`${previewBaseUrl}/sage`, { waitUntil: 'load' })

    await expect(page.locator('iframe')).toHaveCount(0)
    await expect(page.locator('text=Unable to load Game Editor.')).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: 'DotNet Quests' })).toHaveCount(0)
    await expect(gameEditor(page)).toBeVisible()
    await openGameEditorMenu(page)
    await expect(page.getByRole('button', { name: 'Open Model Review' })).toBeVisible()

    // A saved label can be stale. Resolve the recent short name against the catalog.
    await zoneSearch(page).click()
    const zones = gameEditor(page).getByRole('listbox', { name: 'Zones' })
    const recent = zones.getByRole('option').first()
    await expect(recent).toHaveAccessibleName('EverQuest Tutorial - tutorial')
    await expect(zones.getByRole('button', { name: 'Remove EverQuest Tutorial from recent zones' })).toBeVisible()
    await recent.click()
    await expect(gameEditor(page).getByText('EverQuest Tutorial', { exact: true })).toBeVisible()
    await expect(page.locator('canvas#renderCanvas')).toHaveCount(0)
    await open3DButton(page).click()

    await expect(page.locator('canvas#renderCanvas')).toHaveCount(1)
    await expect(page.locator('iframe')).toHaveCount(0)
  })

  test('shows a linked directory on the map when the local Spire filesystem bridge validates it', async ({ page }) => {
    const eqRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'spire-sage-eq-'))

    try {
      await fs.promises.writeFile(path.join(eqRoot, 'eqgame.exe'), '')
      await fs.promises.writeFile(path.join(eqRoot, 'tutorial.s3d'), new Uint8Array([0, 1, 2, 3]))

      await page.goto(
        `${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(eqRoot)}&sageCacheBust=bridge-test`,
        { waitUntil: 'load' }
      )

      await expect(gameEditor(page)).toBeVisible()
      await openGameEditorMenu(page)
      await expect(gameEditor(page).getByRole('button', { name: 'Unlink EQ Directory' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Select EQ Directory' })).toHaveCount(0)
      expect(await page.evaluate(() => localStorage.getItem('eqdir'))).toBe(
        eqRoot.replace(/\\/g, '/')
      )
      expect(await page.evaluate(() => Boolean((window as any).electronFS))).toBe(true)
    } finally {
      await fs.promises.rm(eqRoot, { force: true, recursive: true })
    }
  })

  test('treats stale and temporarily locked cache deletes as idempotent', async ({ page }) => {
    const eqRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'spire-sage-eq-'))
    let deleteAttempts = 0
    let writeAttempts = 0
    let fallbackReadAttempts = 0

    try {
      await fs.promises.writeFile(path.join(eqRoot, 'eqgame.exe'), '')
      await fs.promises.writeFile(path.join(eqRoot, 'tutorial.s3d'), new Uint8Array([0, 1, 2, 3]))
      await page.route('**/api/v1/app/sage-fs/delete-file**', async route => {
        deleteAttempts += 1
        const locked = route.request().url().includes('locked-texture')
        await route.fulfill({
          status     : locked ? 500 : 422,
          contentType: 'application/json',
          body       : JSON.stringify({
            error: locked
              ? 'EPERM: operation not permitted'
              : 'Cache entry was already removed',
          }),
        })
      })
      await page.route('**/api/v1/app/sage-fs/write-file**', async route => {
        if (!route.request().url().includes('locked-texture')) {
          await route.continue()
          return
        }
        writeAttempts += 1
        await route.fulfill({
          status     : 500,
          contentType: 'application/json',
          body       : JSON.stringify({ error: 'EPERM: operation not permitted' }),
        })
      })
      await page.route('**/api/v1/app/sage-fs/read-file**', async route => {
        if (!route.request().url().includes('locked-texture')) {
          await route.continue()
          return
        }
        fallbackReadAttempts += 1
        await route.fulfill({
          status     : 200,
          contentType: 'application/octet-stream',
          body       : Buffer.from([1, 2, 3, 4]),
        })
      })

      await page.goto(
        `${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(eqRoot)}&sageCacheBust=delete-idempotency-test`,
        { waitUntil: 'load' }
      )
      await expect(gameEditor(page)).toBeVisible()

      await expect(
        page.evaluate(() =>
          (window as any).electronFS.deleteFile('eqsage/zones/stale-zone.glb')
        )
      ).resolves.toBeUndefined()
      await expect(
        page.evaluate(() =>
          (window as any).electronFS.deleteFile('eqsage/textures/locked-texture.png')
        )
      ).resolves.toBeUndefined()
      expect(deleteAttempts).toBe(4)
      await expect(
        page.evaluate(() =>
          (window as any).electronFS.writeFile(
            'eqsage/textures/locked-texture.png',
            new Uint8Array([5, 6, 7, 8])
          )
        )
      ).resolves.toBeUndefined()
      expect(writeAttempts).toBe(1)
      expect(fallbackReadAttempts).toBe(1)
    } finally {
      await fs.promises.rm(eqRoot, { force: true, recursive: true })
    }
  })

  test('embeds cached zone images once and picks up external changes on reopen', async ({ page }) => {
    test.skip(process.env.SAGE_PREVIEW_PLACEHOLDER_TEXTURES === '1' || process.env.SAGE_PREVIEW_FULL_TEXTURES === '0',
      'Placeholder mode bypasses cached zone textures')
    await withArchiveFixture(page, [], async root => {
      await fs.promises.writeFile(path.join(root, 'tutorial.s3d'), 'fixture')
      const zone = path.join(root, 'eqsage', 'zones', 'test.glb')
      const texture = path.join(root, 'eqsage', 'textures', 'wall.png')
      await fs.promises.mkdir(path.dirname(zone), { recursive: true })
      await fs.promises.mkdir(path.dirname(texture), { recursive: true })
      await fs.promises.writeFile(texture, 'disk pixels')
      const glb = jsonGlb({
        asset: { version: '2.0' },
        images: [{ name: 'Wall' }, { name: 'wall.png' }, { extras: { name: 'WALL' } }, { uri: 'wall.png' }],
      })
      await fs.promises.writeFile(zone, glb)
      const reopen = async () => {
        await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(root) + '&sageModelReview=1')
        await page.waitForFunction(() => (window as any).gameController?.rootFileSystemHandle)
      }
      const pixels = () => page.evaluate(async () => {
        const bytes = await (window as any).gameController.loadEQGltfFile('zones', 'test.glb')
        const length = new DataView(bytes).getUint32(12, true)
        const json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, length)))
        const view = json.bufferViews?.[0]
        return {
          count: json.bufferViews?.length,
          shared: json.images.every((i: any) => i.bufferView === 0 && !i.uri && i.mimeType === 'image/png'),
          data: view && Array.from(new Uint8Array(bytes, 28 + length + view.byteOffset, view.byteLength)),
        }
      })
      const file = texture.replace(/\\/g, '/')
      await reopen()
      expect(await pixels()).toEqual({ count: 1, shared: true, data: [...Buffer.from('disk pixels')] })
      await page.evaluate(file => (window as any).electronFS.writeFile(file, 'new pixels'), file)
      await reopen()
      expect(await pixels()).toEqual({ count: 1, shared: true, data: [...Buffer.from('new pixels')] })
      await page.evaluate(file => (window as any).electronFS.deleteFile(file), file)
      await reopen()
      const missing = await pixels()
      expect(missing).toMatchObject({ count: 1, shared: true })
      expect(missing.data?.slice(0, 4)).toEqual([137, 80, 78, 71])
      expect(await fs.promises.readFile(texture, 'utf8')).toBe('disk pixels')
    })
  })

  test('sends exact binary model slices and animation text through the file bridge', async ({ page }) => {
    await withArchiveFixture(page, [], async root => {
      await fs.promises.writeFile(path.join(root, 'tutorial.s3d'), new Uint8Array([1, 2, 3]))
      await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(root))
      await expect(gameEditor(page)).toBeVisible()
      const model = path.join(root, 'eqsage', 'models', 'sample.glb').replace(/\\/g, '/')
      const animations = path.join(root, 'eqsage', 'data', 'sample-animations.json').replace(/\\/g, '/')
      const upload = (file: string) => page.waitForRequest(request =>
        request.method() === 'POST' && new URL(request.url()).searchParams.get('path') === file)
      const size = 1024 * 1024 + 3
      const modelWrite = upload(model)
      const animationWrite = upload(animations)
      await page.evaluate(async ({ model, size, animations }) => {
        const bytes = new Uint8Array(size + 16).fill(255).subarray(8, 8 + size)
        for (let i = 0; i < size; i++) bytes[i] = i % 251
        await (window as any).electronFS.writeFile(model, bytes)
        await (window as any).electronFS.writeFile(animations, JSON.stringify({ name: 'é'.repeat(size) }))
      }, { model, size, animations })
      for (const request of await Promise.all([modelWrite, animationWrite])) {
        expect(request.headers()['content-type']).toBe('application/octet-stream')
      }
      const saved = await previewCacheFile(page, root, 'models', 'sample.glb')
      expect(saved?.length).toBe(size)
      expect(saved?.every((value, i) => value === i % 251)).toBe(true)
      const text = await previewCacheFile(page, root, 'data', 'sample-animations.json')
      expect(text?.toString()).toBe(JSON.stringify({ name: 'é'.repeat(size) }))
    })
  })

  for (const action of ['open', 'edit', 'escape', 'blur']) {
    test('waits for the zone catalog before treating a typed name as a custom file — ' + action, async ({ page }) => {
      await withArchiveFixture(page, [], async root => {
        await fs.promises.writeFile(path.join(root, 'tutorial.s3d'), 'placeholder')
        let release!: () => void
        const pending = new Promise<void>(resolve => { release = resolve })
        const catalog = (url: URL) => url.pathname === '/api/v1/zones'
        await page.route(catalog, async route => {
          await pending
          await route.continue()
        })
        const loaded = page.waitForResponse(response => catalog(new URL(response.url())))
        const atlas = gameEditor(page)
        const zone = zoneSearch(page)
        try {
          await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(root))
          await zone.fill('BEFALLEN')
          await zone.press('Enter')
          await expect(page.getByRole('progressbar', { name: 'Loading zones' })).toBeVisible()
          await expect(zone).toHaveAttribute('aria-busy', 'true')
          if (action === 'edit') await zone.fill('blackburrow')
          if (action === 'escape') await zone.press('Escape')
          if (action === 'blur') await zone.press('Tab')
          await expect(atlas).toBeVisible()
          await expect(open3DButton(page)).toHaveCount(0)
        } finally {
          release()
        }
        await loaded
        await expect(page.getByRole('progressbar', { name: 'Loading zones' })).toHaveCount(0)
        if (action === 'open') {
          await expect(atlas).toHaveCount(0)
          await expect.poll(() => page.evaluate(() =>
            JSON.parse(localStorage.getItem('recent-zones') || '[]')[0]
          )).toMatchObject({ short_name: 'befallen', zoneidnumber: 36 })
        } else {
          await expect(atlas).toBeVisible()
          await expect(open3DButton(page)).toHaveCount(0)
          if (action !== 'edit') await zone.fill('blackburrow')
          await page.getByRole('option', { name: 'Blackburrow - blackburrow', exact: true }).click()
          await expect(atlas.getByText('Blackburrow', { exact: true })).toBeVisible()
          await expect(open3DButton(page)).toBeEnabled()
        }
      })
    })
  }

  for (const method of ['button', 'keyboard']) {
    test('opens an unpinned zone version directly without a map by ' + method, async ({ page }) => {
      await startUnlinked(page)
      const zone = { id: 901, short_name: 'customruj', long_name: 'Rujarkian Hills', zoneidnumber: 61001,
        expansion: 6, version: 50, file_name: 'rujd' }
      const reads: string[] = []
      await page.route(url => url.pathname === '/api/v1/zones', route => route.fulfill({ json: [
        { ...zone, id: 900, version: 0 }, zone,
      ] }))
      await page.route('**/static/atlas/norrath.webp', route => route.abort())
      await page.route('**/assets/eq-maps/*.txt', route => {
        reads.push(route.request().url())
        return route.fulfill({ status: 404 })
      })
      if (method === 'button') await page.setViewportSize({ width: 320, height: 568 })
      await page.goto(previewBaseUrl + '/game-editor')
      const atlas = gameEditor(page)
      const search = zoneSearch(page)
      await expect(atlas.getByText('World illustration unavailable')).toBeAttached()
      await search.fill(method === 'button' ? '61001' : 'Rujarkian')
      const target = atlas.getByRole('button', { name: 'Open Rujarkian Hills - customruj [v50] in 3D' })
      await expect(target).toBeInViewport({ ratio: 1 })
      if (method === 'button') {
        await target.click()
      } else {
        await search.press('ArrowDown')
        await search.press('ArrowDown')
        await expect(atlas.getByRole('option', { selected: true })).toHaveAccessibleName('Rujarkian Hills - customruj [v50]')
        await search.press('Shift+Enter')
      }
      await expect(page.getByRole('button', { name: 'Select EQ Directory' })).toBeVisible()
      expect(reads).toEqual([])
      await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('recent-zones') || '[]')[0]))
        .toMatchObject(zone)
      await page.getByRole('button', { name: 'Back to map' }).click()
      await expect(atlas.getByRole('region', { name: 'Rujarkian Hills [v50] map' })).toBeVisible()
      await expect(open3DButton(page)).toBeEnabled()
    })
  }

  test('falls back to the bundled zone picker for an unusable server catalog', async ({ page }) => {
    await startUnlinked(page)
    await page.route(url => url.pathname === '/api/v1/zones', route => route.fulfill({ json: [null, { short_name: ' ' }] }))
    await page.goto(previewBaseUrl + '/game-editor')
    await zoneSearch(page).fill('befallen')
    const atlas = gameEditor(page)
    await expect(atlas.getByRole('option', { name: 'Befallen - befallen', exact: true })).toHaveText('Befallen (befallen)')
    await expect(atlas.getByRole('option', { name: 'Befallen - befallenb' })).toHaveText('Befallen (befallenb)')
    await atlas.getByRole('button', { name: 'Open Befallen - befallen in 3D' }).click()
    await expect(page.getByRole('button', { name: 'Select EQ Directory' })).toBeVisible()
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('recent-zones') || '[]')[0]))
      .toMatchObject({ short_name: 'befallen', zoneidnumber: 36 })
  })

  test('does not substitute a partial zone for a filtered name or another version for a zone ID', async ({ page }) => {
    await startUnlinked(page)
    await page.goto(previewBaseUrl + '/game-editor')
    const atlas = gameEditor(page)
    const search = zoneSearch(page)
    const filter = atlas.getByRole('combobox', { name: 'Expansion Filter' })
    await expect(search).toHaveAttribute('aria-busy', 'false')
    await filter.click()
    await atlas.getByRole('option', { name: 'Original', exact: true }).click()
    await search.fill('tutorial')
    await expect(atlas.getByRole('option', { name: / - tutoriala$/ })).toBeVisible()
    await search.press('Shift+Enter')
    await search.press('Enter')
    await expect(search).toHaveValue('tutorial')
    await expect(atlas.getByRole('region', { name: 'Norrath' })).toBeVisible()
    await filter.click()
    await atlas.getByRole('option', { name: 'All expansions' }).click()
    await search.fill('242')
    await expect(atlas.getByRole('option').first()).toHaveAccessibleName('The Spider Den - mirc')
    await search.press('Shift+Enter')
    await expect(page.getByRole('button', { name: 'Select EQ Directory' })).toBeVisible()
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('recent-zones') || '[]')[0]))
      .toMatchObject({ short_name: 'mirc', zoneidnumber: 242, version: 0 })
  })

  test('requires an explicit local file choice when both zone catalogs fail', async ({ page }) => {
    await startUnlinked(page)
    await page.route(url => url.pathname === '/api/v1/zones', route => route.fulfill({ json: [] }))
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    await page.route('**/static/zoneData.json*', async route => {
      await pending
      await route.fulfill({ status: 404 })
    })
    const search = zoneSearch(page)
    const atlas = gameEditor(page)
    try {
      await page.goto(previewBaseUrl + '/game-editor')
      await search.fill('customzone')
      await search.press('Enter')
      await expect(search).toHaveAttribute('aria-busy', 'true')
    } finally {
      release()
    }
    await expect(atlas.getByText('Zone catalog unavailable')).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await search.fill('../customzone')
    await search.press('ArrowUp')
    await expect(search).not.toHaveAttribute('aria-activedescendant')
    await expect(atlas.getByRole('button', { name: /in 3D$/ })).toHaveCount(0)
    await search.fill('CustomZone')
    await atlas.getByRole('button', { name: 'Open customzone in 3D' }).click()
    await expect(page.getByRole('button', { name: 'Select EQ Directory' })).toBeVisible()
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('recent-zones') || '[]'))).toEqual([])
  })

  test('recovers from missing client geometry and opens a custom server zone with no map or pin', async ({ page }) => {
    test.setTimeout(150000)
    await withArchiveFixture(page, ['befallen.s3d', 'befallen_obj.s3d'], async root => {
      const zone = { id: 911, zoneidnumber: 61011, long_name: 'New Befallen', short_name: 'copyzone',
        expansion: 0, version: 3, file_name: 'befallen' }
      await page.route(url => url.pathname === '/api/v1/zones', route => route.fulfill({ json: [
        { ...zone, id: 912, zoneidnumber: 61012, long_name: 'Missing', short_name: 'absentzone', file_name: '' }, zone,
      ] }))
      await page.route('**/assets/eq-maps/*.txt', route => route.fulfill({ status: 404 }))
      await page.goto(previewBaseUrl + '/game-editor?sageEqDir=' + encodeURIComponent(root))
      const atlas = gameEditor(page)
      await zoneSearch(page).fill('absentzone')
      await atlas.getByRole('button', { name: /Open Missing .* in 3D/ }).click()
      const error = page.getByRole('alert').filter({ hasText: 'absentzone.s3d' })
      await expect(error).toBeVisible({ timeout: 35000 })
      await error.getByRole('button', { name: 'Back to map' }).click()
      await expect(page.locator('canvas#renderCanvas')).toHaveCount(0)
      await zoneSearch(page).fill('copyzone')
      await atlas.getByRole('button', { name: 'Open New Befallen - copyzone [v3] in 3D' }).click()
      // The scene effect clears the last diagnostic when the next canvas mounts.
      await expect(page.locator('canvas#renderCanvas')).toHaveCount(1)
      await expect.poll(() => page.evaluate(() => (window as any).__spireSageViewerError)).toBeUndefined()
      await waitForRealZoneReadiness(page)
      expect(await page.evaluate(() => (window as any).__spireSageLastZoneValidation?.zone)).toBe('copyzone')
      expect(await page.evaluate(() => (window as any).gameController.ZoneController.scene
        .getMeshByName('zone').getTotalVertices())).toBeGreaterThan(0)
      await expect(page.getByRole('complementary', { name: 'Zone minimap' })).toBeVisible()
    })
  })

  test('keeps zone and expansion options clickable above the map', async ({ page }) => {
    const eqRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'spire-sage-eq-'))

    try {
      await fs.promises.writeFile(path.join(eqRoot, 'eqgame.exe'), '')
      await fs.promises.writeFile(path.join(eqRoot, 'tutorial.s3d'), new Uint8Array([0, 1, 2, 3]))

      await page.goto(
        `${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(eqRoot)}&sageCacheBust=popup-layer-test`,
        { waitUntil: 'load' }
      )

      await expect(gameEditor(page)).toBeVisible()

      const filter = gameEditor(page).getByRole('combobox', { name: 'Expansion Filter' })
      await filter.click()
      const originalExpansionOption = page.getByRole('option', { name: 'Original', exact: true })
      await expectElementTopmost(originalExpansionOption)
      await originalExpansionOption.click()
      await expect(originalExpansionOption).toHaveAttribute('aria-selected', 'true')
      await page.keyboard.press('Escape')
      await expect(filter).toHaveAttribute('aria-expanded', 'false')

      await zoneSearch(page).click()
      const blackburrowOption = page.getByRole('option', { name: 'Blackburrow - blackburrow', exact: true })
      await blackburrowOption.scrollIntoViewIfNeeded()
      await expectElementTopmost(blackburrowOption)
      await blackburrowOption.click()

      const plan = gameEditor(page).getByRole('region', { name: 'Blackburrow map' })
      await expect(plan).toBeVisible()
      await expect(open3DButton(page)).toBeEnabled()

      // A wider filter retains the plan. An incompatible one returns to Norrath.
      await filter.click()
      await originalExpansionOption.click()
      await expect(page.getByRole('option', { name: 'All expansions' })).toHaveAttribute('aria-selected', 'true')
      await page.keyboard.press('Escape')
      await expect(plan).toBeVisible()
      await expect(open3DButton(page)).toBeEnabled()
      await filter.click()
      await page.getByRole('option', { name: 'The Ruins of Kunark', exact: true }).click()
      await page.keyboard.press('Escape')
      await expect(gameEditor(page).getByRole('region', { name: 'Norrath' })).toBeVisible()
      await expect(plan).toHaveCount(0)
      await expect(zoneSearch(page)).toHaveValue('')
      await expect(open3DButton(page)).toHaveCount(0)
      await zoneSearch(page).fill('blackburrow')
      await expect(blackburrowOption).toHaveCount(0)
      await expect(gameEditor(page).getByRole('button', { name: /Blackburrow.*in 3D/ })).toHaveCount(0)
      await expect(gameEditor(page).getByText('No matching zones')).toBeVisible()
    } finally {
      await fs.promises.rm(eqRoot, { force: true, recursive: true })
    }
  })

  test('fits the Game Editor menu and keyboard links on narrow screens', async ({ page }) => {
    await seedEqDirectory(page)
    await page.goto(previewBaseUrl + '/sage')
    const atlas = gameEditor(page)
    const menu = atlas.getByRole('button', { name: 'Game Editor menu' })
    const about = atlas.getByRole('button', { name: 'About Game Editor' })
    const unlink = atlas.getByRole('button', { name: 'Unlink EQ Directory' })
    const review = atlas.getByRole('button', { name: 'Open Model Review' })
    await menu.click()
    for (const width of [320, 390, 520, 521, 768, 1024, 1280]) {
      await page.setViewportSize({ width, height: 720 })
      for (const action of [atlas, menu, zoneSearch(page), about, unlink, review,
        atlas.getByRole('link', { name: 'Spire home' }), atlas.locator('.spire-editor-name b')]) {
        await expect(action).toBeInViewport({ ratio: 1 })
      }
      const branding = await menu.locator('.spire-editor-name').evaluate(async name => {
        await document.fonts.ready
        const wordmark = name.querySelector('b')!
        const spire = wordmark.getBoundingClientRect()
        const game = name.querySelector('span')!.getBoundingClientRect()
        return {
          font: getComputedStyle(wordmark).fontFamily,
          separated: spire.right < game.left || spire.bottom < game.top,
        }
      })
      expect(branding.font).toMatch(/menuetto/i)
      expect(branding.separated).toBe(true)
    }
    await page.setViewportSize({ width: 320, height: 568 })
    await about.click()
    const info = page.getByRole('dialog', { name: 'About Game Editor' })
    await expect(info.getByRole('link')).toHaveCount(2)
    const repo = info.getByRole('link', { name: 'Spire GitHub' })
    const maps = info.getByRole('link', { name: 'EQ Advanced Maps' })
    await expect(repo).toHaveAttribute('href', 'https://github.com/Valorith/spire')
    await expect(maps).toHaveAttribute('href', 'https://eqmap.vercel.app')
    const done = info.getByRole('button', { name: 'Done' })
    await expect(done).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(repo).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(maps).toBeFocused()
    await done.click()
    await expect(info).not.toBeVisible()
    await menu.click()
    await unlink.click()
    const confirm = page.getByRole('dialog', { name: 'Unlink EQ Directory' })
    await confirm.getByRole('button', { name: 'Cancel' }).click()
    await expect(confirm).not.toBeVisible()
    await page.setViewportSize({ width: 568, height: 280 })
    await menu.click()
    await review.scrollIntoViewIfNeeded()
    await expect(review).toBeInViewport({ ratio: 1 })
    await expectElementTopmost(review)
    await about.scrollIntoViewIfNeeded()
    await expectElementTopmost(about)
  })

  test('keeps unlink confirmation clickable above the map', async ({ page }) => {
    const eqRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'spire-sage-eq-'))

    try {
      await fs.promises.writeFile(path.join(eqRoot, 'eqgame.exe'), '')
      await fs.promises.writeFile(path.join(eqRoot, 'tutorial.s3d'), new Uint8Array([0, 1, 2, 3]))

      await page.goto(
        `${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(eqRoot)}&sageCacheBust=confirm-layer-test`,
        { waitUntil: 'load' }
      )

      await expect(gameEditor(page)).toBeVisible()
      await chooseGameEditorMenuItem(page, 'Unlink EQ Directory')

      const confirmDialog = page.getByRole('dialog', { name: 'Unlink EQ Directory' })
      await expect(confirmDialog).toBeVisible()
      const cancelButton = confirmDialog.getByRole('button', { name: 'Cancel' })
      await expectElementTopmost(cancelButton)
      await cancelButton.click()
      await expect(confirmDialog).not.toBeVisible()
      await expect(gameEditor(page)).toBeVisible()
      await openGameEditorMenu(page)
      await expect(gameEditor(page).getByRole('button', { name: 'Unlink EQ Directory' })).toBeVisible()
    } finally {
      await fs.promises.rm(eqRoot, { force: true, recursive: true })
    }
  })

  test('exercises the standalone model review lifecycle with stable runtime resources', async ({ page }) => {
    test.setTimeout(240000)
    const eqRoot = clientFixture
    test.skip(
      !fs.existsSync(path.join(eqRoot, 'eqsage', 'models', 'hum.glb')),
      'requires local Sage generated character assets'
    )

    const screenshotDirectory = path.resolve('output', 'playwright', 'model-viewer')
    await fs.promises.mkdir(screenshotDirectory, { recursive: true })
    const pageErrors: string[] = []
    const modelReviewErrors: string[] = []
    const failedModelRequests: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    page.on('console', (message) => {
      if (
        message.type() === 'error' &&
        message.text().includes('[SageModelReview]')
      ) {
        modelReviewErrors.push(message.text())
      }
    })
    page.on('response', (response) => {
      if (
        response.status() >= 400 &&
        /\/eqsage\/models\/(hum|qcf)(?:\d+)?\.glb(?:\?|$)/i.test(response.url())
      ) {
        failedModelRequests.push(`${response.status()} ${response.url()}`)
      }
    })

    await page.setViewportSize({ width: 1600, height: 1000 })

    await page.goto(
      `${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(eqRoot)}&sageModelReview=1&sageModel=hum&sageCacheBust=model-review-lifecycle-test`,
      { waitUntil: 'load' }
    )

    await expect(page.getByRole('main', { name: 'Game Editor Model Review' })).toBeVisible()
    await expect(page.locator('canvas#modelReviewCanvas')).toHaveCount(1)

    const waitForReady = async (
      model: string,
      view?: string,
      faceFocus?: boolean
    ) => {
      await expect.poll(() => page.evaluate(() => {
        const review = (window as any).__spireSageModelReview
        return review && {
          animationPass  : review.diagnostics?.animationPass ?? false,
          appearancePass : review.diagnostics?.appearance?.invariantPass ?? false,
          faceFocus      : review.faceFocus,
          model           : review.model,
          orientationPass: review.diagnostics?.orientationPass ?? false,
          ready           : review.ready,
          view            : review.view,
        }
      }), { timeout: 120000 }).toMatchObject({
        animationPass  : true,
        appearancePass : true,
        model,
        orientationPass: true,
        ready           : true,
        ...(view ? { view } : {}),
        ...(typeof faceFocus === 'boolean' ? { faceFocus } : {}),
      })
    }

    const expectModelFramedInVisibleStage = async (
      usesAnimationEnvelope: boolean,
      faceFocus = false
    ) => {
      await expect.poll(() => page.evaluate(() => {
        const review = (window as any).__spireSageModelReview
        const camera = (window as any).gameController?.CameraController?.camera
        const canvas = document.querySelector<HTMLCanvasElement>('#modelReviewCanvas')
        const rail = document.querySelector<HTMLElement>('.model-review-rail')
        const inspector = document.querySelector<HTMLElement>('.model-review-inspector')
        const toolbar = document.querySelector<HTMLElement>('.model-review-toolbar')
        if (!review?.framing || !camera?.viewport || !canvas || !rail || !inspector || !toolbar) {
          return null
        }
        const canvasRect = canvas.getBoundingClientRect()
        const railRect = rail.getBoundingClientRect()
        const inspectorRect = inspector.getBoundingClientRect()
        const toolbarRect = toolbar.getBoundingClientRect()
        const viewport = camera.viewport
        return {
          actual: {
            bottom: canvasRect.height * (1 - viewport.y),
            left: canvasRect.width * viewport.x,
            right: canvasRect.width * (viewport.x + viewport.width),
            top: canvasRect.height * (1 - viewport.y - viewport.height),
          },
          expected: {
            bottom: canvasRect.height,
            left: railRect.right - canvasRect.left,
            right: inspectorRect.left - canvasRect.left,
            top: toolbarRect.bottom - canvasRect.top,
          },
          framingDistance: review.framing.distance,
          cameraDistance: camera.radius,
          faceFocus: review.framing.faceFocus,
          usesAnimationEnvelope: review.framing.usesAnimationEnvelope,
        }
      }), { timeout: 15000 }).toEqual(expect.objectContaining({
        actual: expect.objectContaining({
          bottom: expect.any(Number),
          left: expect.any(Number),
          right: expect.any(Number),
          top: expect.any(Number),
        }),
        expected: expect.objectContaining({
          bottom: expect.any(Number),
          left: expect.any(Number),
          right: expect.any(Number),
          top: expect.any(Number),
        }),
        framingDistance: expect.any(Number),
        cameraDistance: expect.any(Number),
        faceFocus,
        usesAnimationEnvelope,
      }))

      const framing = await page.evaluate(() => {
        const review = (window as any).__spireSageModelReview
        const camera = (window as any).gameController.CameraController.camera
        const canvas = document.querySelector<HTMLCanvasElement>('#modelReviewCanvas')!
        const rail = document.querySelector<HTMLElement>('.model-review-rail')!
        const inspector = document.querySelector<HTMLElement>('.model-review-inspector')!
        const toolbar = document.querySelector<HTMLElement>('.model-review-toolbar')!
        const canvasRect = canvas.getBoundingClientRect()
        const viewport = camera.viewport
        return {
          actual: {
            bottom: canvasRect.height * (1 - viewport.y),
            left: canvasRect.width * viewport.x,
            right: canvasRect.width * (viewport.x + viewport.width),
            top: canvasRect.height * (1 - viewport.y - viewport.height),
          },
          expected: {
            bottom: canvasRect.height,
            left: rail.getBoundingClientRect().right - canvasRect.left,
            right: inspector.getBoundingClientRect().left - canvasRect.left,
            top: toolbar.getBoundingClientRect().bottom - canvasRect.top,
          },
          framingDistance: review.framing.distance,
          cameraDistance: camera.radius,
          faceFocus: review.framing.faceFocus,
          usesAnimationEnvelope: review.framing.usesAnimationEnvelope,
        }
      })
      for (const edge of ['bottom', 'left', 'right', 'top'] as const) {
        expect(framing.actual[edge]).toBeCloseTo(framing.expected[edge], 1)
      }
      expect(framing.framingDistance).toBeGreaterThan(0)
      expect(framing.cameraDistance).toBeCloseTo(framing.framingDistance, 4)
      expect(framing.faceFocus).toBe(faceFocus)
      expect(framing.usesAnimationEnvelope).toBe(usesAnimationEnvelope)
    }

    const selectReviewedModel = async (query: string, buttonName: string, model: string) => {
      await page.getByRole('textbox', { name: 'Search models' }).fill(query)
      await page.getByRole('button', { name: buttonName, exact: true }).click()
      await waitForReady(model)
    }

    await waitForReady('hum', 'front', false)
    await expectModelFramedInVisibleStage(true, false)

    await expect(page.getByText('Resolved asset').locator('..')).toContainText('HUM')
    await expect(page.locator('.model-review-count span').first()).toContainText(/\d+ models/)
    await expect(page.locator('.model-review-badge.is-pass')).toHaveCount(3)
    // Model Review must retain every source clip even when the crowd
    // renderer only clones an idle animation for the same model.
    const hum = await fs.promises.readFile(path.join(eqRoot, 'eqsage', 'models', 'hum.glb'))
    const humDocument = JSON.parse(hum.toString('utf8', 20, 20 + hum.readUInt32LE(12)))
    const sourceClips = humDocument.animations.map((clip: { name?: string }) =>
      (clip.name ?? '').replace(/^Clone of /, '') || 'Pose')
    expect(sourceClips.length).toBeGreaterThan(1)
    const options = await page.getByLabel('Clip').locator('option').allTextContents()
    expect(options).toEqual(expect.arrayContaining(sourceClips))
    expect(await page.evaluate(() => {
      const scene = (window as any).gameController?.currentScene
      const enabledLights = (scene?.lights ?? []).filter((light: any) =>
        light?.isEnabled?.() !== false
      )
      return {
        environmentIntensity: scene?.environmentIntensity,
        environmentTexture  : scene?.environmentTexture ?? null,
        glowEnabled         : (() => {
          const glowLayer = (window as any).gameController?.ZoneController?.glowLayer
          return typeof glowLayer?.isEnabled === 'function'
            ? glowLayer.isEnabled()
            : glowLayer?.isEnabled ?? glowLayer?._isEnabled
        })(),
        lightIntensities    : enabledLights.map((light: any) => light.intensity),
      }
    })).toEqual({
      environmentIntensity: 0,
      environmentTexture  : null,
      glowEnabled         : false,
      lightIntensities    : [0.85],
    })

    await page.screenshot({
      path    : path.join(screenshotDirectory, '01-hum-front-overview.png'),
      fullPage: false,
    })

    const fullModelDistance = await page.evaluate(() => (
      (window as any).__spireSageModelReview?.framing?.distance
    ))
    const faceFocusButton = page.getByRole('button', { name: 'Face focus' })
    await expect(faceFocusButton).toHaveAttribute('aria-pressed', 'false')
    await page.keyboard.press('c')
    await waitForReady('hum', 'front', true)
    await expectModelFramedInVisibleStage(true, true)
    await expect(faceFocusButton).toHaveAttribute('aria-pressed', 'true')
    expect(new URL(page.url()).searchParams.get('sageModelView')).toBe('front')
    expect(new URL(page.url()).searchParams.get('sageModelFaceFocus')).toBe('1')
    expect(await page.evaluate(() => (
      (window as any).__spireSageModelReview?.framing?.distance
    ))).toBeLessThan(fullModelDistance)

    await page.locator('[title="Side view (S)"]').click()
    await waitForReady('hum', 'side', true)
    await page.locator('[title="Front view (F)"]').click()
    await waitForReady('hum', 'front', true)

    await page.getByLabel('Face').selectOption('3')
    await expect.poll(() => new URL(page.url()).searchParams.get('sageModelFace')).toBe('3')
    await waitForReady('hum', 'front', true)
    await page.getByLabel('Body').selectOption('2')
    await expect.poll(() => new URL(page.url()).searchParams.get('sageModelTexture')).toBe('2')
    await waitForReady('hum', 'front', true)
    await page.getByLabel('Helm').selectOption('1')
    await expect.poll(() => new URL(page.url()).searchParams.get('sageModelHelm')).toBe('1')
    await waitForReady('hum', 'front', true)

    const clipOptions = await page.getByLabel('Clip').locator('option').evaluateAll((options) =>
      options.map((option) => ({
        label: option.textContent?.trim() ?? '',
        value: (option as HTMLOptionElement).value,
      }))
    )
    expect(clipOptions.length).toBeGreaterThan(1)
    await page.getByLabel('Clip').selectOption(clipOptions[1].value)
    const playButton = page.getByRole('button', { name: /animation/ })
    if (await playButton.getAttribute('aria-label') === 'Play animation') {
      await playButton.click()
    }
    await expect(playButton).toHaveAttribute('aria-label', 'Pause animation')
    const animationFrame = page.getByLabel('Animation frame')
    const frameRange = await animationFrame.evaluate((element) => ({
      max: Number((element as HTMLInputElement).max),
      min: Number((element as HTMLInputElement).min),
    }))
    expect(frameRange.max).toBeGreaterThan(frameRange.min)
    const targetFrame = frameRange.min + (frameRange.max - frameRange.min) / 2
    await animationFrame.fill(String(targetFrame))
    await expect(playButton).toHaveAttribute('aria-label', 'Play animation')
    await expect(page.locator('.model-review-playback output')).toContainText(
      String(Math.round(targetFrame))
    )

    const reviewNote = 'E2E: inspect face 3, body 2, helm 1 with face focus'
    await page.getByLabel('Review response').selectOption('other')
    await page.getByRole('textbox', { name: 'Other review details' }).fill(reviewNote)
    const reviewedVariantUrl = page.url()
    await page.getByRole('button', { name: 'Flag issue' }).click()
    await expect(page.locator('.model-review-count span').nth(1)).toContainText('1 reviewed')
    // Saving advances the queue. Reopen the exact face, body and helm.
    await expect.poll(() => new URL(page.url()).searchParams.get('sageModel')).not.toBe('hum')
    await page.goto(reviewedVariantUrl, { waitUntil: 'load' })
    await waitForReady('hum', 'front', true)
    await expect(page.getByLabel('Review response')).toHaveValue('other')

    await page.screenshot({
      path    : path.join(screenshotDirectory, '02-hum-face-focus-variant-flagged.png'),
      fullPage: false,
    })

    await page.reload({ waitUntil: 'load' })
    await waitForReady('hum', 'front', true)
    await expect(page.getByRole('textbox', { name: 'Other review details' })).toHaveValue(reviewNote)
    await expect(page.getByRole('button', { name: 'Flag issue' })).toHaveClass(/is-issue/)
    expect(new URL(page.url()).searchParams.get('sageModelFace')).toBe('3')
    expect(new URL(page.url()).searchParams.get('sageModelTexture')).toBe('2')
    expect(new URL(page.url()).searchParams.get('sageModelHelm')).toBe('1')
    expect(new URL(page.url()).searchParams.get('sageModelFaceFocus')).toBe('1')

    await faceFocusButton.click()
    await waitForReady('hum', 'front', false)
    await expect(faceFocusButton).toHaveAttribute('aria-pressed', 'false')
    expect(new URL(page.url()).searchParams.get('sageModelFaceFocus')).toBe('0')

    await page.getByRole('button', { name: 'Issues', exact: true }).click()
    await expect(page.locator('[data-review-model="hum"]')).toHaveCount(1)
    await page.getByRole('button', { name: 'Unreviewed', exact: true }).click()
    await expect(page.locator('[data-review-model="hum"]')).toHaveCount(0)
    await page.getByRole('button', { name: 'All', exact: true }).click()

    await page.getByRole('textbox', { name: 'Search models' }).fill('')
    const initialModel = await page.evaluate(() => (window as any).__spireSageModelReview?.model)
    await page.getByRole('button', { name: 'Next model' }).click()
    await expect.poll(() => page.evaluate(() => (
      (window as any).__spireSageModelReview?.ready === true
        ? (window as any).__spireSageModelReview?.model
        : null
    )), { timeout: 120000 }).not.toBe(initialModel)
    const canvas = page.locator('canvas#modelReviewCanvas')
    await canvas.click()
    await expect(canvas).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await waitForReady(initialModel)

    const readReviewResources = () => page.evaluate(() => {
      const scene = (window as any).gameController?.currentScene
      return {
        animationGroups: scene?.animationGroups?.length ?? 0,
        materials      : scene?.materials?.length ?? 0,
        meshes         : scene?.meshes?.length ?? 0,
        skeletons      : scene?.skeletons?.length ?? 0,
        textures       : scene?.textures?.length ?? 0,
        transformNodes : scene?.transformNodes?.length ?? 0,
      }
    })

    await selectReviewedModel('qcf', 'QCF Human', 'qcf')
    await expect.poll(() => page.evaluate(() => (
      (window as any).__spireSageModelReview?.diagnostics?.compactNativeArmNeutralized ?? false
    ))).toBe(true)
    await page.locator('[title="Rear view (R)"]').click()
    await waitForReady('qcf', 'back')
    await expectModelFramedInVisibleStage(false, false)

    await page.screenshot({
      path    : path.join(screenshotDirectory, '03-qcf-rear-compact-rig.png'),
      fullPage: false,
    })

    const settledResources = await readReviewResources()
    for (let iteration = 0; iteration < 4; iteration++) {
      await selectReviewedModel('hum', 'HUM Human', 'hum')
      await selectReviewedModel('qcf', 'QCF Human', 'qcf')
    }
    const repeatedResources = await readReviewResources()
    expect(repeatedResources).toEqual(settledResources)

    await page.goto(
      `${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(eqRoot)}&sageModelReview=1&sageModel=hum&sageModelView=head&sageCacheBust=model-review-legacy-head-link`,
      { waitUntil: 'load' }
    )
    await waitForReady('hum', 'front', true)
    expect(new URL(page.url()).searchParams.get('sageModelView')).toBe('front')
    expect(new URL(page.url()).searchParams.get('sageModelFaceFocus')).toBe('1')

    await page.goto(
      `${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(eqRoot)}&sageModelReview=1&sageModel=not-a-model&sageCacheBust=model-review-invalid-deep-link`,
      { waitUntil: 'load' }
    )
    await expect.poll(() => page.evaluate(() => (
      (window as any).__spireSageModelReview?.ready === true
        ? (window as any).__spireSageModelReview?.model
        : null
    )), { timeout: 120000 }).not.toBe('not-a-model')

    expect(pageErrors).toEqual([])
    expect(modelReviewErrors).toEqual([])
    expect(failedModelRequests).toEqual([])
  })

  test('keeps filtered model navigation and camera controls usable on narrow screens', async ({ page }) => {
    test.setTimeout(120000)
    test.skip(!fs.existsSync(path.join(clientFixture, 'eqsage', 'models', 'hum.glb')),
      'requires local Sage generated character assets')
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(clientFixture)}&sageModelReview=1&sageModel=hum`)
    const next = page.getByRole('button', { name: 'Next model' })
    const search = page.getByRole('textbox', { name: 'Search models' })
    const nav = page.locator('.model-review-navigation')
    await expect.poll(() => page.evaluate(() => (window as any).__spireSageModelReview?.ready),
      { timeout: 90000 }).toBe(true)
    await expect(page.getByRole('button', { name: 'Looks good' })).toBeInViewport({ ratio: 1 })
    await page.setViewportSize({ width: 1280, height: 720 })
    await expect(page.getByRole('button', { name: 'Flag issue' })).toBeInViewport({ ratio: 1 })
    await search.fill('no-such-model')
    await expect(next).toBeDisabled()
    await expect(nav).not.toContainText('/ 0')
    await search.fill('dwarf')
    const first = await page.locator('[data-review-model]').first().getAttribute('data-review-model')
    await expect(nav).not.toContainText(' / ')
    await next.click()
    await expect(page.locator('[data-review-model][aria-current="true"]')).toHaveAttribute('data-review-model', first!)
    await page.waitForFunction(model => {
      const review = (window as any).__spireSageModelReview
      return review?.ready && review.model === model
    }, first)
    await expect(nav).toContainText('1 / ')
    await page.keyboard.press('Control+c')
    await expect(page.getByRole('button', { name: /Face focus/ })).toHaveAttribute('aria-pressed', 'false')
    for (const width of [1280, 1024, 780, 390]) {
      await page.setViewportSize({ width, height: 680 })
      const toolbar = page.locator('.model-review-toolbar')
      await expect.poll(() => toolbar.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
      for (const view of ['Side', 'Rear', 'Front']) {
        const control = page.getByRole('button', { name: view, exact: true })
        await control.click({ timeout: 4000 })
        await expect(control).toHaveAttribute('aria-pressed', 'true')
      }
      if (width < 990) {
        for (const panel of ['Models', 'Review']) {
          await page.getByRole('button', { name: panel, exact: true }).click()
          await expect.poll(() => page.evaluate(() => {
            const stage = (window as any).__spireSageModelReview.framing.stage
            const rect = document.querySelector('aside.is-open')!.getBoundingClientRect()
            return stage.width > 150 && stage.height > 150 && (
              stage.left + stage.width <= rect.left + 1 ||
              stage.left >= rect.right - 1 ||
              stage.top + stage.height <= rect.top + 1
            )
          })).toBe(true)
          await page.keyboard.press('Escape')
        }
      }
    }
    await page.getByRole('button', { name: 'Models', exact: true }).click()
    await expect(search).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(search).toBeHidden()
    await page.getByRole('button', { name: 'Review', exact: true }).click()
    await expect(page.getByLabel('Review response')).toBeVisible()
  })

  test('keeps the chosen clip and paused frame when comparing faces, bodies and helms', async ({ page }) => {
    test.setTimeout(120000)
    await withArchiveFixture(page, ['globalikf_chr.s3d', 'globalikm_chr.s3d', 'global_chr.s3d'], async root => {
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      await page.addInitScript(webgpu => {
        localStorage.setItem('eqsage-embed-options', JSON.stringify({ webgpu }))
      }, Boolean(webgpuChannel))
      await page.goto(previewBaseUrl + '/sage?sageModelReview=1&sageModel=ikf&sageEqDir=' + encodeURIComponent(root))
      const ready = async (model: string, face: number, texture: number, helmTexture: number) => {
        await expect.poll(() => page.evaluate(() => {
          const review = (window as any).__spireSageModelReview
          return review?.ready && { model: review.model, ...review.selection }
        }), { timeout: 30000 }).toEqual({ model, face, texture, helmTexture })
      }
      await ready('ikf', 0, 0, 0)
      const clip = page.getByLabel('Clip', { exact: true })
      const frame = page.getByRole('slider', { name: 'Animation frame' })
      const play = page.getByRole('button', { name: 'Play animation', exact: true })
      await clip.selectOption({ label: 'c02' })
      const chosen = await clip.inputValue()
      await frame.fill('14.7')
      const expectPose = async () => {
        await expect(clip).toHaveValue(chosen)
        await expect(play).toBeEnabled()
        await expect(frame).toHaveValue('14.7')
        const pose = await page.evaluate(name => {
          const groups = (window as any).gameController.currentScene.animationGroups
          const group = groups.find((g: any) => g.name === name && g.isStarted)
          return { playing: group?.isPlaying, frame: group?.animatables[0]?.masterFrame }
        }, chosen)
        expect(pose.playing).toBe(false)
        expect(pose.frame).toBeCloseTo(14.7, 1)
      }
      await expectPose()
      await page.getByRole('combobox', { name: 'Face', exact: true }).selectOption('4')
      await ready('ikf', 4, 0, 0)
      await expectPose()
      await page.getByRole('combobox', { name: 'Body', exact: true }).selectOption('3')
      await ready('ikf', 4, 3, 0)
      await expectPose()
      await page.getByRole('combobox', { name: 'Helm', exact: true }).selectOption('2')
      await ready('ikf', 4, 3, 2)
      await expectPose()
      await play.click()
      await page.getByRole('combobox', { name: 'Body', exact: true }).selectOption('1')
      await ready('ikf', 4, 1, 2)
      await expect(clip).toHaveValue(chosen)
      await expect(page.getByRole('button', { name: 'Pause animation' })).toBeVisible()
      await page.getByRole('button', { name: 'IKM Iksar', exact: true }).click()
      await ready('ikm', 0, 0, 0)
      await expect(clip).not.toHaveValue(chosen)
      expect(errors).toEqual([])
    })
  })

  test('renders the EQG Animated Armor skins with distinct color data and geometry', async ({ page }) => {
    test.setTimeout(180000)
    test.skip(!fs.existsSync(path.join(clientFixture, 'aam.eqg')),
      'requires the local Animated Armor EQG archive')
    await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(clientFixture)}&sageModelReview=1&sageModel=aam`)
    await expect(page.getByRole('combobox', { name: 'Face', exact: true })).toBeDisabled({ timeout: 30000 })
    await expect(page.getByRole('combobox', { name: 'Helm', exact: true })).toBeDisabled()
    const sample = async (skin: number) => {
      if (skin) await page.getByRole('combobox', { name: 'Body', exact: true }).selectOption(String(skin), { timeout: 5000 })
      await expect.poll(() => page.evaluate(() => {
        const review = (window as any).__spireSageModelReview
        return review?.ready && review.selection.texture
      }), { timeout: 120000 }).toBe(skin)
      return page.evaluate(async () => {
        const scene = (window as any).gameController.currentScene
        const mesh = scene.meshes.find((mesh: any) => mesh.babylonSpawn && mesh.material?.albedoTexture)
        const color = await mesh.material.albedoTexture.readPixels()
        const normal = await mesh.material.bumpTexture.readPixels()
        const totals = [0, 0, 0]
        for (let i = 0; i < color.length; i += 4) {
          for (let channel = 0; channel < 3; channel++) totals[channel] += color[i + channel]
        }
        return {
          rgb: totals.map(total => Math.round(4 * total / color.length)),
          normalBlue: normal[2],
          vertices: mesh.getTotalVertices(),
        }
      })
    }
    const skins = []
    for (const index of [0, 1, 2, 3, 4]) {
      const skin = await sample(index)
      expect(Math.max(...skin.rgb)).toBeGreaterThan(15)
      expect(skin.normalBlue).toBeGreaterThan(100)
      skins.push(skin)
    }
    expect(new Set(skins.map(skin => String(skin.rgb))).size).toBe(5)
    expect(skins[0].vertices).not.toBe(skins[1].vertices)
    expect(await sample(1)).toEqual(skins[1])
  })

  test('lists archive skins beyond the NPC catalog and converts only selected Alaran meshes', async ({ page }) => {
    test.setTimeout(240000)
    test.skip(!fs.existsSync(path.join(clientFixture, 'ala.eqg')), 'requires the Alaran archive')
    const writes: string[] = []
    page.on('request', request => {
      const file = new URL(request.url()).searchParams.get('path')?.split('/').pop()
      if (request.method() === 'POST' && file && /^ala\d*\.glb$/i.test(file)) writes.push(file)
    })
    await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(clientFixture)}&sageModelReview=1&sageModel=ala`)
    const body = page.getByRole('combobox', { name: 'Body', exact: true })
    const check = async (index: number, asset: string) => {
      // Inspect the first ready frame, before a later paint can hide a
      // still-compiling material.
      const frame = await page.waitForFunction(index => {
        const review = (window as any).__spireSageModelReview
        if (!review?.ready || review.selection.texture !== index) return false
        const scene = (window as any).gameController.currentScene
        const meshes = scene.meshes.filter((m: any) =>
          m.isEnabled() && m.isVisible && m.visibility && m.getTotalVertices())
        return { visible: meshes.length > 0, ready: meshes.every((m: any) => m.isReady(true)) }
      }, index, { timeout: 120000 })
      expect(await frame.jsonValue()).toEqual({ visible: true, ready: true })
      await frame.dispose()
      await expect(page.locator('.model-review-facts dd').first()).toHaveText(asset.toUpperCase())
      await expect(body).toHaveValue(String(index))
      await expect(body.locator('option')).toHaveCount(25)
      expect(writes.filter(file => file !== 'ala.glb' && file !== 'ala24.glb')).toEqual([])
    }
    await check(0, 'ala')
    expect(writes).not.toContain('ala24.glb')
    await body.selectOption('24')
    await check(24, 'ala24')
    const count = writes.length
    await body.selectOption('0')
    await check(0, 'ala')
    await body.selectOption('24')
    await check(24, 'ala24')
    expect(writes).toHaveLength(count)
  })

  test('lists the actual relics and shows them through the case glass', async ({ page }) => {
    test.setTimeout(120000)
    await withArchiveFixture(page, ['i29.eqg'], async root => {
      await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(root)}&sageModelReview=1&sageModel=i29`)
      await page.waitForFunction(() => (window as any).__spireSageModelReview?.ready)
      const helm = page.getByRole('combobox', { name: 'Helm', exact: true })
      await expect(helm.locator('option')).toHaveCount(8)
      await expect(page.getByRole('combobox', { name: 'Body', exact: true })).toBeDisabled()
      await helm.selectOption('6')
      await page.waitForFunction(() => {
        const review = (window as any).__spireSageModelReview
        return review?.ready && review.selection.helmTexture === 6 && review.diagnostics?.pass
      })
      const rendered = await page.evaluate(() => {
        const meshes = (window as any).gameController.currentScene.meshes
          .filter((m: any) => m.isEnabled() && m.isVisible && m.visibility)
        const glass = meshes.find((m: any) => m.material?.name === 'god_relics_glass')?.material
        return {
          additive: glass?.alphaMode === 1 && glass.needAlphaBlending(),
          vertices: meshes.reduce((sum: number, mesh: any) => sum + mesh.getTotalVertices(), 0),
        }
      })
      expect(rendered).toEqual({ additive: true, vertices: (244 + 857) * 3 })
      await page.getByRole('textbox', { name: 'Search models' }).fill('i29')
      await expect(page.locator('.model-review-count span').first()).toHaveText('1 model')
      await expect(page.getByRole('button', { name: 'Previous model' })).toBeDisabled()
      await expect(page.getByRole('button', { name: 'Next model' })).toBeDisabled()
      await page.getByRole('button', { name: 'I29 Relic Case' }).click()
      await page.keyboard.press('ArrowRight')
      await expect(helm).toHaveValue('6')
    })
  })

  test('shows the I30 water column instead of the 12-triangle placement box', async ({ page }) => {
    test.setTimeout(120000)
    await withArchiveFixture(page, ['i30.eqg'], async root => {
      await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(root)}&sageModelReview=1&sageModel=i30`)
      await page.waitForFunction(() => (window as any).__spireSageModelReview?.ready)
      const triangles = await page.evaluate(() => (window as any).gameController.currentScene.meshes
        .filter((mesh: any) => mesh.isEnabled() && mesh.isVisible && mesh.visibility)
        .reduce((total: number, mesh: any) => total + mesh.getTotalIndices() / 3, 0))
      expect(triangles).toBe(1024)
    })
  })

  test('switches complete Coldain and dragon egg bodies missing from the layout table', async ({ page }) => {
    test.setTimeout(120000)
    await withArchiveFixture(page, ['cdm.eqg', 'dre.eqg'], async root => {
      const body = page.getByRole('combobox', { name: 'Body', exact: true })
      for (const [model, counts] of [['cdm', [2454, 2496, 2098, 1824]], ['dre', [896, 576]]] as const) {
        await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(root)}&sageModelReview=1&sageModel=${model}`)
        await page.waitForFunction(() => (window as any).__spireSageModelReview?.ready)
        const skins = model === 'cdm' ? [0, 1, 2, 3] : [0, 6]
        for (const [i, index] of skins.entries()) {
          if (index) await body.selectOption(String(index), { timeout: 5000 })
          await page.waitForFunction(index => {
            const review = (window as any).__spireSageModelReview
            return review?.ready && review.selection.texture === index && review.diagnostics?.pass
          }, index)
          const asset = index ? model + String(index).padStart(2, '0') : model
          await expect(page.locator('.model-review-facts dd').first()).toHaveText(asset.toUpperCase())
          const vertices = await page.evaluate(() => (window as any).gameController.currentScene.meshes
            .filter((m: any) => m.isEnabled() && m.isVisible && m.visibility)
            .reduce((sum: number, mesh: any) => sum + mesh.getTotalVertices(), 0))
          expect(vertices).toBe(counts[i] * 3)
        }
      }
    })
  })

  test('shows classic robes with their own heads, skin and motion and restores the base character', async ({ page }) => {
    test.setTimeout(240000)
    test.skip(!['global_chr.s3d', 'globalhum_chr.s3d'].every(file => fs.existsSync(path.join(clientFixture, file))),
      'requires the classic and dedicated character archives')
    await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(clientFixture)}&sageModelReview=1&sageModel=hum`)
    const body = page.getByRole('combobox', { name: 'Body', exact: true })
    const sample = async (model: string, texture: number, face = 0) => {
      await page.waitForFunction(({ model, texture, face }) => {
        const review = (window as any).__spireSageModelReview
        return review?.ready && review.model === model && review.selection.texture === texture &&
          review.selection.face === face
      }, { model, texture, face }, { timeout: 120000 })
      await expect(body).toHaveValue(String(texture))
      return page.evaluate(() => {
        const scene = (window as any).gameController.currentScene
        const meshes = scene.meshes.filter((mesh: any) => mesh.isEnabled() && mesh.isVisible && mesh.visibility)
        const spawn = meshes.find((mesh: any) => mesh.babylonSpawn)?.babylonSpawn
        const widths = Object.fromEntries(meshes.flatMap((mesh: any) => mesh.material?.subMaterials ?? mesh.material ?? [])
          .map((material: any) => [material.name.toLowerCase(), material.getActiveTextures()[0]?.getSize().width]))
        return {
          model: spawn.resolvedModelAsset,
          head: spawn.secondaryHeadAsset,
          animated: (window as any).__spireSageModelReview.diagnostics.animationPass,
          widths,
        }
      })
    }
    const original = await sample('hum', 0)
    expect(original.model).toBe('hum')
    await body.selectOption('10')
    const robed = await sample('hum', 10)
    expect(robed).toMatchObject({ model: 'hum01', head: 'humhe00', animated: true })
    expect(robed.widths.humhe0001).toBeGreaterThan(8)
    expect(robed.widths.humhn0001).toBeGreaterThan(8)
    expect(robed.widths.clk0401).toBeGreaterThan(8)
    await body.selectOption('16')
    await page.getByRole('combobox', { name: 'Face', exact: true }).selectOption('4')
    const alternate = await sample('hum', 16, 4)
    expect(alternate.widths.humhe0041).toBeGreaterThan(8)
    expect(alternate.widths.clk1001).toBeGreaterThan(8)
    await page.getByRole('combobox', { name: 'Face', exact: true }).selectOption('0')
    await body.selectOption('0')
    expect(await sample('hum', 0)).toEqual(original)
    await page.evaluate(() => (window as any).__spireSageModelReview.runQaStep({
      model: 'erm', texture: 10, helmTexture: 0, face: 0, view: 'front',
    }))
    expect(await sample('erm', 10)).toMatchObject({ model: 'erm01', head: 'ermhe00', animated: true })
    await body.selectOption('0')
    await sample('erm', 0)
    const legs = await page.evaluate(() => {
      const scene = (window as any).gameController.currentScene
      const meshes = scene.meshes.filter((mesh: any) => mesh.isEnabled() && mesh.isVisible && mesh.visibility)
      let longestEdge = 0
      for (const mesh of meshes.filter((mesh: any) => /^ermlg/i.test(mesh.material?.name))) {
        const positions = mesh.getPositionData(true, true)
        const indices = mesh.getIndices()
        for (let i = 0; i < indices.length; i += 3) {
          for (let j = 0; j < 3; j++) {
            const a = indices[i + j] * 3
            const b = indices[i + (j + 1) % 3] * 3
            longestEdge = Math.max(longestEdge, Math.hypot(
              positions[a] - positions[b], positions[a + 1] - positions[b + 1], positions[a + 2] - positions[b + 2]))
          }
        }
      }
      const eyeMeshes = meshes.filter((mesh: any) => /^chr_eye/i.test(mesh.material?.name))
      return {
        longestEdge,
        eyes: eyeMeshes.map((mesh: any) => mesh.getTotalVertices()),
        vertices: meshes.reduce((count: number, mesh: any) => count + mesh.getTotalVertices(), 0),
      }
    })
    expect(legs.eyes).toEqual([90, 90])
    expect(legs.vertices).toBe(5022 + 180)
    expect(legs.longestEdge).toBeGreaterThan(0)
    expect(legs.longestEdge).toBeLessThan(2)
  })

  test('renders complete multi-part actors, spectral clothing, props and small animals', async ({ page }) => {
    test.setTimeout(300000)
    test.skip(!['hohonora', 'brl', 'airplane', 'thurgadinb2', 'cobaltscar', 'sif', 'dawnshroud', 'global6', 'cabeast']
      .every(name => fs.existsSync(path.join(clientFixture, name + '_chr.s3d'))), 'requires the local WLD character set')
    await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(clientFixture)}&sageModelReview=1&sageModel=bkn`)
    const sample = async (model: string, helmTexture = 0, view = 'front') => {
      const selection = { model, helmTexture, texture: 0, face: 0, view }
      if (model !== 'bkn') {
        expect(await page.evaluate(s => (window as any).__spireSageModelReview.runQaStep(s), selection)).toBeTruthy()
      }
      await page.waitForFunction(s => {
        const r = (window as any).__spireSageModelReview
        return r?.ready && r.model === s.model && r.selection.helmTexture === s.helmTexture && r.view === s.view
      }, selection, { timeout: 90000 })
      return page.evaluate(async () => {
        const scene = (window as any).gameController.currentScene
        const meshes = scene.meshes.filter((m: any) => m.isEnabled() && m.isVisible && m.visibility && m.getTotalVertices())
        const spawn = scene.meshes.find((m: any) => m.babylonSpawn)?.babylonSpawn
        const materials = meshes.flatMap((m: any) => m.material?.subMaterials ?? m.material ?? [])
        const chest = materials.find((m: any) => m.name === 'GALCH0002')
        const pixels = await chest?.albedoTexture?.readPixels()
        return {
          model: spawn.resolvedModelAsset,
          head: spawn.secondaryHeadAsset,
          guide: spawn.effectGuide,
          materials: materials.map((m: any) => m.name),
          vertices: meshes.reduce((sum: number, m: any) => sum + m.getTotalVertices(), 0),
          chestAlpha: pixels?.[3],
        }
      })
    }
    const knight = await sample('bkn')
    expect(knight.vertices).toBe(10065)
    expect(knight.materials).toEqual(expect.arrayContaining(['BKNCH0001', 'CHR_EYE001', 'BKNLG0002']))
    expect(await sample('brl')).toMatchObject({ model: 'brl', vertices: 2592 })
    for (const helm of [0, 1]) {
      const pixie = await sample('pif', helm)
      expect(pixie.materials).toEqual(expect.arrayContaining(['PIFHE0002', 'PIFUA0002', 'PIFFT0002']))
      expect(pixie.vertices).toBe(1494)
    }
    const king = await sample('cok')
    expect(king.materials).toEqual(expect.arrayContaining(['CONCRN0001', 'CONFT0002']))
    expect(await sample('otm')).toMatchObject({ model: 'otm', head: 'otmhe00', vertices: 5334 })
    const spiritSarnak = await sample('ssn')
    expect(spiritSarnak.vertices).toBe(9222)
    expect(spiritSarnak.materials).toContain('SSNCH0003')
    expect(await sample('fro')).toMatchObject({ model: 'fro', head: 'frohe00' })
    expect(await sample('gal')).toMatchObject({ vertices: 6516, chestAlpha: 255 })
    const spirit = await sample('sif')
    expect(spirit.model).toBe('sif01')
    expect(spirit.materials).toContain('SLK0401')
    expect(await sample('tpn')).toMatchObject({ guide: true, materials: ['effect-guide'] })
    await sample('fis', 0, 'side')
    const fish = await measureModelProjection(page)
    expect(fish.height).toBeGreaterThan(0.08)
    expect(fish.height).toBeLessThan(0.95)
  })

  test('converts the invisible Plane of Fire effect only once and shows its editor guide', async ({ page }) => {
    test.setTimeout(120000)
    await withArchiveFixture(page, ['pofire_chr.s3d'], async root => {
      const exports: string[] = []
      page.on('request', request => {
        const file = new URL(request.url()).searchParams.get('path')?.split('/').pop()
        if (request.method() === 'POST' && file === 'gsf.glb') exports.push(file)
      })
      await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(root)}&sageModelReview=1&sageModel=gsf`)
      await page.waitForFunction(() => (window as any).__spireSageModelReview?.ready)
      const result = await page.evaluate(() => {
        const { diagnostics } = (window as any).__spireSageModelReview
        return { kind: diagnostics.resolutionKind, pass: diagnostics.pass }
      })
      expect(result).toEqual({ kind: 'editor-guide', pass: true })
      expect(exports).toEqual(['gsf.glb'])
    })
  })

  test('uses the crystal reflection map and its intensity without changing other models', async ({ page }) => {
    test.setTimeout(120000)
    await withArchiveFixture(page, ['i14.eqg', 'gnl.eqg'], async root => {
      await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(root)}&sageModelReview=1&sageModel=i14`)
      await page.waitForFunction(() => (window as any).__spireSageModelReview?.ready)
      const material = (name: string) => page.evaluate(async name => {
        const scene = (window as any).gameController.currentScene
        const mesh = scene.meshes.find((m: any) => m.isEnabled() && m.isVisible && m.material?.name === name)
        const mat = mesh.material
        const map = mat.reflectionTexture
        const pixels = await map?.readPixels()
        return {
          reflection: !!map,
          sceneIntensity: scene.environmentIntensity,
          intensity: mat.environmentIntensity,
          roughness: mat.roughness,
          width: map?.getSize().width,
          highlights: pixels?.some((channel: number, i: number) => i % 4 !== 3 && channel > 200),
        }
      }, name)
      expect(await material('crystal')).toMatchObject({
        reflection: true, sceneIntensity: 1, intensity: 2, roughness: 0.25, width: 128, highlights: true,
      })
      for (const [model, texture] of [['gnl', 0], ['i14', 3]] as const) {
        const selection = { model, texture }
        expect(await page.evaluate(s => (window as any).__spireSageModelReview.runQaStep(s), selection)).toBeTruthy()
        await page.waitForFunction(s => {
          const r = (window as any).__spireSageModelReview
          return r?.ready && r.model === s.model && r.selection.texture === s.texture && r.diagnostics?.pass
        }, selection)
        if (model === 'gnl') expect(await material('GNL_m00')).toMatchObject({ reflection: false, sceneIntensity: 0 })
        else expect(await material('crystal')).toMatchObject({ reflection: true, intensity: 2, highlights: true })
      }
    })
  })

  test('changes the rendered gnoll skin even with an unused leading material', async ({ page }) => {
    test.setTimeout(120000)
    await withArchiveFixture(page, ['gnl.eqg'], async root => {
      await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(root)}&sageModelReview=1&sageModel=gnl`)
      await page.waitForFunction(() => (window as any).__spireSageModelReview?.ready)
      const totals = new Set<number>()
      for (const texture of [0, 1, 2, 3, 4]) {
        expect(await page.evaluate(texture =>
          (window as any).__spireSageModelReview.runQaStep({ model: 'gnl', texture }), texture)).toBeTruthy()
        await page.waitForFunction(texture => {
          const r = (window as any).__spireSageModelReview
          return r?.ready && r.model === 'gnl' && r.selection.texture === texture && r.diagnostics?.pass
        }, texture)
        totals.add(await page.evaluate(async () => {
          const scene = (window as any).gameController.currentScene
          const body = scene.meshes.find((mesh: any) =>
            mesh.isEnabled() && mesh.isVisible && mesh.material?.name === 'GNL_m00')
          const pixels = await body.material.albedoTexture.readPixels()
          let sum = 0
          for (let i = 0; i < pixels.length; i += 4) sum += pixels[i] + pixels[i + 1] + pixels[i + 2]
          return sum
        }))
      }
      expect(totals.size).toBe(5)
    })
  })

  test('frames a flat shadow above the horizon from every review angle', async ({ page }) => {
    test.setTimeout(120000)
    await withArchiveFixture(page, ['luc.eqg'], async root => {
      await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(root)}&sageModelReview=1&sageModel=luc`)
      await page.waitForFunction(() => (window as any).__spireSageModelReview?.ready)
      for (const view of ['front', 'side', 'back']) {
        const selection = { model: 'luc', texture: 3, view }
        expect(await page.evaluate(s => (window as any).__spireSageModelReview.runQaStep(s), selection)).toBeTruthy()
        await page.waitForFunction(s => {
          const r = (window as any).__spireSageModelReview
          return r?.ready && r.model === s.model && r.selection.texture === s.texture && r.view === s.view
        }, selection)
        const rendered = await measureModelProjection(page)
        expect(rendered.height).toBeGreaterThan(0.25)
        expect(rendered.height).toBeLessThan(1)
        expect(rendered.elevation).toBeGreaterThan(0)
      }
    })
  })

  test('applies EQG skin colors to split heads and loads the ghost outfit before its texture donor', async ({ page }) => {
    test.setTimeout(180000)
    await withArchiveFixture(page, ['alg.eqg', 'ala.eqg', 'unm.eqg'], async root => {
      await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(root)}&sageModelReview=1&sageModel=alg`)
      await page.waitForFunction(() => (window as any).__spireSageModelReview?.ready)
      const sample = async (model: string, texture: number) => {
        const selection = { model, texture, helmTexture: 0, face: 0, view: 'side' }
        expect(await page.evaluate(s => (window as any).__spireSageModelReview.runQaStep(s), selection)).toBeTruthy()
        await page.waitForFunction(s => {
          const r = (window as any).__spireSageModelReview
          return r?.ready && r.model === s.model && r.selection.texture === s.texture && r.diagnostics?.pass
        }, selection, { timeout: 60000 })
      }
      await sample('alg', 1)
      expect(await page.evaluate(() =>
        (window as any).gameController.SpawnController.getMissingModelTextures('alg01.glb'))).toEqual([])
      expect(await previewCacheFile(page, root, 'textures', 'c_ala_bd_s24_n.png')).toBeTruthy()
      expect(await previewCacheFile(page, root, 'models', 'ala.glb')).toBeNull()

      const coat = async (skin: number) => {
        await sample('unm', skin)
        const colors = await page.evaluate(async () => {
          const scene = (window as any).gameController.currentScene
          const parts = scene.meshes.filter((mesh: any) => mesh.isEnabled() && mesh.isVisible &&
            mesh.material?.name === 'UNM_body')
          return Promise.all(parts.map(async (mesh: any) => {
            const pixels = await mesh.material.albedoTexture.readPixels()
            let sum = 0
            for (let i = 0; i < pixels.length; i += 4) sum += pixels[i] + pixels[i + 1] + pixels[i + 2]
            return sum
          }))
        })
        expect(colors).toHaveLength(2)
        expect(colors[0]).toBe(colors[1])
        return colors[0]
      }
      const white = await coat(0)
      expect(await coat(2)).toBeLessThan(white)
      expect(await coat(0)).toBe(white)
    })
  })

  test('keeps the correct animations, cutout depth and artwork after other archives are opened', async ({ page }) => {
    test.setTimeout(210000)
    const archives = ['globalelm_chr.s3d', 'global_chr.s3d', 'beholder_chr.s3d', 'cdm.eqg', 'b09.eqg',
      'mansion.eqg', 'eastkarana_chr.s3d', 'global6_chr.s3d', 'eastwastes_chr.s3d',
      'acrylia_chr.s3d', 'acrylia_chr2.s3d', 'kael_chr.s3d', 'befallen_chr.s3d']
    await withArchiveFixture(page, archives, async root => {
      const donorWrites: string[] = []
      page.on('request', request => {
        const file = new URL(request.url()).searchParams.get('path')
        if (request.method() === 'POST' && file?.endsWith('elm-animations.json')) donorWrites.push(file)
      })
      await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(root)}&sageModelReview=1&sageModel=elm`)
      await page.waitForFunction(() => (window as any).__spireSageModelReview?.ready, null, { timeout: 60000 })
      expect(donorWrites).toEqual([])
      const load = async (model: string, asset = model) => {
        const selection = { model, helmTexture: 0, texture: 0, face: 0, view: 'front' }
        expect(await page.evaluate(s => (window as any).__spireSageModelReview.runQaStep(s), selection)).toBeTruthy()
        await page.waitForFunction(name => {
          const review = (window as any).__spireSageModelReview
          return review?.ready && review.model === name && review.diagnostics?.pass
        }, model, { timeout: 60000 })
        const bytes = await previewCacheFile(page, root, 'models', asset + '.glb')
        expect(bytes, model).toBeTruthy()
        return JSON.parse(bytes!.subarray(20, 20 + bytes!.readUInt32LE(12)).toString())
      }
      // The beggar needs the classic ELM tracks even after opening the newer rig.
      const beggar = await load('bgm')
      const policy = beggar.nodes.find((node: any) => node.extras?.spireCharacterSource).extras
      expect(policy.spireAnimationExactBoneCoverage).toBe(1)
      expect(beggar.animations.map((a: any) => a.name)).toEqual(expect.arrayContaining(['o01', 'l01', 'd05']))

      const dwarf = await load('cdm')
      expect(dwarf.materials.find((m: any) => m.name === 'com00').alphaMode).toBe('MASK')
      const bitmap = async (glb: any, name: string) => {
        const image = glb.images.find((entry: any) => entry.name.endsWith(name))
        const bytes = await previewCacheFile(page, root, 'textures', image.name + '.png')
        expect(bytes, name).toBeTruthy()
        return bytes!
      }
      const ship = await load('b09')
      const engine = await bitmap(ship, 'engine_plain_c')
      const blimp = await load('obj_blimp')
      expect(engine.equals(await bitmap(blimp, 'engine_plain_c'))).toBe(false)
      expect(engine.equals(await bitmap(ship, 'engine_plain_c'))).toBe(true)

      for (const [first, second, name] of [
        ['gmf', 'gmm', 'gmmua0001'],
        ['gam', 'gar', 'garhe0004'],
      ]) {
        const model = await load(first)
        const original = await bitmap(model, name)
        expect(original.equals(await bitmap(await load(second), name)), name).toBe(false)
        expect(original.equals(await bitmap(model, name)), name).toBe(true)
      }

      const wolf = await load('wol')
      const fur = await bitmap(wolf, 'wolch0001')
      const wolfMesh = await load('wom', 'wolmesh')
      expect(fur.equals(await bitmap(wolfMesh, 'wolch0001'))).toBe(false)
      expect(fur.equals(await bitmap(wolf, 'wolch0001'))).toBe(true)
      await load('diw')
      const paw = await page.evaluate(() => {
        const parts = (window as any).gameController.currentScene.meshes
        return parts.find((part: any) => part.isEnabled() && part.material?.name === 'WOLFT0301')
          ?.material.albedoTexture.getSize().width
      })
      expect(paw).toBeGreaterThan(0)
    })
  })


  test('converts uncached fish, boats, banners and props without exporting unrelated zone assets', async ({ page }) => {
    test.setTimeout(240000)
    const archives = ['akanon_chr.s3d', 'blackburrow_chr.s3d', 'iceclad_chr.s3d', 'globalgdb.eqg',
      'global_chr.s3d', 'b06.eqg', 'g05.eqg', 'i02.eqg', 'i10.eqg', 'i31.eqg', 'mansion.eqg',
      't05.eqg', 't06.eqg', 'xhf.eqg']
    await withArchiveFixture(page, archives, async root => {
      await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(root)}&sageModelReview=1&sageModel=fis`)
      const sample = async (model: string, helmTexture = 0) => {
        const selection = { model, helmTexture, texture: 0, face: 0, view: 'front' }
        if (model !== 'fis' || helmTexture) {
          expect(await page.evaluate(s => (window as any).__spireSageModelReview.runQaStep(s), selection)).toBeTruthy()
        }
        await page.waitForFunction(s => {
          const review = (window as any).__spireSageModelReview
          return review?.ready && review.model === s.model && review.selection.helmTexture === s.helmTexture
        }, selection, { timeout: 60000 })
        const result = await page.evaluate(async () => {
          const scene = (window as any).gameController.currentScene
          const meshes = scene.meshes.filter((m: any) => m.isEnabled() && m.isVisible && m.visibility)
          const spawn = meshes.find((m: any) => m.babylonSpawn)?.babylonSpawn
          const wood = meshes.find((m: any) => m.material?.name === 'i30_plwood')
          const pixels = await wood?.material.albedoTexture.readPixels()
          let redMinusBlue = 0
          if (pixels) {
            for (let i = 0; i < pixels.length; i += 4) redMinusBlue += pixels[i] - pixels[i + 2]
          }
          const review = (window as any).__spireSageModelReview
          return {
            asset: spawn?.resolvedModelAsset,
            variant: spawn?.loadedModelVariation,
            height: review.diagnostics?.bounds?.height,
            passed: review.diagnostics?.pass,
            colored: review.diagnostics?.appearance?.vertexColorMaterialCount,
            redMinusBlue,
          }
        })
        expect(result.passed, model).toBe(true)
        return result
      }
      expect((await sample('fis')).asset).toBe('fis')
      expect((await sample('fis', 2)).variant).toBe('fis02')
      expect((await sample('alr')).asset).toBe('all')
      await expect(page.getByText('Substitute', { exact: true }).locator('..')).toContainText('ALL')
      expect((await sample('b02')).asset).toBe('gns')
      expect((await sample('b06')).asset).toBe('b06')
      const eye = await sample('eye')
      expect(eye.asset).toBe('eye')
      expect(eye.height).toBeCloseTo(6, 2)
      await sample('g05')
      const banner = await page.evaluate(() => {
        const scene = (window as any).gameController.currentScene
        const part = (name: string) => scene.meshes.find((m: any) => m.isEnabled() && m.material?.name === name)
        const cloth = part('TCGbanner')
        const emblem = part('TCGbanner-emblem')
        return {
          differentMaps: cloth.material.albedoTexture !== emblem.material.albedoTexture,
          layered: emblem.material.needAlphaBlending(),
          sameGeometry: cloth.getTotalVertices() === emblem.getTotalVertices(),
          ownUVs: cloth.getVerticesData('uv').some((v: number, i: number) =>
            Math.abs(v - emblem.getVerticesData('uv')[i]) > 0.01),
        }
      })
      expect(banner).toEqual({ differentMaps: true, layered: true, sameGeometry: true, ownUVs: true })
      for (const model of ['i10', 'xhf']) {
        await sample(model)
        expect(await page.evaluate(name =>
          (window as any).gameController.SpawnController.getMissingModelTextures(name + '.glb'), model)).toEqual([])
      }
      await sample('g01')
      await expect(page.getByRole('combobox', { name: 'Clip', exact: true })).toHaveValue(/stnd_.*g01/i)
      await sample('i02')
      await expect(page.getByRole('combobox', { name: 'Clip', exact: true })).toHaveValue(/stnd_.*i02/i)
      expect((await sample('i31')).redMinusBlue).toBeGreaterThan(0)
      expect((await sample('obj_blimp')).colored).toBe(1)
      for (const model of ['t05', 't06']) {
        await sample(model)
        const skin = await page.evaluate(() => {
          const scene = (window as any).gameController.currentScene
          let vertices = 0
          let invalid = 0
          for (const mesh of scene.meshes) {
            if (!mesh.isEnabled() || !mesh.isVisible || !mesh.skeleton) continue
            const weights = mesh.getVerticesData('matricesWeights')
            for (let i = 0; i < (weights?.length ?? 0); i += 4) {
              const channels = weights.slice(i, i + 4)
              vertices++
              if (channels.some((w: number) => !Number.isFinite(w) || w < 0 || w > 1) ||
                  Math.abs(channels.reduce((a: number, b: number) => a + b, 0) - 1) > 0.00001) invalid++
            }
          }
          return { vertices, invalid }
        })
        expect(skin.vertices).toBeGreaterThan(2000)
        expect(skin.invalid).toBe(0)
      }
      for (const name of ['g00', 'g04', 'launch', 'ship']) {
        expect(await previewCacheFile(page, root, 'models', name + '.glb'), name).toBeNull()
      }
      expect(await previewCacheFile(page, root, 'zones', 'mansion.glb')).toBeNull()
    })
  })

  test('uses native rigs and complete skin sets when starting from client archives alone', async ({ page }) => {
    test.setTimeout(300000)
    const archives = ['hohonorb_chr.s3d', 'globalpcfroglok_chr.s3d', 'griegsend_chr.s3d', 'shm_chr.s3d',
      'global6_chr.s3d', 'solrotower_chr.s3d', 'potimeb_chr2.s3d', 'ponightmare_chr.s3d', 'lee_chr.s3d',
      'mdr.eqg', 'frozenshadow_chr.s3d', 'pofire_chr.s3d', 'befallen_chr.s3d',
      'global2_chr.s3d', 'acrylia_chr.s3d', 'dvs.eqg']
    await withArchiveFixture(page, archives, async root => {
      await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(root)}&sageModelReview=1&sageModel=frm`)
      const sample = async (model: string, texture = 0) => {
        const selection = { model, texture, helmTexture: 0, face: 0, view: 'front' }
        if (model !== 'frm') {
          expect(await page.evaluate(s => (window as any).__spireSageModelReview.runQaStep(s), selection)).toBeTruthy()
        }
        await page.waitForFunction(s => {
          const review = (window as any).__spireSageModelReview
          return review?.ready && review.model === s.model && review.selection.texture === s.texture
        }, selection, { timeout: 60000 })
        const state = await page.evaluate(async () => {
          const review = (window as any).__spireSageModelReview
          const scene = (window as any).gameController.currentScene
          const meshes = scene.meshes.filter((m: any) => m.isEnabled() && m.isVisible && m.visibility)
          const spawn = meshes.find((m: any) => m.babylonSpawn)?.babylonSpawn
          const materials = meshes.flatMap((m: any) => m.material?.subMaterials ?? m.material ?? [])
          const swatch = materials.find((m: any) => ['LSKCHE0001', 'GOLUA0101'].includes(m.name))
          const pixels = await swatch?.albedoTexture?.readPixels()
          let maxRed = 0
          for (let i = 0; i < (pixels?.length ?? 0); i += 4) maxRed = Math.max(maxRed, pixels[i])
          return {
            asset: spawn?.resolvedModelAsset,
            materials: materials.map((m: any) => m.name),
            maxRed,
            passed: review.diagnostics?.pass,
            animated: review.diagnostics?.animationPass,
            safe: review.animationSafety?.pass,
            clip: review.animationSafety?.clip,
          }
        })
        const asset = model === 'dvs' && texture ? 'dvs0' + texture : model === 'skl' ? 'lskmesh' : model
        expect(state, model).toMatchObject({ asset, passed: true, animated: true, safe: true })
        expect(state.clip, model).toMatch(/o01|idle_ba/i)
        return state
      }
      for (const model of ['frm', 'imp', 'srv', 'frf', 'shm', 'shf', 'mar', 'sro', 'zeb', 'lee', 'nbt', 'mdr']) {
        await sample(model)
      }
      for (let texture = 0; texture < 3; texture++) await sample('dvs', texture)
      expect(await previewCacheFile(page, root, 'models', 'dvshe00.glb')).toBeNull()
      expect((await sample('skl')).maxRed).toBeGreaterThan(128)
      const colors: number[] = []
      for (const model of ['gom', 'gol']) {
        for (let texture = 0; texture <= 5; texture++) {
          const golem = await sample(model, texture)
          expect(golem.materials).toEqual(expect.arrayContaining([`GOLHE0${texture}01`, `GOLUA0${texture}01`]))
          if (texture === 1) colors.push(golem.maxRed)
        }
      }
      expect(colors[0]).toBeGreaterThan(colors[1])
      expect(colors[1]).toBeGreaterThan(0)
      // Drop the GPU cache. The disk image for the ice rig must still be blue.
      await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(root)}&sageModelReview=1&sageModel=gom`)
      await page.waitForFunction(() => (window as any).__spireSageModelReview?.ready, null, { timeout: 60000 })
      expect((await sample('gom', 1)).maxRed).toBe(colors[0])
    })
  })

  test('face focus follows the animated bear without dropping visible pieces', async ({ page }) => {
    test.skip(!fs.existsSync(path.join(clientFixture, 'pbr_chr.s3d')), 'requires the bear archive')
    await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(clientFixture)}&sageModelReview=1&sageModel=pbr`)
    await page.waitForFunction(() => (window as any).__spireSageModelReview?.ready, null, { timeout: 60000 })
    await page.getByRole('button', { name: /Face focus/ }).click()
    await page.waitForFunction(() => (window as any).__spireSageModelReview?.framing?.faceFocus)
    const frames = await page.evaluate(() => {
      const review = (window as any).__spireSageModelReview
      const scene = (window as any).gameController.currentScene
      const parts = scene.meshes.filter((m: any) => m.isEnabled() && m.isVisible && m.visibility && m.getTotalVertices())
      const spawn = parts.find((m: any) => m.babylonSpawn).babylonSpawn
      const clip = spawn.animationGroups.find((group: any) => group.name === review.animationSafety.clip)
      clip.pause()
      return [0, 0.25, 0.5, 0.75, 1].map(fraction => {
        clip.goToFrame(clip.from + (clip.to - clip.from) * fraction)
        scene.render()
        scene.render()
        const active = scene.getActiveMeshes()
        const head = parts.filter((part: any) => /^PBR(?:HD|TH|MT|ER|TF)/.test(part.material?.name))
        return {
          visible: head.filter((part: any) => active.indexOf(part) >= 0).length,
          total: head.length,
          target: scene.activeCamera.target.asArray(),
        }
      })
    })
    expect(frames[0].total).toBeGreaterThan(2)
    for (const frame of frames) expect(frame.visible).toBe(frame.total)
    expect(frames.some(frame => Math.hypot(...frame.target.map((n: number, i: number) =>
      n - frames[0].target[i])) > 0.25)).toBe(true)
  })

  test('keeps the cached EQG rig in bounds when revisiting an alias', async ({ page }) => {
    test.setTimeout(120000)
    test.skip(!fs.existsSync(path.join(clientFixture, 'ahf.eqg')), 'requires local character art')
    await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(clientFixture)}&sageModelReview=1&sageModel=akf`)
    for (const [index, model] of ['akf', 'ahf', 'akf', 'ahf'].entries()) {
      if (index > 0) {
        await page.evaluate(model => (window as any).__spireSageModelReview.runQaStep({
          model, texture: 0, helmTexture: 0, face: 0, view: 'front',
        }), model)
      }
      await page.waitForFunction(model => {
        const review = (window as any).__spireSageModelReview
        return review?.ready && review.model === model
      }, model)
      const rig = await page.evaluate(async () => {
        const review = (window as any).__spireSageModelReview
        const gc = (window as any).gameController
        const asset = await gc.SpawnController.assetContainers['models/ahf.glb']
        return {
          animated: review.diagnostics.animationPass,
          safe: review.animationSafety?.pass,
          extent: review.animationSafety?.baselineMaxDimension,
          templatePlaying: asset.animationGroups.some((group: any) => group.isPlaying),
        }
      })
      expect(rig).toMatchObject({ animated: true, safe: true, templatePlaying: false })
      expect(rig.extent).toBeGreaterThan(1)
      expect(rig.extent).toBeLessThan(20)
    }
  })

  test('distinguishes invisible actor guides without changing ordinary humans', async ({ page }) => {
    test.setTimeout(120000)
    test.skip(!fs.existsSync(path.join(clientFixture, 'eqsage', 'models', 'hum.glb')), 'requires local human models')
    await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(clientFixture)}&sageModelReview=1&sageModel=ivm`)
    for (const model of ['ivm', 'hum', 'ivf', 'huf']) {
      if (model !== 'ivm') {
        await page.evaluate(model => (window as any).__spireSageModelReview.runQaStep({
          model, texture: 0, helmTexture: 0, face: 0, view: 'front',
        }), model)
      }
      await page.waitForFunction(model => {
        const review = (window as any).__spireSageModelReview
        return review?.ready && review.model === model
      }, model)
      const state = await page.evaluate(() => {
        const scene = (window as any).gameController.currentScene
        const spawn = scene.meshes.find((mesh: any) => mesh.babylonSpawn)?.babylonSpawn
        const meshes = spawn.getVisibleModelMeshes()
        return {
          guide: spawn.isInvisibleGuide, asset: spawn.resolvedModelAsset,
          pickable: meshes.some((mesh: any) => mesh.isPickable),
          alpha: meshes.map((mesh: any) => mesh.material.alpha),
        }
      })
      const guide = model.startsWith('iv')
      await expect(page.getByText(guide ? 'Editor guide' : 'Resolved asset', { exact: true })).toBeVisible()
      expect(state).toMatchObject({ guide, asset: model.endsWith('m') ? 'hum' : 'huf', pickable: true })
      expect(state.alpha.length).toBeGreaterThan(0)
      expect(state.alpha.every((a: number) => guide ? a > 0 && a < 1 : a === 1)).toBe(true)
    }
  })

  for (const model of ['ghu', 'gdm']) {
    test(`keeps the native ${model} idle animated through head and neck turns`, async ({ page }) => {
      const eqRoot = clientFixture
      test.skip(
        !fs.existsSync(path.join(eqRoot, 'eqsage', 'models', `${model}.glb`)),
        'requires local Sage generated character assets'
      )
      await page.goto(
        `${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(eqRoot)}&sageModelReview=1&sageModel=${model}`,
        { waitUntil: 'load' }
      )
      await expect.poll(() => page.evaluate(() => {
        const review = (window as any).__spireSageModelReview
        const safety = review?.animationSafety
        return review?.ready && {
          model: review.model,
          animated: review.diagnostics?.animationPass,
          orientation: review.diagnostics?.orientationPass,
          safe: safety?.headOrientationPass,
          sampledMidpoint: safety?.samples?.some((sample: any) =>
            sample.fraction === 0.5 && sample.headRotation?.measurable
          ),
        }
      }), { timeout: 30000 }).toEqual({
        model, animated: true, orientation: true, safe: true, sampledMidpoint: true,
      })
    })
  }

  test('lets the Sage QA harness drive model viewer checks', async ({ page }) => {
    test.setTimeout(180000)
    const eqRoot = clientFixture
    test.skip(
      !fs.existsSync(path.join(eqRoot, 'eqsage', 'models', 'hum.glb')),
      'requires local Sage generated character assets'
    )

    await page.goto(
      `${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(eqRoot)}` +
      '&sageValidation=models' +
      '&sageValidateModels=hum' +
      '&sageValidationModelViews=front,face' +
      '&sageValidationStepDelay=20' +
      '&sageValidationPersist=0' +
      '&sageCacheBust=model-review-qa-harness',
      { waitUntil: 'load' }
    )

    await expect(page.getByRole('main', { name: 'Game Editor Model Review' })).toBeVisible()
    await expect(page.getByText('Game Editor Model Validation')).toBeVisible()
    await expect.poll(() => page.evaluate(() => {
      const summary = (window as any).__spireSageValidationSummary
      return summary && {
        complete: summary.complete,
        failureCount: summary.failureCount,
        finished: summary.finished,
        mode: summary.config?.mode,
        reports: summary.reports?.map((report: any) => ({
          all: report.pass?.all,
          faceFocus: report.faceFocus,
          framing: report.pass?.framing,
          label: report.label,
          model: report.model,
          view: report.view,
        })),
      }
    }), { timeout: 120000 }).toEqual({
      complete: true,
      failureCount: 0,
      finished: true,
      mode: 'models',
      reports: [
        {
          all: true,
          faceFocus: false,
          framing: true,
          label: 'front',
          model: 'hum',
          view: 'front',
        },
        {
          all: true,
          faceFocus: true,
          framing: true,
          label: 'face',
          model: 'hum',
          view: 'front',
        },
      ],
    })
    await expect(page.getByRole('button', { name: 'Face focus' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(await page.evaluate(() => ({
      qaApiVersion: (window as any).__spireSageModelReview?.qaApiVersion,
      hasQaDriver: typeof (window as any).__spireSageModelReview?.runQaStep === 'function',
    }))).toEqual({
      qaApiVersion: 2,
      hasQaDriver: true,
    })
  })

  test('validates idle motion without restarting an offscreen actor', async ({ page }) => {
    test.skip(!fs.existsSync(path.join(clientFixture, 'eqsage', 'zones', 'befallen.glb')),
      'requires the Befallen zone')
    const row = preview.state.spawns.find((s: any) => s.zone === 'befallen')
    const entry = preview.state.spawnentries.find((e: any) => e.spawngroup_id === row.spawngroup_id)
    const npc = preview.state.npcTypes.find((n: any) => n.id === entry.npc_id)
    Object.assign(npc, { name: 'a_rodent', race: 36, size: 2, gender: 2 })
    row.x = 50000
    await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(clientFixture)}` +
      '&sageValidateZones=befallen&sageValidationCycles=1&sageValidationPersist=0')
    await page.waitForFunction(() => (window as any).__spireSageValidationSummary?.finished)
    const sampled = await page.evaluate(id => {
      const actor = (window as any).gameController.SpawnController.spawns[id]
      const { visuals } = (window as any).__spireSageValidationSummary.reports[0]
      return {
        moving: visuals.runtimeAnimation?.movingSpawnCount,
        paused: actor.suspendedIdle?.isPlaying === false,
        tracksPaused: actor.suspendedIdle?.animatables.every((track: any) => track.paused),
        clear: actor.inspectNameplate().placement.pass,
      }
    }, row.id)
    expect(sampled.moving).toBeGreaterThan(0)
    expect(sampled).toMatchObject({ paused: true, tracksPaused: true, clear: true })
  })

  test('keeps zone metadata through three rapid openings and flags a partial second visit', async ({ page }) => {
    test.setTimeout(180000)
    test.skip(!fs.existsSync(path.join(clientFixture, 'eqsage', 'zones', 'befallen.glb')),
      'requires the Befallen zone')
    // The map remounts for less than a frame between scenes. A catalog
    // request can outlive that map. It must not clear the previous list.
    let catalogLoaded = false
    await page.route(/\/api\/v1\/zones(\?|$)/, async route => {
      if (catalogLoaded) await new Promise(resolve => setTimeout(resolve, 300))
      catalogLoaded = true
      await route.continue()
    })
    await page.route('**/api/v1/spawn_2s?*', async route => {
      const visits = await page.evaluate(() => (window as any).__spireSageValidationSummary?.reports?.length)
      if (visits !== 1) return route.continue()
      const response = await route.fetch()
      const rows = await response.json()
      await route.fulfill({ response, json: rows.slice(0, -1) })
    })
    await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(clientFixture)}` +
      '&sageValidateZones=befallen&sageValidationCycles=3&sageValidationPersist=0')
    await page.waitForFunction(() => {
      const summary = (window as any).__spireSageValidationSummary
      return summary?.finished || summary?.status?.includes('Missing zone metadata')
    }, null, { timeout: 150000 })
    expect(await page.evaluate(() => {
      const summary = (window as any).__spireSageValidationSummary
      return {
        complete: summary.complete, pass: summary.reports[1].pass.all,
        visits: summary.reports.map((r: any) =>
          [r.zone, r.validationSequence.cycle, r.pass.canvas, r.pass.spawns, r.pass.spawnCount]),
      }
    })).toEqual({
      complete: false, pass: false,
      visits: [1, 2, 3].map(cycle => ['befallen', cycle, true, true, cycle !== 2]),
    })
  })

  test('frames real local zone geometry instead of opening on a blank safe-point view', async ({ page }) => {
    test.setTimeout(420000)
    const eqRoot = clientFixture
    test.skip(
      !fs.existsSync(path.join(eqRoot, 'eqsage', 'zones', 'befallen.glb')),
      'requires local Sage generated zone assets'
    )

    await page.goto(
      `${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(eqRoot)}&sageCacheBust=real-zone-framing-test`,
      { waitUntil: 'load' }
    )

    await expect(gameEditor(page)).toBeVisible()
    await selectOriginalBefallen(page)
    await page.evaluate(() => {
      const url = new URL(window.location.href)
      url.searchParams.set('sageValidation', '1')
      window.history.replaceState(null, '', url.toString())
    })
    await open3DButton(page).click()

    const readiness = await waitForRealZoneReadiness(page)
    expect((readiness.cameraFraming as { mode?: string })?.mode).toBe('overview')
    // A centered camera can still leave most of the canvas empty by
    // fitting the unoccupied corners of the terrain's bounding box.
    const overview = await page.evaluate(() => {
      const { currentScene: scene, canvas } = (window as any).gameController
      const mesh = scene.getMeshByName('zone')
      const data = mesh.getVerticesData('position')
      const matrix = mesh.getWorldMatrix().multiply(scene.getTransformMatrix())
      const p = mesh.position.clone()
      const low = p.clone().setAll(Infinity)
      const high = p.clone().setAll(-Infinity)
      for (let i = 0; i < data.length; i += 3) {
        p.constructor.TransformCoordinatesFromFloatsToRef(data[i], data[i + 1], data[i + 2], matrix, p)
        low.minimizeInPlace(p)
        high.maximizeInPlace(p)
      }
      const width = canvas.clientWidth / 2, height = canvas.clientHeight / 2
      return {
        width: (high.x - low.x) / 2,
        margins: [(1 + low.x) * width, (1 - high.x) * width, (1 + low.y) * height, (1 - high.y) * height],
        far: high.z,
      }
    })
    expect(overview.width).toBeGreaterThan(0.7)
    expect(Math.min(...overview.margins)).toBeGreaterThanOrEqual(90)
    expect(overview.far).toBeLessThan(1)
    await expect.poll(async () => (
      page.evaluate(() => (window as any).__spireSageLastZoneValidation?.zone ?? null)
    ), { timeout: 15000 }).toBe('befallen')
    const textureStats = await page.evaluate(() => {
      const scene = (window as any).gameController?.ZoneController?.scene
      const zoneMesh = scene?.getMeshByName?.('zone')
      const subMaterials = zoneMesh?.material?.subMaterials ?? []
      const textures = subMaterials.flatMap((material: any) =>
        typeof material?.getActiveTextures === 'function'
          ? material.getActiveTextures()
          : []
      )
      const sizes = textures
        .map((texture: any) => texture?.getSize?.())
        .filter(Boolean)
      return {
        fallbackCount: sizes.filter((size: any) => size.width <= 1 || size.height <= 1).length,
        textureCount : sizes.length,
      }
    })
    expect(textureStats.textureCount).toBeGreaterThan(0)
    expect(textureStats.fallbackCount).toBe(0)
    expect(await page.evaluate(() => {
      const report = (window as any).__spireSageLastZoneValidation
      return {
        doorLoaded      : report?.doors?.loaded ?? 0,
        doorRequested   : report?.doors?.requested ?? 0,
        doorTextureSlots: report?.doors?.visuals?.texturedSlotCount ?? 0,
        doorFallback    : report?.doors?.visuals?.fallbackTextureCount ?? 0,
        doorOnePixel    : report?.doors?.visuals?.onePixelTextureCount ?? 0,
        spawnAboveGround: report?.visuals?.aboveGroundSpawnCount ?? 0,
        spawnBelowGround: report?.visuals?.belowGroundSpawnCount ?? 0,
        spawnLoaded     : report?.spawns?.loaded ?? 0,
        spawnRequested  : report?.requestedSpawns ?? 0,
        spawnRootNodeIds: report?.rootNodeCount ?? 0,
      }
    })).toMatchObject({
      doorLoaded      : 1,
      doorRequested   : 1,
      doorFallback    : 0,
      doorOnePixel    : 0,
      spawnAboveGround: 0,
      spawnBelowGround: 0,
      spawnLoaded     : 3,
      spawnRequested  : 3,
      spawnRootNodeIds: 3,
    })
    expect(await page.evaluate(() => (
      (window as any).__spireSageLastZoneValidation?.doors?.visuals?.texturedSlotCount ?? 0
    ))).toBeGreaterThan(0)
    const validationReport = await page.evaluate(() => (
      (window as any).__spireSageLastZoneValidation
    ))
    expect(
      validationReport?.pass,
      `Zone validation summary: ${JSON.stringify({
        pass            : validationReport?.pass,
        geometry        : validationReport?.geometry,
        placement       : validationReport?.spawns?.placement,
        runtimeAnimation: validationReport?.visuals?.runtimeAnimation,
        visualStats     : {
          animationGroupCount  : validationReport?.visuals?.animationGroupCount,
          animatedSkeletonCount: validationReport?.visuals?.animatedSkeletonSpawnCount,
          nonPlayingAnimationCount:
            validationReport?.visuals?.nonPlayingAnimationCount,
          pendingTextureCount  : validationReport?.visuals?.pendingTextureCount,
          skeletonCount        : validationReport?.visuals?.skeletonSpawnCount,
        },
      })}`
    ).toMatchObject({
      all       : true,
      animations: true,
      doors     : true,
      spawns    : true,
      textures  : true,
    })
  })

  test('keeps door choices and compact alerts interactive above the zone shell', async ({ page }) => {
    test.setTimeout(420000)
    const eqRoot = clientFixture
    test.skip(
      !fs.existsSync(path.join(eqRoot, 'eqsage', 'zones', 'befallen.glb')),
      'requires local Sage generated zone assets'
    )

    await page.goto(
      `${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(eqRoot)}&sageCacheBust=door-alert-layer-test`,
      { waitUntil: 'load' }
    )
    await selectOriginalBefallen(page)
    await open3DButton(page).click()
    await waitForRealZoneReadiness(page)

    await chooseGameEditorMenuItem(page, 'Doors')
    const doorSelector = page.getByRole('combobox', { name: 'Select Door' })
    await expect(doorSelector).toBeVisible()
    await doorSelector.click()
    const firstDoorOption = page.getByRole('option').first()
    await expectElementTopmost(firstDoorOption)
    await firstDoorOption.click()
    await expect(page.getByRole('button', { name: /Add Door \[/ })).toBeEnabled()

    await page.evaluate(() => {
      ;(window as any).__spireSageOpenAlert?.('Compact alert validation', 'success')
    })
    const alert = page.getByRole('alert').filter({ hasText: 'Compact alert validation' })
    await expect(alert).toBeVisible()
    const alertMetrics = await alert.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      const outside = document.elementFromPoint(12, window.innerHeight - 12)
      return {
        outsideBlocked: element === outside || element.contains(outside),
        width: rect.width,
        bottomGap: window.innerHeight - rect.bottom,
      }
    })
    expect(alertMetrics.width).toBeLessThanOrEqual(600)
    expect(alertMetrics.outsideBlocked).toBe(false)
    expect(alertMetrics.bottomGap).toBeLessThan(80)
    await expect(alert).not.toBeVisible({ timeout: 5000 })
  })

  test('validates the complete door editor lifecycle across API and scene state', async ({ page }) => {
    test.setTimeout(420000)
    const eqRoot = clientFixture
    test.skip(
      !fs.existsSync(path.join(eqRoot, 'eqsage', 'zones', 'befallen.glb')),
      'requires local Sage generated zone assets'
    )

    const enterBefallen = async () => {
      await expect(gameEditor(page)).toBeVisible()
      await selectOriginalBefallen(page)
      await open3DButton(page).click()
      await waitForRealZoneReadiness(page)
    }
    const fetchDoors = async () => {
      const response = await page.request.get(
        `${previewBaseUrl}/api/v1/doors?where=zone__befallen.version__0&orderBy=doorid`
      )
      expect(response.ok()).toBeTruthy()
      return response.json()
    }
    const selectDoorFromScene = (doorId: number) => page.evaluate((id) => {
      const controller = (window as any).gameController?.ZoneController
      const mesh = (controller?.doorNode?.getChildren?.() ?? []).find(
        (candidate: any) => Number(candidate?.dataReference?.id) === Number(id)
      )
      if (!mesh) {
        throw new Error(`No scene door found for ${id}`)
      }
      controller.onClick({
        type    : 1,
        pickInfo: { hit: true, pickedMesh: mesh },
      })
    }, doorId)
    const updateDoorField = async (locator: Locator, value: string, doorId: number) => {
      const response = page.waitForResponse(candidate =>
        candidate.url().endsWith(`/api/v1/sage-edit/door/${doorId}`) &&
        candidate.request().method() === 'PATCH' &&
        candidate.status() === 200
      )
      await locator.fill(value)
      await locator.press('Tab')
      await response
    }

    await page.goto(
      `${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(eqRoot)}&sageCacheBust=door-lifecycle-test`,
      { waitUntil: 'load' }
    )
    await enterBefallen()
    page.setDefaultTimeout(20_000)

    const initialDoors = await fetchDoors()
    expect(initialDoors).toHaveLength(1)
    await expect.poll(() => readDoorSceneState(page)).toMatchObject({
      sceneDoorCount: 1,
      stats: {
        loaded          : 1,
        missingVisualCount: 0,
        pass            : true,
        requested       : 1,
        sceneDoorCount  : 1,
        staleVisualCount: 0,
      },
    })

    await chooseGameEditorMenuItem(page, 'Doors')
    const doorSelector = page.getByRole('combobox', { name: 'Select Door' })
    await doorSelector.click()
    const doorOptions = page.getByRole('option')
    expect(await doorOptions.count()).toBeGreaterThan(0)
    await doorOptions.first().click()
    const addDoorButton = page.getByRole('button', { name: /Add Door \[/ })
    await expect(addDoorButton).toBeEnabled()

    await page.evaluate(() => {
      const controller = (window as any).gameController.ZoneController
      controller.pickRaycastForLoc = (callback: (location: object) => void) => {
        callback({ x: 11, y: 12, z: 13 })
      }
    })
    const createResponse = page.waitForResponse(response =>
      response.url().endsWith('/api/v1/door') &&
      response.request().method() === 'PUT' &&
      response.status() === 200
    )
    await addDoorButton.click()
    const createdDoor = await (await createResponse).json()
    expect(createdDoor).toMatchObject({
      pos_x: 13,
      pos_y: 11,
      pos_z: 12,
      zone : 'befallen',
    })
    await expect.poll(() => readDoorSceneState(page, createdDoor.id)).toMatchObject({
      exists  : true,
      position: { x: 11, y: 12, z: 13 },
      worldForward: { x: 0, z: 1 },
      reference: { heading: 0 },
      stats   : {
        loaded          : 2,
        missingVisualCount: 0,
        pass            : true,
        requested       : 2,
        sceneDoorCount  : 2,
        staleVisualCount: 0,
      },
    })

    await selectDoorFromScene(initialDoors[0].id)
    await expect(page.getByRole('spinbutton', { name: 'Door X' })).toHaveValue(
      String(initialDoors[0].pos_x)
    )
    await selectDoorFromScene(createdDoor.id)
    const doorX = page.getByRole('spinbutton', { name: 'Door X' })
    const doorY = page.getByRole('spinbutton', { name: 'Door Y' })
    const doorZ = page.getByRole('spinbutton', { name: 'Door Z' })
    const doorHeading = page.getByRole('spinbutton', { name: 'Door Heading' })
    const doorSize = page.getByRole('spinbutton', { name: 'Door Size' })
    await expect(doorX).toHaveValue('13')
    await expect(doorY).toHaveValue('11')
    await expect(doorZ).toHaveValue('12')

    // Reopen the drawer while the previous edit is still in flight.
    const doorUrl = `**/api/v1/sage-edit/door/${createdDoor.id}`
    let releaseFirst!: () => void
    const holdFirst = new Promise<void>(resolve => { releaseFirst = resolve })
    await page.route(doorUrl, async route => {
      await holdFirst
      await route.continue()
    }, { times: 1 })
    const firstRequest = page.waitForRequest(doorUrl)
    await doorX.fill('10')
    await doorX.press('Tab')
    await firstRequest
    const savedXs: number[] = []
    const recordSave = (response: import('@playwright/test').Response) => {
      if (response.url().endsWith(`/api/v1/sage-edit/door/${createdDoor.id}`) &&
          response.request().method() === 'PATCH') {
        savedXs.push(response.request().postDataJSON().changes.pos_x)
      }
    }
    page.on('response', recordSave)
    try {
      const doorsButton = page.getByRole('button', { name: 'Doors', exact: true })
      await doorsButton.click()
      await expect(doorX).toHaveCount(0)
      await chooseGameEditorMenuItem(page, 'Doors')
      await expect(doorX).toBeVisible()
      await selectDoorFromScene(createdDoor.id)
      await expect(doorX).toHaveValue('10')
      await doorX.fill('-25.375')
      await doorX.press('Tab')
      await expect.poll(() => readDoorSceneState(page, createdDoor.id)).toMatchObject({
        reference: { pos_x: -25.375 },
      })
    } finally {
      releaseFirst()
    }
    await expect.poll(() => savedXs.length).toBe(2)
    page.off('response', recordSave)
    expect(savedXs).toEqual([10, -25.375])
    await expect(doorX).toHaveValue('-25.375')
    await updateDoorField(doorY, '35', createdDoor.id)
    await updateDoorField(doorZ, '45.125', createdDoor.id)
    await updateDoorField(doorHeading, '128', createdDoor.id)
    await updateDoorField(page.getByRole('spinbutton', { name: 'Door Incline' }), '-128', createdDoor.id)
    await updateDoorField(doorSize, '125', createdDoor.id)
    await expect.poll(async () => {
      const doors = await fetchDoors()
      return doors.find((door: any) => door.id === createdDoor.id)
    }).toMatchObject({
      heading: 128,
      incline: -128,
      pos_x  : -25.375,
      pos_y  : 35,
      pos_z  : 45.125,
      size   : 125,
    })
    await expect.poll(() => readDoorSceneState(page, createdDoor.id)).toMatchObject({
      position        : { x: 35, y: 45.125, z: -25.375 },
      worldPosition   : { x: 35, y: 45.125, z: -25.375 },
      worldForward    : { x: -1.25, z: expect.closeTo(0, 5) },
      worldRoll       : expect.closeTo(-Math.PI / 2, 5),
      rotationYDegrees: 270,
      scale           : 1.25,
      stats           : { pass: true, transformMismatchCount: 0 },
    })

    const transformResponse = page.waitForResponse(response =>
      response.url().endsWith(`/api/v1/sage-edit/door/${createdDoor.id}`) &&
      response.request().method() === 'PATCH' &&
      response.status() === 200
    )
    await page.getByRole('button', { name: /Move\/Rotate\/Scale/ }).click()
    await expect(page.locator('.raycast-tooltip')).toBeVisible()
    await expect(doorX).toBeDisabled()
    await expect(doorHeading).toBeDisabled()
    await expect(doorSize).toBeDisabled()
    await page.evaluate((id) => {
      const controller = (window as any).gameController.ZoneController
      const mesh = controller.doorNode.getChildren().find(
        (candidate: any) => Number(candidate?.dataReference?.id) === Number(id)
      )
      mesh.position.set(40, 50, 30)
      mesh.rotation.y = Math.PI * 1.5
      mesh.scaling.setAll(1.5)
    }, createdDoor.id)
    await page.keyboard.press('t')
    expect(await (await transformResponse).json()).toMatchObject({
      heading: 128,
      pos_x  : 30,
      pos_y  : 40,
      pos_z  : 50,
      size   : 150,
    })
    await expect.poll(() => readDoorSceneState(page, createdDoor.id)).toMatchObject({
      position: { x: 40, y: 50, z: 30 },
      scale   : 1.5,
      stats   : { pass: true },
    })

    await page.getByRole('button', { name: /Move\/Rotate\/Scale/ }).click()
    await page.evaluate((id) => {
      const controller = (window as any).gameController.ZoneController
      const mesh = controller.doorNode.getChildren().find(
        (candidate: any) => Number(candidate?.dataReference?.id) === Number(id)
      )
      mesh.position.set(400, 500, 300)
      mesh.rotation.y = 0
      mesh.scaling.setAll(3)
    }, createdDoor.id)
    await page.keyboard.press('Escape')
    await expect(doorX).toBeEnabled()
    await expect.poll(() => readDoorSceneState(page, createdDoor.id)).toMatchObject({
      position        : { x: 40, y: 50, z: 30 },
      worldPosition   : { x: 40, y: 50, z: 30 },
      worldForward    : { x: -1.5, z: expect.closeTo(0, 5) },
      rotationYDegrees: 270,
      scale           : 1.5,
    })

    const deleteResponse = page.waitForResponse(response =>
      response.url().endsWith(`/api/v1/sage-edit/door/${createdDoor.id}`) &&
      response.request().method() === 'DELETE' &&
      response.status() === 200
    )
    await page.getByRole('button', { name: /Remove Door/ }).click()
    const confirm = page.getByRole('dialog', { name: 'Delete Door' })
    await confirm.getByRole('button', { name: /Cancel/i }).click()
    await expect(doorX).toBeEnabled()
    await page.getByRole('button', { name: /Remove Door/ }).click()
    await confirm.getByRole('button', { name: /OK|Confirm/i }).click()
    await deleteResponse
    await expect.poll(() => readDoorSceneState(page, createdDoor.id)).toMatchObject({
      exists        : false,
      sceneDoorCount: 1,
      stats         : {
        loaded          : 1,
        missingVisualCount: 0,
        pass            : true,
        requested       : 1,
        staleVisualCount: 0,
      },
    })
    expect(await fetchDoors()).toHaveLength(1)

    await page.reload({ waitUntil: 'load' })
    await enterBefallen()
    await expect.poll(() => readDoorSceneState(page, createdDoor.id)).toMatchObject({
      exists        : false,
      sceneDoorCount: 1,
      stats         : { pass: true, requested: 1, sceneDoorCount: 1 },
    })
  })

  test('cancels stale spawn work during rapid zone reloads', async ({ page }) => {
    test.setTimeout(420000)
    const eqRoot = clientFixture
    test.skip(
      !fs.existsSync(path.join(eqRoot, 'eqsage', 'zones', 'befallen.glb')),
      'requires local Sage generated zone assets'
    )

    const runtimeErrors: string[] = []
    page.on('pageerror', error => runtimeErrors.push(error.stack || error.message))
    page.on('console', message => {
      if (message.type() === 'error') {
        runtimeErrors.push(message.text())
      }
    })

    await page.goto(
      `${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(eqRoot)}&sageCacheBust=rapid-reload-test`,
      { waitUntil: 'load' }
    )
    await selectOriginalBefallen(page)
    await page.evaluate(() => {
      const url = new URL(window.location.href)
      url.searchParams.set('sageValidation', '1')
      window.history.replaceState(null, '', url.toString())
    })
    await open3DButton(page).click()
    await waitForRealZoneReadiness(page)
    const initialReportCount = await page.evaluate(() => (
      (window as any).__spireSageValidationReports?.length ?? 0
    ))

    const menu = page.getByRole('button', { name: 'Game Editor menu', exact: true })
    const reload = page.getByRole('button', { name: 'Reload', exact: true })
    for (let attempt = 0; attempt < 5; attempt++) {
      if (await menu.getAttribute('aria-expanded') === 'false') await menu.click()
      await reload.click()
      await page.waitForTimeout(75)
    }

    await expect.poll(() => page.evaluate((previousReportCount) => {
      const report = (window as any).__spireSageLastZoneValidation
      return {
        hasNewReport:
          ((window as any).__spireSageValidationReports?.length ?? 0) >
          previousReportCount,
        spawns: {
          loaded: report?.spawns?.loaded ?? 0,
          requested: report?.spawns?.requested ?? 0,
        },
        zoneLoaded: (window as any).gameController?.ZoneController?.zoneLoaded ?? false,
      }
    }, initialReportCount), { timeout: 45000 }).toMatchObject({
      hasNewReport: true,
      spawns: { loaded: 3, requested: 3 },
      zoneLoaded: true,
    })
    await page.waitForTimeout(1500)

    const finalReport = await page.evaluate(() => (
      (window as any).__spireSageLastZoneValidation
    ))
    console.log(`Rapid reload validation: ${JSON.stringify(finalReport?.pass)}`)
    expect(finalReport?.pass).toMatchObject({ all: true })

    const finalSpawns = await page.evaluate(() => {
      const spawnController = (window as any).gameController?.SpawnController
      const ids = Object.values(spawnController?.spawns ?? {})
        .map((spawn: any) => spawn?.rootNode?.id)
        .filter(Boolean)
      return { count: ids.length, unique: new Set(ids).size }
    })
    expect(finalSpawns).toEqual({ count: 3, unique: 3 })
    expect(runtimeErrors.filter(error =>
      /refreshBoundingInfo|Cannot read properties of null/i.test(error)
    )).toEqual([])
  })

  test('persists grid heading and pause when Enter blurs the numeric fields', async ({ page }) => {
    test.setTimeout(420000)
    const eqRoot = clientFixture
    test.skip(
      !fs.existsSync(path.join(eqRoot, 'eqsage', 'zones', 'befallen.glb')),
      'requires local Sage generated zone assets'
    )

    await page.goto(
      `${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(eqRoot)}&sageCacheBust=grid-enter-test`,
      { waitUntil: 'load' }
    )
    await selectOriginalBefallen(page)
    await open3DButton(page).click()
    await waitForRealZoneReadiness(page)
    await expect.poll(() => page.evaluate(() => (
      Object.keys((window as any).gameController?.SpawnController?.spawns ?? {}).length
    )), { timeout: 20000 }).toBe(3)

    await openGameEditorMenu(page)
    await expect(page.getByRole('button', { name: 'Spawns', exact: true })).toBeEnabled()
    const selectedGridSpawn = await page.evaluate(async () => {
      const spawnController = (window as any).gameController?.SpawnController
      const spawn = Object.values(spawnController?.spawns ?? {})
        .map((entry: any) => entry?.spawnEntry)
        .find((entry: any) => Number(entry?.pathgrid) > 0)
      if (!spawn || !spawnController.clickCallbacks.length) return null
      await spawnController.editSpawn(spawn)
      return { id: spawn.id, pathgrid: spawn.pathgrid }
    })
    expect(selectedGridSpawn).not.toBeNull()
    await openSpawnDetails(page)

    const heading = page.getByRole('spinbutton', { name: 'Heading' })
    await expect(heading).toBeVisible()
    await heading.fill('127')
    const headingUpdate = page.waitForResponse(response =>
      response.url().includes('/api/v1/sage-edit/grid_entry/') &&
      response.request().method() === 'PATCH' &&
      response.status() === 200
    )
    await heading.press('Enter')
    const headingResponse = await headingUpdate
    expect((await headingResponse.json()).heading).toBe(127)
    await expect(heading).not.toBeFocused()

    const pause = page.getByRole('spinbutton', { name: 'Pause (Seconds)' })
    await pause.fill('9')
    const pauseUpdate = page.waitForResponse(response =>
      response.url().includes('/api/v1/sage-edit/grid_entry/') &&
      response.request().method() === 'PATCH' &&
      response.status() === 200
    )
    await pause.press('Enter')
    const pauseResponse = await pauseUpdate
    expect((await pauseResponse.json()).pause).toBe(9)
    await expect(pause).not.toBeFocused()
  })

  test('validates the complete spawn editor lifecycle across API and scene state', async ({ page }) => {
    test.setTimeout(420000)
    const eqRoot = clientFixture
    test.skip(
      !fs.existsSync(path.join(eqRoot, 'eqsage', 'zones', 'befallen.glb')),
      'requires local Sage generated zone assets'
    )

    await page.goto(
      `${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(eqRoot)}&sageCacheBust=spawn-create-test`,
      { waitUntil: 'load' }
    )
    await expect(gameEditor(page)).toBeVisible()
    await selectOriginalBefallen(page)
    await open3DButton(page).click()

    await waitForRealZoneReadiness(page)
    page.setDefaultTimeout(20_000)
    const rejectedPose = await page.evaluate(() => {
      // Exercise the loaded spawn implementation without mutating a live NPC.
      const visual = Object.values((window as any).gameController.SpawnController.spawns)[0]
      const spawn = Object.create(Object.getPrototypeOf(visual))
      spawn.spawnEntry = { spawnentries: [
        { chance: 75, npc_type: null },
        { chance: 25, npc_type: { name: 'Guard_Test', level: 12 } },
      ] }
      const head = { name: 'head', rotationQuaternion: { x: 0, y: 0, z: 0, w: 1 } }
      spawn.rootNode = { metadata: {} }
      spawn.animationGroups = [{
        targetedAnimations: [{ target: head, animation: { targetPropertyPath: ['rotationQuaternion'] } }],
      }]
      spawn.isPoseAnimation = () => false
      spawn.synchronizeSkeletonPose = () => {}
      spawn.getVisualMaxDimension = () => 6
      spawn.applyNeutralSkeletonPose = () => {
        head.rotationQuaternion = { x: 1, y: 0, z: 0, w: 0 }
        spawn.neutralSkeletonPoseApplied = spawn.staticPreviewPoseApplied = true
        spawn.staticPreviewPoseTargetCount = spawn.staticPreviewPoseMaxDelta = 1
      }
      spawn.applyAnimationBoundsFallback()
      return {
        nameplate: spawn.getNameplateLines(),
        rotation: head.rotationQuaternion,
        safe: spawn.animationBoundsFallbackSafe,
        reportedSafe: spawn.rootNode.metadata.animationBoundsFallbackSafe,
        neutral: spawn.neutralSkeletonPoseApplied,
        applied: spawn.staticPreviewPoseApplied,
        targets: spawn.staticPreviewPoseTargetCount,
        delta: spawn.staticPreviewPoseMaxDelta,
      }
    })
    expect(rejectedPose).toEqual({
      nameplate: ['Guard Test'],
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      safe: false, reportedSafe: false, neutral: false, applied: false, targets: 0, delta: 0,
    })
    expect(await page.evaluate(() => (
      (window as any).__spireSageLastZoneValidation?.spawns?.placement ?? null
    ))).toMatchObject({
      expectedCount          : 3,
      loadedCount            : 3,
      missingVisualCount     : 0,
      nonFinitePlacementCount: 0,
      pass                   : true,
      positionMismatchCount  : 0,
      staleReferenceCount    : 0,
    })
    await chooseGameEditorMenuItem(page, 'Spawns')
    const spawnDialog = page.locator('[role="dialog"]').filter({
      hasText: 'Spawns (3)',
    })
    await expect(spawnDialog).toBeVisible()
    await expect(page.getByText('Spawns (3)')).toBeVisible()

    const npcInput = page.locator('input[aria-autocomplete="list"]')
    const npcSearchResponse = page.waitForResponse(response =>
      response.url().includes('/api/v1/npc_types') && response.status() === 200
    )
    await npcInput.click()
    await npcInput.pressSequentially('Sage Validation Erudite befallen')
    const erudite = (await (await npcSearchResponse).json()).find((npc: any) =>
      npc.name === 'Sage Validation Erudite befallen')
    expect(erudite?.id).toBeGreaterThan(0)
    const npcOption = page.locator('li[role="option"]')
    await expect(npcOption).toHaveText(`${erudite.name} - Level ${erudite.level} (#${erudite.id})`)
    await npcOption.click({ force: true })

    await page.evaluate(() => {
      const zoneController = (window as any).gameController.ZoneController
      zoneController.pickRaycastForLoc = (callback: (location: object) => void) => {
        callback({ x: 4, y: 2, z: 6 })
      }
    })
    const addSpawnButton = page.locator('button').filter({ hasText: 'Add Spawn' })
    await expect(addSpawnButton).toBeEnabled()
    const createSpawnResponse = page.waitForResponse(response =>
      response.url().endsWith('/api/v1/sage-edit/spawn_2') &&
      response.request().method() === 'POST' && response.status() === 200
    )
    await addSpawnButton.click()
    const createdSpawn = await (await createSpawnResponse).json()
    const createdEntries = await (await page.request.get(
      `${previewBaseUrl}/api/v1/spawnentries?where=spawngroupID__${createdSpawn.spawngroup_id}`
    )).json()
    expect(createdEntries).toMatchObject([{
      spawngroup_id: createdSpawn.spawngroup_id, npc_id: erudite.id, chance: 100,
    }])
    await expect(spawnDialog).not.toBeVisible()

    await expect.poll(() => readSpawnSceneState(page, createdSpawn.id), {
      timeout: 20000,
    }).toMatchObject({
      controllerCount: 4,
      exists         : true,
      position       : { x: 4, z: 6 },
      spawnEntry     : {
        id          : createdSpawn.id,
        spawnentries: 1,
        x           : 6,
        y           : 4,
        z           : 2,
      },
      stats: {
        loaded   : 4,
        requested: 4,
      },
    })
    await chooseGameEditorMenuItem(page, 'Spawns')
    await expect(page.getByText('Spawns (4)')).toBeVisible()
    await expect(page.getByText('No associated spawns')).toHaveCount(0)
    await page.keyboard.press('Escape')

    await selectAdvancedSpawn(page, createdSpawn.id)
    await expect(page.getByRole('heading', { name: `Spawn #${createdSpawn.id}` })).toBeVisible()
    const spawnX = page.getByRole('spinbutton', { name: 'Spawn X' })
    const spawnY = page.getByRole('spinbutton', { name: 'Spawn Y' })
    const spawnZ = page.getByRole('spinbutton', { name: 'Spawn Z' })
    await expect(spawnX).toHaveValue('6')
    await expect(spawnY).toHaveValue('4')
    await expect(spawnZ).toHaveValue('2')

    const numericMoveResponse = page.waitForResponse(response =>
      response.url().endsWith(`/api/v1/sage-edit/spawn_2/${createdSpawn.id}`) &&
      response.request().method() === 'PATCH' &&
      response.status() === 200
    )
    await spawnX.fill('12')
    await spawnY.fill('13')
    await spawnZ.fill('3')
    expect(await (await numericMoveResponse).json()).toMatchObject({
      id: createdSpawn.id,
      x : 12,
      y : 13,
      z : 3,
    })
    await expect.poll(() => readSpawnSceneState(page, createdSpawn.id)).toMatchObject({
      position: { x: 13, z: 12 },
      spawnEntry: { x: 12, y: 13, z: 3 },
    })
    expect(
      Math.abs(Number((await readSpawnSceneState(page, createdSpawn.id)).groundY) - 3)
    ).toBeLessThan(0.1)
    expect(
      (await readSpawnSceneState(page, createdSpawn.id)).metadataReferences
    ).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: createdSpawn.id, x: 12, y: 13, z: 3 }),
    ]))

    await page.keyboard.press('Escape')
    await selectAdvancedSpawn(page, createdSpawn.id)
    await expect(spawnX).toHaveValue('12')
    await expect(spawnY).toHaveValue('13')
    await expect(spawnZ).toHaveValue('3')

    await page.evaluate(() => {
      const zoneController = (window as any).gameController.ZoneController
      zoneController.pickRaycastForLoc = (callback: (location: object) => void) => {
        callback({ x: 20, y: 4, z: 30 })
      }
    })
    const raycastMoveResponse = page.waitForResponse(response =>
      response.url().endsWith(`/api/v1/sage-edit/spawn_2/${createdSpawn.id}`) &&
      response.request().method() === 'PATCH' &&
      response.status() === 200
    )
    await page.getByText('Move [R]').click()
    expect(await (await raycastMoveResponse).json()).toMatchObject({
      id: createdSpawn.id,
      x : 30,
      y : 20,
      z : 4,
    })
    await expect.poll(() => readSpawnSceneState(page, createdSpawn.id)).toMatchObject({
      position: { x: 20, z: 30 },
      spawnEntry: { x: 30, y: 20, z: 4 },
    })
    expect(
      Math.abs(Number((await readSpawnSceneState(page, createdSpawn.id)).groundY) - 4)
    ).toBeLessThan(0.1)

    const firstWaypointResponse = page.waitForResponse(response =>
      response.url().endsWith('/api/v1/sage-edit/grid_entry') &&
      response.request().method() === 'POST' && response.status() === 200
    )
    await page.getByRole('button', { name: 'Add grid waypoint' }).click()
    const { grid: createdGrid, point: firstWaypoint } = await (await firstWaypointResponse).json()
    const linkedSpawn = await page.request.get(`${previewBaseUrl}/api/v1/spawn_2/${createdSpawn.id}`)
    expect(await linkedSpawn.json()).toMatchObject({
      id      : createdSpawn.id,
      pathgrid: createdGrid.id,
    })
    expect(firstWaypoint).toMatchObject({
      gridid: createdGrid.id,
      number: 1,
      x     : 30,
      y     : 20,
      z     : 4,
    })

    const secondWaypointResponse = page.waitForResponse(response =>
      response.url().endsWith('/api/v1/sage-edit/grid_entry') &&
      response.request().method() === 'POST' &&
      response.status() === 200
    )
    await page.getByRole('button', { name: 'Add grid waypoint' }).click()
    expect((await (await secondWaypointResponse).json()).point).toMatchObject({
      gridid: createdGrid.id,
      number: 2,
      x     : 45,
      y     : 20,
      z     : 4,
    })
    const deleteWaypointButton = page.getByRole('button', {
      name: 'Delete grid waypoint',
    })
    await expect(deleteWaypointButton).toBeEnabled()
    const deleteWaypointResponse = page.waitForResponse(response =>
      response.url().endsWith('/api/v1/sage-edit/grid_entry') &&
      response.request().method() === 'POST' && response.request().postDataJSON().action === 'delete' &&
      response.status() === 200
    )
    await deleteWaypointButton.click()
    await deleteWaypointResponse
    await expect(deleteWaypointButton).toBeDisabled()
    const remainingWaypoints = await page.request.get(
      `${previewBaseUrl}/api/v1/grid_entries?where=gridid__${createdGrid.id}.zoneid__${createdGrid.zoneid}`
    )
    expect(await remainingWaypoints.json()).toMatchObject([{
      gridid: createdGrid.id, zoneid: createdGrid.zoneid, number: 1, x: 30, y: 20, z: 4,
    }])

    await page.getByText('Add/Edit Spawn Entries').click()
    const entryDialog = page.locator('[role="dialog"]').filter({
      hasText: 'Add/Edit Spawn Entries',
    })
    await expect(entryDialog).toBeVisible()
    await entryDialog.locator('input[type="number"]').first().fill('50')
    const addEntryInput = page.locator('input#add-new-spawn')
    const entryNpcSearchResponse = page.waitForResponse(response =>
      response.url().includes('/api/v1/npc_types') && response.status() === 200
    )
    await addEntryInput.fill('Sage Validation Dark Elf befallen')
    await entryNpcSearchResponse
    await page.getByRole('option', { name: /Sage Validation Dark Elf befallen.*Lv\./ }).click()
    await entryDialog.locator('input[type="number"]').last().fill('50')
    const addAssociationResponse = page.waitForResponse(response =>
      response.url().endsWith('/api/v1/sage-edit/spawnentry') &&
      response.request().method() === 'POST' &&
      response.status() === 200
    )
    await entryDialog.getByText('Save', { exact: true }).click()
    await addAssociationResponse
    await expect(entryDialog).not.toBeVisible()
    await expect.poll(() => readSpawnSceneState(page, createdSpawn.id), {
      timeout: 20000,
    }).toMatchObject({
      exists         : true,
      selectedSpawnId: createdSpawn.id,
      spawnEntry     : { spawnentries: 2, x: 30, y: 20, z: 4 },
    })
    await expect(page.getByRole('button', { name: 'Add/Edit Spawn Entries (2)' })).toBeVisible()

    await page.getByText('Add/Edit Spawn Entries').click()
    await expect(entryDialog).toBeVisible()
    await entryDialog.locator('input[type="number"]').first().fill('100')
    await entryDialog.locator(
      'button[aria-label="Remove Sage Validation Dark Elf befallen"]'
    ).click()
    const removeAssociationResponse = page.waitForResponse(response =>
      response.url().endsWith('/api/v1/sage-edit/spawnentry') &&
      response.request().method() === 'POST' && response.request().postDataJSON().entries.length === 1 &&
      response.status() === 200
    )
    await entryDialog.getByText('Save', { exact: true }).click()
    await removeAssociationResponse
    await expect.poll(() => readSpawnSceneState(page, createdSpawn.id), {
      timeout: 20000,
    }).toMatchObject({
      exists         : true,
      selectedSpawnId: createdSpawn.id,
      spawnEntry     : { spawnentries: 1, x: 30, y: 20, z: 4 },
    })

    const deleteSpawnResponse = page.waitForResponse(response =>
      response.url().endsWith(`/api/v1/sage-edit/spawn_2/${createdSpawn.id}`) &&
      response.request().method() === 'DELETE' &&
      response.status() === 200
    )
    await page.getByRole('button', { name: 'Delete spawn' }).click()
    const confirmDelete = page.getByRole('dialog', { name: 'Delete Spawn' })
    await expect(confirmDelete).toBeVisible()
    await confirmDelete.getByRole('button', { name: 'Ok' }).click()
    await deleteSpawnResponse
    await expect.poll(() => readSpawnSceneState(page, createdSpawn.id)).toMatchObject({
      controllerCount: 3,
      exists         : false,
      stats          : { loaded: 3, requested: 3 },
    })
    const deletedSpawnList = await page.request.get(
      `${previewBaseUrl}/api/v1/spawn_2s?where=id__${createdSpawn.id}`
    )
    expect(await deletedSpawnList.json()).toEqual([])

    await chooseGameEditorMenuItem(page, 'Spawns')
    await expect(page.getByText('Spawns (3)')).toBeVisible()
    await page.keyboard.press('Escape')

    await page.reload({ waitUntil: 'load' })
    await expect(gameEditor(page)).toBeVisible()
    await selectOriginalBefallen(page)
    await open3DButton(page).click()
    await waitForRealZoneReadiness(page)
    await expect.poll(() => readSpawnSceneState(page, createdSpawn.id)).toMatchObject({
      controllerCount: 3,
      exists         : false,
    })
    expect(await page.evaluate(() => (
      (window as any).__spireSageLastZoneValidation?.spawns?.placement ?? null
    ))).toMatchObject({
      expectedCount          : 3,
      loadedCount            : 3,
      missingVisualCount     : 0,
      nonFinitePlacementCount: 0,
      pass                   : true,
      positionMismatchCount  : 0,
      staleReferenceCount    : 0,
    })
  })

  test('distinguishes rejected spawn transactions from a lost response and keeps the draft', async ({ page }) => {
    const errors = await openBefallen(page)
    const base = previewBaseUrl + '/api/v1'
    const [first] = await (await page.request.get(base + '/spawn_2s?where=zone__befallen&includes=Spawnentries.NpcType')).json()
    const npc = first.spawnentries[0].npc_type
    let creates = 0
    await page.route(base + '/sage-edit/spawn_2', route => ++creates === 1
      ? route.fulfill({ status: 409, json: { error: 'Selected NPC no longer exists' } })
      : route.abort('failed'))
    await chooseGameEditorMenuItem(page, 'Spawns')
    const input = page.getByRole('combobox', { name: 'NPC for New Spawn' })
    await input.fill(String(npc.id))
    await page.getByRole('option', { name: new RegExp('#' + npc.id) }).click()
    const add = page.getByRole('button', { name: 'Add Spawn', exact: true })
    const place = async () => {
      await add.click()
      await expect(page.locator('.raycast-tooltip')).toBeVisible()
      const hit = await visibleTerrain(page)
      await page.mouse.click(hit.clientX, hit.clientY)
      await expect(add).toBeEnabled()
    }
    await place()
    await expect(page.getByText('Selected NPC no longer exists')).toBeVisible()
    await expect(page.getByText(/Could not confirm spawn creation/)).toHaveCount(0)
    await expect(input).toHaveValue(new RegExp('#' + npc.id))
    await place()
    await expect(page.getByText(/Could not confirm spawn creation/)).toBeVisible()
    expect(creates).toBe(2)
    await page.getByRole('button', { name: 'Done', exact: true }).click()

    await selectAdvancedSpawn(page, first.id)
    await page.getByRole('button', { name: /Add\/Edit Spawn Entries/ }).click()
    const dialog = page.getByRole('dialog', { name: 'Add/Edit Spawn Entries' })
    const chance = dialog.getByLabel(npc.name + ' chance', { exact: true })
    const save = dialog.getByRole('button', { name: 'Save', exact: true })
    await chance.fill('43')
    await page.route(base + '/sage-edit/spawnentry', route =>
      route.fulfill({ status: 400, json: { error: 'Invalid entry weight' } }))
    await save.click()
    await expect(page.getByText('Invalid entry weight')).toBeVisible()
    await expect(page.getByText(/Could not confirm the spawn entries/)).toHaveCount(0)
    await expect(save).toBeEnabled()
    await expect(chance).toHaveValue('43')
    expect(errors).toEqual([])
  })

  test('installs a first visual at the edited position and discards deleted models during loading', async ({ page }) => {
    const errors = await openBefallen(page)
    const base = previewBaseUrl + '/api/v1'
    const [first, second] = await (await page.request.get(base + '/spawn_2s?where=zone__befallen')).json()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await chooseGameEditorMenuItem(page, 'Settings')
    const show = settings.getByRole('checkbox', { name: 'Show Spawns' })
    await show.uncheck()
    await page.evaluate(async (rows) => {
      const actors = (window as any).gameController.SpawnController
      for (const row of rows) await actors.deleteSpawn(row)
      const original = actors.groupSpawnsByModel
      const gate = new Promise<void>(resolve => { actors.releaseModels = resolve })
      actors.groupSpawnsByModel = async function (...args: any[]) {
        const grouped = await original.apply(this, args)
        this.groupSpawnsByModel = original
        this.waitingForModels = true
        await gate
        return grouped
      }
    }, [first, second])
    try {
      await show.check()
      await settings.getByRole('button', { name: 'Done' }).click()
      await page.waitForFunction(() => (window as any).gameController.SpawnController.waitingForModels)
      await chooseGameEditorMenuItem(page, 'Spawns')
      const row = page.getByRole('row').filter({ hasText: '#' + first.id })
      await row.getByRole('button', { name: 'Edit' }).click()
      await openSpawnDetails(page)
      const x = page.getByLabel('Spawn X', { exact: true })
      const saved = page.waitForResponse(base + '/sage-edit/spawn_2/' + first.id)
      await x.fill('-37.25')
      await x.press('Enter')
      expect(await (await saved).json()).toMatchObject({ id: first.id, x: -37.25 })
      expect((await readSpawnSceneState(page, first.id)).exists).toBe(false)
      await page.evaluate(row => (window as any).gameController.SpawnController.deleteSpawn(row), second)
    } finally {
      await page.evaluate(() => (window as any).gameController.SpawnController.releaseModels())
    }
    await expect.poll(() => readSpawnSceneState(page, first.id)).toMatchObject({
      exists: true, position: { z: -37.25 }, spawnEntry: { x: -37.25 },
    })
    await page.waitForFunction(() => !(window as any).gameController.SpawnController.spawnUpdates.size)
    expect((await readSpawnSceneState(page, second.id)).exists).toBe(false)
    expect(errors).toEqual([])
  })

  test('keeps a pending NPC swap and a reverted placement during an overlapping spawn reload', async ({ page }) => {
    const errors = await openBefallen(page)
    const [first, second] = await (await page.request.get(previewBaseUrl +
      '/api/v1/spawn_2s?where=zone__befallen&includes=Spawnentries.NpcType')).json()
    const alternative = second.spawnentries[0]
    expect(alternative.npc_id).not.toBe(first.spawnentries[0].npc_id)
    const result = await page.evaluate(async ({ first, second, alternative }) => {
      const actors = (window as any).gameController.SpawnController
      await actors.deleteSpawn(first)
      await actors.deleteSpawn(second)
      const selected = { ...first, spawnentries: [...first.spawnentries, alternative] }
      const resolveModel = actors.resolveAvailableSpawnModel
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      actors.resolveAvailableSpawnModel = async function (npc: any) {
        this.resolveAvailableSpawnModel = resolveModel
        await gate
        return resolveModel.call(this, npc)
      }
      const swap = actors.updateSpawn(selected, alternative.npc_id)
      let premature
      try {
        const reload = actors.addSpawns([first, second], true)
        actors.syncPendingSpawns([selected, { ...second, x: second.x + 98 }])
        actors.syncPendingSpawns([selected, second])
        await reload
        premature = Boolean(actors.spawns[first.id])
      } finally {
        release()
        actors.resolveAvailableSpawnModel = resolveModel
        await swap
      }
      const visual = actors.spawns[second.id]
      return {
        premature, npc: actors.spawns[first.id]?.spawnEntry.npcTypeId,
        placement: visual?.spawnEntry.x, rendered: visual?.rootNode.position.z, pending: actors.spawnUpdates.size,
      }
    }, { first, second, alternative })
    expect(result).toEqual({
      premature: false, npc: alternative.npc_id, placement: second.x, rendered: second.x, pending: 0,
    })
    expect(errors).toEqual([])
  })

  test('keeps spawn saves and selection consistent through rapid edits and failed requests', async ({ page }) => {
    const errors = await openBefallen(page)
    const rows = await (await page.request.get(`${previewBaseUrl}/api/v1/spawn_2s?where=zone__befallen`)).json()
    const [first, second] = rows
    const getSpawn = async () => (await (await page.request.get(
      `${previewBaseUrl}/api/v1/spawn_2s?where=id__${first.id}`)).json())[0]
    const x = page.getByRole('spinbutton', { name: 'Spawn X' })
    await page.keyboard.press('r')
    await expect(page.locator('.raycast-tooltip')).toHaveCount(0)
    await chooseGameEditorMenuItem(page, 'Spawns')
    const row = page.getByRole('row').filter({ hasText: `#${first.id}` })
    await expect(row).toContainText(`X: ${first.x}, Y: ${first.y}, Z: ${first.z}`)
    await row.getByRole('button', { name: 'Edit' }).click()
    await openSpawnDetails(page)
    await expect(x).toHaveValue(String(first.x))
    await expect(page.getByRole('combobox', { name: new RegExp('Group #' + first.spawngroup_id) })).toBeVisible()
    await x.focus()
    await page.keyboard.press('r')
    await expect(page.locator('.raycast-tooltip')).toHaveCount(0)
    await x.fill('')
    await x.pressSequentially('-33.75')
    await selectAdvancedSpawn(page, second.id)
    await expect(x).toHaveValue(String(second.x))
    await expect.poll(getSpawn).toMatchObject({ x: -33.75, y: first.y })
    await expect.poll(() => readSpawnSceneState(page, first.id)).toMatchObject({
      position: { x: first.y, z: -33.75 },
    })

    await selectAdvancedSpawn(page, first.id)
    await expect(x).toHaveValue('-33.75')
    let release: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    let fail!: () => void
    const rejection = new Promise<void>(resolve => { fail = resolve })
    const writes: number[] = []
    await page.route(`**/api/v1/sage-edit/spawn_2/${first.id}`, async route => {
      if (route.request().method() !== 'PATCH') return route.continue()
      const payload = route.request().postDataJSON().changes
      writes.push(payload.x)
      if (payload.x === 88) await blocked
      if (payload.x === 99) {
        await rejection
        return route.fulfill({ status: 500, json: { error: 'write failed' } })
      }
      await route.continue()
    })
    try {
      await x.fill('88')
      await expect.poll(() => writes).toEqual([88])
      await x.fill('-33.75')
    } finally {
      release!()
    }
    await expect.poll(() => writes).toEqual([88, -33.75])
    await expect.poll(getSpawn).toMatchObject({ x: -33.75 })
    try {
      await x.fill('99')
      await expect.poll(() => writes).toEqual([88, -33.75, 99])
      await x.fill('100')
      await x.fill('101')
    } finally {
      fail()
    }
    await expect(page.getByText(/Restored saved values/)).toBeVisible()
    await expect(x).toHaveValue('-33.75')
    expect(writes).toEqual([88, -33.75, 99])
    await expect.poll(() => readSpawnSceneState(page, first.id)).toMatchObject({ position: { z: -33.75 } })
    await page.getByLabel('Facing', { exact: true }).fill('128')
    await page.getByLabel('Respawn (s)').fill('720')
    await page.getByLabel('Variance (s)').fill('15')
    await page.getByRole('button', { name: 'Close spawn editor' }).click()
    await expect.poll(getSpawn).toMatchObject({ x: -33.75, heading: 128, respawntime: 720, variance: 15 })
    expect(await page.evaluate(id =>
      (window as any).gameController.SpawnController.spawns[id].rootNode.rotation.y, first.id)
    ).toBeCloseTo(-Math.PI / 2)
    expect(errors).toEqual([])
  })

  test('edits scoped waypoint coordinates and releases path resources after every selection', async ({ page }) => {
    const errors = await openBefallen(page)
    const gridSpawn = await page.evaluate(() => Object.values((window as any).gameController.SpawnController.spawns)
      .map((visual: any) => visual.spawnEntry).find((spawn: any) => spawn.pathgrid))
    const resources = () => page.evaluate(() => {
      const { SpawnController: spawns, ZoneController: { scene } } = (window as any).gameController
      return {
        labels: spawns.dynamicPlanes.length,
        path: scene.meshes.filter((mesh: any) => mesh.id === 'spawn-path').length,
        materials: scene.materials.filter((mat: any) => /^(tubeMaterial|labelMat)/.test(mat.name)).length,
        textures: scene.textures.filter((tex: any) => /^dynamicTexture\d+$/.test(tex.name)).length,
      }
    })
    const baseline = await resources()
    const waypoint = page.getByLabel('Waypoint X', { exact: true })
    for (let i = 0; i < 4; i++) {
      await selectAdvancedSpawn(page, gridSpawn.id)
      await expect(waypoint).toBeVisible()
      await expect.poll(resources).toMatchObject({ labels: 2, path: 1 })
      await page.keyboard.press('Escape')
      await expect.poll(resources).toEqual(baseline)
    }
    await selectAdvancedSpawn(page, gridSpawn.id)
    const update = page.waitForRequest(request =>
      request.method() === 'PATCH' && request.url().includes('/grid_entry/'))
    await waypoint.fill('-17.625')
    await waypoint.press('Enter')
    const request = await update
    expect(request.url()).toContain('/sage-edit/grid_entry/' + gridSpawn.pathgrid)
    expect(request.postDataJSON()).toMatchObject({
      expected: { number: 1, zoneid: gridSpawn.grid[0].zoneid }, changes: { x: -17.625 },
    })
    await expect(waypoint).toHaveValue('-17.625')
    await page.getByRole('button', { name: 'Next waypoint' }).click()
    await expect(waypoint).toHaveValue(String(gridSpawn.grid[1].x))
    await page.getByRole('button', { name: 'Previous waypoint' }).click()
    await expect(waypoint).toHaveValue('-17.625')
    await page.getByRole('combobox', { name: /Wander Type/ }).click()
    const typeUpdate = page.waitForRequest(request =>
      request.method() === 'PATCH' && request.url().includes('/grid/'))
    await page.getByRole('option', { name: 'Patrol' }).click()
    const gridRequest = await typeUpdate
    expect(gridRequest.postDataJSON()).toMatchObject({
      expected: { zoneid: gridSpawn.grid[0].zoneid }, changes: { type: 3 },
    })
    await expect(waypoint).toBeEnabled()
    await waypoint.fill('-17.75')
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    await page.route('**/sage-edit/grid_entry/' + gridSpawn.pathgrid, async route => {
      await pending
      return route.continue()
    }, { times: 1 })
    try {
      const saving = page.waitForRequest(req => req.method() === 'PATCH' && req.url().includes('/grid_entry/'))
      await page.getByRole('button', { name: 'Move waypoint' }).click()
      await saving
      await expect(page.locator('.raycast-tooltip')).toHaveCount(0)
    } finally {
      release()
    }
    await expect(page.locator('.raycast-tooltip')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(page.locator('.raycast-tooltip')).toHaveCount(0)
    await expect(waypoint).toHaveValue('-17.75')
    await page.keyboard.press('Escape')
    await expect.poll(resources).toEqual(baseline)
    expect(errors).toEqual([])
  })


  test('exports terrain as binary STL and GLB without editing the scene or exporting helpers', async ({ page }) => {
    const errors = await openBefallen(page)
    page.on('console', message => {
      if (message.text().includes('without optimization')) errors.push(message.text())
    })
    const sceneState = () => page.evaluate(() => {
      const terrain: any[] = [...(window as any).gameController.ZoneController.terrainMeshes]
      return {
        names: terrain.map((mesh) => mesh.name),
        world: terrain.map((mesh) => Array.from(mesh.computeWorldMatrix(true).m)),
        vertices: terrain.map((mesh) => Array.from(mesh.getVerticesData('position').slice(0, 12))),
        indices: terrain.reduce((sum, mesh) => sum + mesh.getTotalIndices(), 0),
      }
    })
    const before = await sceneState()
    expect(before.indices).toBeGreaterThan(0)
    if (process.env.VITE_LOCAL_DEV === 'true') {
      expect(before.names.length).toBeGreaterThan(1)
    } else {
      expect(before.names).toEqual(['zone'])
    }
    const gridId = await page.evaluate(() => Number(Object.keys((window as any).gameController.SpawnController.spawns)[0]))
    await selectAdvancedSpawn(page, gridId)
    await expect(page.getByLabel('Waypoint X')).toBeVisible()
    for (const format of ['STL', 'GLB']) {
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 60000 }),
        page.getByRole('button', { name: 'Export ' + format }).click(),
      ])
      expect(download.suggestedFilename()).toBe('befallen.' + format.toLowerCase())
      const file = await fs.promises.readFile(await download.path())
      await download.delete()
      if (format === 'STL') {
        const triangles = file.readUInt32LE(80)
        expect(triangles).toBe(before.indices / 3)
        expect(file.length).toBe(84 + 50 * triangles)
        expect(Number.isFinite(file.readFloatLE(96))).toBe(true)
      } else {
        expect(inspectZoneGlb(file).triangles).toBe(before.indices / 3)
      }
      await expect(page.getByRole('dialog')).toHaveCount(0)
      expect(await sceneState()).toEqual(before)
    }
    expect(errors).toEqual([])
  })

  test('edits ground items, retains failed drafts and disposes markers on close', async ({ page }) => {
    const errors = await openBefallen(page)
    const base = `${previewBaseUrl}/api/v1`
    const [zone] = await (await page.request.get(`${base}/zones?where=short_name__befallen`)).json()
    const read = async () => (await page.request.get(`${base}/ground_spawns?where=zoneid__${zone.zoneidnumber}`)).json()
    const markers = () => page.evaluate(() => {
      const scene = (window as any).gameController.currentScene
      return {
        markers: scene.meshes.filter((m: any) => m.name === 'ground-item').map((m: any) => m.position.asArray()),
        bounds: scene.meshes.filter((m: any) => m.name === 'ground-bounds').length,
        materials: scene.materials.filter((m: any) => m.name === 'ground-item').length,
      }
    })
    const seed = {
      zoneid: zone.zoneidnumber, item: 8002, name: 'IT64_ACTORDEF', min_x: -4, max_x: 4, min_y: 1, max_y: 2,
      max_z: 5, max_allowed: 1, respawn_timer: 100, heading: 20, min_expansion: -1, max_expansion: -1,
      content_flags: 'rare', content_flags_disabled: null, fix_z: 0, comment: 'other',
    }
    for (const version of [9, -1]) {
      await page.request.put(`${base}/ground_spawn`, { data: { ...seed, version } })
    }
    const open = () => chooseGameEditorMenuItem(page, 'Items')
    const panel = page.getByRole('complementary', { name: 'Ground Items' })
    const button = (name: string) => panel.getByRole('button', { name, exact: true })
    const num = (name: string) => panel.getByRole('spinbutton', { name, exact: true })
    const list = panel.getByRole('combobox', { name: /Ground Items/ })
    const close = () => button('Close Ground Items').click()
    await open()
    await expect(list).toHaveAccessibleName('Ground Items (1)')
    await expect.poll(markers).toMatchObject({ markers: [[1.5, 6, 0]], materials: 1 })
    await button('New Ground Item').click()
    await expect(button('Save')).toBeDisabled()
    await panel.getByRole('combobox', { name: 'Item', exact: true }).fill('ruby')
    await page.getByRole('option', { name: 'Preview Ruby (#8001)' }).click()
    await expect(panel.getByLabel('Model')).toHaveValue('IT63_ACTORDEF')
    await num('X').fill('-10.25')
    await num('Y').fill('17')
    await num('Z').fill('7')
    await button('Save').click()
    await expect(list).toHaveAccessibleName('Ground Items (2)')
    const created = (await read()).find((row: any) => row.item === 8001)
    expect(created).toMatchObject({
      version: zone.version ?? 0, min_x: -10.25, max_x: -10.25, min_y: 17, max_y: 17, max_z: 7, max_allowed: 1,
    })
    await panel.getByLabel('Area', { exact: true }).check()
    await num('Min X').fill('0')
    await expect(button('Save')).toBeDisabled()
    await num('Min X').fill('-15.75')
    await num('Max Allowed').fill('0')
    await num('Max Allowed').blur()
    await expect(num('Max Allowed')).toHaveAttribute('aria-invalid', 'true')
    await expect(num('Max Allowed')).toHaveValue('0')
    await expect(button('Save')).toBeDisabled()
    await num('Max Allowed').fill('2')
    await expect(button('Save')).toBeEnabled()
    await num('Z').fill('1e39')
    await expect(num('Z')).toHaveAttribute('aria-invalid', 'true')
    await expect(button('Save')).toBeDisabled()
    await num('Z').fill('7')
    await expect.poll(markers).toMatchObject({ bounds: 1, markers: [[1.5, 6, 0], [17, 8, -13]] })
    await page.route('**/sage-edit/ground_spawn/' + created.id, route => {
      expect(route.request().method()).toBe('PATCH')
      expect(route.request().postDataJSON().changes).toMatchObject({ min_x: -15.75 })
      return route.fulfill({ status: 500, json: { error: 'rejected' } })
    }, { times: 1 })
    await button('Save').click()
    await expect(page.getByText('Could not save ground item')).toBeVisible()
    await expect(num('Min X')).toHaveValue('-15.75')
    await close()
    await page.getByRole('button', { name: 'Keep editing' }).click()
    await expect(num('Min X')).toHaveValue('-15.75')
    await button('Save').click()
    await expect(button('Save')).toBeDisabled()
    await expect(button('Reset')).toBeEnabled()
    await close()
    await expect.poll(markers).toEqual({ markers: [], bounds: 0, materials: 0 })
    await open()
    await expect(list).toHaveAccessibleName('Ground Items (2)')
    await list.click()
    await page.getByRole('option', { name: /Preview Ruby/ }).click()
    await expect(num('Min X')).toHaveValue('-15.75')
    await expect(num('Max Allowed')).toHaveValue('2')
    await button('Teleport').click()
    await button('Delete').click()
    await page.getByRole('dialog').getByRole('button', { name: /Cancel/i }).click()
    await expect(num('Min X')).toBeVisible()
    await button('Delete').click()
    await page.getByRole('dialog').getByRole('button', { name: /OK|Confirm/i }).click()
    await expect(list).toHaveAccessibleName('Ground Items (1)')
    await close()
    expect((await read()).map(({ id, ...row }: any) => row)).toEqual([9, -1].map(version => ({ ...seed, version })))
    await expect.poll(markers).toEqual({ markers: [], bounds: 0, materials: 0 })
    expect(errors).toEqual([])
  })

  test('previews the selected ground model and keeps markers for areas and missing models', async ({ page }) => {
    test.skip(!fs.existsSync(path.join(clientFixture, 'gequip.s3d')), 'requires the local equipment archive')
    const errors = await openBefallen(page)
    const conversions: string[] = []
    page.on('request', request => {
      const url = new URL(request.url())
      const file = url.searchParams.get('path')?.replaceAll('\\', '/').toLowerCase()
      if (url.pathname.endsWith('/write-file') && file?.includes('/eqsage/items/')) {
        conversions.push(file.split('/').pop()!)
      }
    })
    const inspect = () => page.evaluate(() => {
      const scene = (window as any).gameController.currentScene
      const matches = (name: string) => scene.meshes.filter((mesh: any) => mesh.name === name)
      const models = matches('ground-item-preview')
      const mesh = models[0]
      return {
        models: models.length, markers: matches('ground-item').length, bounds: matches('ground-bounds').length,
        ready: !!mesh?.isReady(true) && mesh.getTotalVertices() > 0 &&
          mesh.material.getActiveTextures().some((texture: any) => texture.isReady()),
        position: mesh?.position.asArray(), heading: mesh?.rotation.y,
      }
    })
    await chooseGameEditorMenuItem(page, 'Items')
    const panel = page.getByRole('complementary', { name: 'Ground Items' })
    const number = (name: string) => panel.getByRole('spinbutton', { name, exact: true })
    await panel.getByRole('button', { name: 'New Ground Item' }).click()
    await panel.getByRole('combobox', { name: 'Item', exact: true }).fill('ruby')
    await page.getByRole('option', { name: 'Preview Ruby (#8001)' }).click()
    await number('X').fill('-194')
    await number('Y').fill('-812')
    await number('Z').fill('-68')
    const bag = { models: 1, markers: 0, ready: true, position: [-812, -68, -194] }
    await expect.poll(inspect, { timeout: 12000 }).toMatchObject(bag)
    await number('Heading').fill('128')
    await expect.poll(async () => (await inspect()).heading).toBeCloseTo(3 * Math.PI / 2, 5)
    await panel.getByRole('button', { name: 'Teleport' }).click()
    await expect.poll(() => page.evaluate(() => {
      const scene = (window as any).gameController.currentScene
      const mesh = scene.getMeshByName('ground-item-preview')
      const box = mesh.getBoundingInfo().boundingBox
      const y = box.vectorsWorld.map((v: any) =>
        v.constructor.TransformCoordinates(v, scene.getTransformMatrix()).y)
      return (Math.max(...y) - Math.min(...y)) / 2
    })).toBeGreaterThan(0.2)
    await panel.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(panel.getByRole('button', { name: 'Delete' })).toBeVisible()
    await expect.poll(inspect).toMatchObject(bag)
    await panel.getByLabel('Area', { exact: true }).check()
    await number('Min X').fill('-200')
    await expect.poll(inspect).toMatchObject({ markers: 1, bounds: 1, models: 0 })
    await panel.getByLabel('Area', { exact: true }).uncheck()
    await expect.poll(inspect).toMatchObject(bag)
    await panel.getByLabel('Model').fill('MISSING_ACTORDEF')
    await expect.poll(inspect).toMatchObject({ markers: 1, bounds: 0, models: 0 })
    await panel.getByRole('button', { name: 'Reset' }).click()
    await expect.poll(inspect).toMatchObject(bag)
    await panel.getByRole('button', { name: 'Close Ground Items' }).click()
    await expect.poll(inspect).toMatchObject({ markers: 0, bounds: 0, models: 0 })
    expect(conversions).toEqual(fs.existsSync(path.join(clientFixture, 'eqsage/items/it63.glb')) ? [] : ['it63.glb'])
    expect(errors).toEqual([])
  })

  test('keeps the zone actions clear of the compass and tool rail on short and narrow screens', async ({ page }) => {
    const errors = await openBefallen(page)
    for (const width of [320, 390, 600, 940, 1024]) {
      await page.setViewportSize({ width, height: 720 })
      const bar = page.getByRole('banner')
      await expect.poll(() => bar.locator('button:visible').evaluateAll(buttons => buttons.filter(button => {
        const rect = button.getBoundingClientRect()
        return button.scrollWidth > button.clientWidth + 1 || rect.right > innerWidth ||
          !button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
      }).map(button => [innerWidth, button.getAttribute('aria-label'), button.clientWidth, button.scrollWidth]))).toEqual([])
    }
    await page.getByRole('button', { name: 'Game Editor menu', exact: true }).click()
    const buttons = page.locator('.zone-buttons button')
    await expect(buttons).toHaveCount(4)
    for (const name of ['Back to map', 'Reload', 'Export GLB', 'Export STL']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible()
    }
    const actionsFit = () => buttons.evaluateAll(nodes => {
      const compass = document.querySelector('[aria-label="Compass"]')?.getBoundingClientRect()
      return nodes.every(button => {
        const { left, top, bottom, right, width, height } = button.getBoundingClientRect()
        return button.scrollWidth <= button.clientWidth + 1 &&
          (!compass || right <= compass.left || top >= compass.bottom) &&
          [left + 2, left + width / 2, right - 2].every(x =>
            button.contains(document.elementFromPoint(x, bottom - height / 2)))
      })
    })
    await expect(page.getByLabel('Compass', { exact: true })).toBeVisible()
    for (const [width, height] of [[320, 568], [550, 376], [761, 640]]) {
      await page.setViewportSize({ width, height })
      await expect.poll(actionsFit).toBe(true)
    }
    await chooseGameEditorMenuItem(page, 'Doors')
    await expect(page.getByRole('complementary', { name: 'Doors' })).toBeVisible()
    for (const [width, height] of [[761, 640], [320, 568], [568, 320], [812, 375]]) {
      await page.setViewportSize({ width, height })
      await expect.poll(actionsFit, { message: `Toolbar with drawer at ${width} × ${height}` }).toBe(true)
    }
    expect(errors).toEqual([])
  })

  test('keeps the scene, list actions and placement picks usable above a narrow editor', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 })
    const errors = await openBefallen(page)
    await chooseGameEditorMenuItem(page, 'Spawns')
    const table = page.getByRole('table', { name: 'Zone spawns' })
    const row = table.getByRole('row').filter({ hasText: 'Erudite' })
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 800 })
      await expect.poll(() => table.evaluate(t => t.parentElement!.scrollWidth - t.parentElement!.clientWidth))
        .toBeLessThanOrEqual(1)
      await expect(row.getByRole('button', { name: 'Edit' })).toBeInViewport({ ratio: 1 })
      await expect(row.getByRole('button', { name: 'Teleport' })).toBeInViewport({ ratio: 1 })
    }
    await row.getByRole('button', { name: 'Edit' }).click()
    await openSpawnDetails(page)
    const canvas = page.locator('#renderCanvas')
    const stage = () => canvas.evaluate(node => {
      const { canvas, engine } = (window as any).gameController
      const box = node.getBoundingClientRect()
      const panel = document.querySelector('aside')!.getBoundingClientRect()
      return {
        fits: box.bottom <= panel.top + 1 && box.right <= innerWidth && box.width > 280 && box.height > 280,
        sized: Math.abs(engine.getRenderWidth() - box.width * devicePixelRatio) <= 1 &&
          Math.abs(engine.getRenderHeight() - box.height * devicePixelRatio) <= 1,
        visible: document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === canvas,
      }
    })
    const usable = { fits: true, sized: true, visible: true }
    await expect.poll(stage).toEqual(usable)
    await page.getByRole('button', { name: 'Focus spawn' }).click()
    await page.getByRole('button', { name: 'Move [R]', exact: true }).click()
    const hit = await visibleTerrain(page)
    const patch = page.waitForRequest(req => req.method() === 'PATCH' && /\/spawn_2\/\d+$/.test(req.url()))
    await page.mouse.click(hit.clientX, hit.clientY)
    const changes = (await patch).postDataJSON().changes
    for (const axis of ['x', 'y', 'z'] as const) expect(changes[axis]).toBeCloseTo(hit[axis], 3)
    await page.getByRole('button', { name: 'Close spawn editor' }).click()
    await expect.poll(() => canvas.evaluate(node => node.clientHeight)).toBe(800)
    await chooseGameEditorMenuItem(page, 'Doors')
    const doors = page.getByRole('complementary', { name: 'Doors' })
    await doors.getByRole('combobox', { name: /Placed Doors/ }).click()
    await page.getByRole('option', { name: /DOOR1/ }).click()
    await doors.getByRole('button', { name: 'Teleport' }).click()
    await expect.poll(stage).toEqual(usable)
    const doorInView = () => canvas.evaluate(node => {
      const { currentScene, ZoneController } = (window as any).gameController
      const camera = currentScene.activeCamera
      const V = camera.position.constructor
      const rect = node.getBoundingClientRect()
      const bounds = ZoneController.doorNode.getChildren()[0].getBoundingInfo().boundingBox
      return [bounds.centerWorld, ...bounds.vectorsWorld].every(point => {
        const p = V.TransformCoordinates(point, currentScene.getTransformMatrix())
        return document.elementFromPoint(rect.left + (1 + p.x) * rect.width / 2,
          rect.top + (1 - p.y) * rect.height / 2) === node
      })
    })
    const pose = (which: 'camera' | 'previousView') => page.evaluate(key => {
      const view = (window as any).gameController.CameraController[key]
      return [...view.position.asArray(), ...view.rotation.asArray()]
    }, which)
    const previous = await pose('previousView')
    for (const [width, height] of [[650, 800], [768, 1024]]) {
      await page.setViewportSize({ width, height })
      await expect.poll(stage).toEqual(usable)
      await expect.poll(doorInView).toBe(true)
    }
    for (const [width, height] of [[980, 720], [1280, 720]]) {
      await page.setViewportSize({ width, height })
      await expect.poll(() => canvas.evaluate(node => [node.clientWidth, node.clientHeight])).toEqual([width, height])
      await expect.poll(doorInView).toBe(true)
      expect(await pose('previousView')).toEqual(previous)
    }
    await page.setViewportSize({ width: 390, height: 800 })
    await expect.poll(stage).toEqual(usable)
    await expect.poll(doorInView).toBe(true)
    const focused = await pose('camera')
    await page.mouse.move(230, 260)
    await page.mouse.down({ button: 'right' })
    await page.mouse.move(260, 240, { steps: 4 })
    await page.mouse.up({ button: 'right' })
    await expect.poll(() => pose('camera')).not.toEqual(focused)
    const manual = await pose('camera')
    await page.setViewportSize({ width: 1280, height: 720 })
    await expect.poll(() => canvas.evaluate(node => node.clientWidth)).toBe(1280)
    expect(await pose('camera')).toEqual(manual)
    expect(errors).toEqual([])
  })

  test.describe('fractional display scaling', () => {
    test.use({ deviceScaleFactor: 1.5 })

    test('rounds the docked canvas once in device pixels', async ({ page }) => {
      const errors = await openBefallen(page)
      await chooseGameEditorMenuItem(page, 'Doors')
      const canvas = page.locator('#renderCanvas')
      for (const [width, height] of [[768, 1024], [390, 896], [1280, 720]]) {
        await page.setViewportSize({ width, height })
        await expect.poll(() => canvas.evaluate(node => {
          const { engine } = (window as any).gameController
          const box = node.getBoundingClientRect()
          return [
            engine.getRenderWidth() - Math.round(box.width * devicePixelRatio),
            engine.getRenderHeight() - Math.round(box.height * devicePixelRatio),
          ]
        })).toEqual([0, 0])
      }
      expect(errors).toEqual([])
    })
  })

  test('keeps both sides of a scaled prop visible around a dungeon corner', async ({ page }) => {
    test.skip(!fs.existsSync(path.join(clientFixture, 'eqsage', 'objects', 'accldrn301.glb')),
      'requires the cauldron model')
    const door = preview.state.doors.find((record: any) => record.zone === 'befallen')
    preview.state.doors.push({
      ...door, id: 99104, doorid: 2, name: 'accldrn301',
      pos_x: 29.132, pos_y: -71.278, pos_z: 0, heading: 0, size: 180,
    })
    await page.setViewportSize({ width: 390, height: 800 })
    const errors = await openBefallen(page)
    await chooseGameEditorMenuItem(page, 'Doors')
    await page.getByRole('combobox', { name: /Placed Doors/ }).click()
    await page.getByRole('option', { name: /accldrn301/i }).click()
    await page.getByRole('button', { name: 'Teleport' }).click()
    const visible = () => page.evaluate(() => {
      const { currentScene: scene, ZoneController: zone } = (window as any).gameController
      const camera = scene.activeCamera
      const mesh = zone.doorNode.getChildren().find((node: any) => node.dataReference?.id === 99104)
      const center = mesh.getBoundingInfo().boundingBox.centerWorld
      const V = camera.position.constructor
      const right = V.Cross(V.Up(), center.subtract(camera.position)).normalize()
      return [-3, 0, 3].every(offset => {
        const ray = camera.getForwardRay()
        center.add(right.scale(offset)).subtractToRef(camera.position, ray.direction)
        ray.direction.normalize()
        const hit = scene.pickWithRay(ray, (m: any) => m === mesh || zone.terrainMeshes.has(m))
        return hit.pickedMesh === mesh
      })
    })
    for (const [width, height] of [[390, 800], [820, 640], [1280, 720]]) {
      await page.setViewportSize({ width, height })
      await expect.poll(visible).toBe(true)
    }
    // A 45-degree turn expands the bounding box of the round body.
    await page.setViewportSize({ width: 390, height: 800 })
    const heading = page.getByRole('spinbutton', { name: 'Door Heading' })
    const saved = page.waitForResponse('**/api/v1/sage-edit/door/99104')
    await heading.fill('64')
    await heading.press('Tab')
    expect((await saved).ok()).toBe(true)
    await expect.poll(() => readDoorSceneState(page, 99104)).toMatchObject({ reference: { heading: 64 } })
    await page.getByRole('button', { name: 'Teleport' }).click()
    await expect.poll(visible).toBe(true)
    expect(errors).toEqual([])
  })

  test.describe('touch editing', () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 800 } })

    test('moves, rotates, scales, cancels and saves a door without a keyboard', async ({ page }) => {
      const errors = await openBefallen(page)
      await page.getByRole('button', { name: 'Game Editor menu', exact: true }).tap()
      await page.getByRole('button', { name: 'Doors', exact: true }).tap()
      await page.getByRole('combobox', { name: /Placed Doors/ }).tap()
      await page.getByRole('option', { name: /DOOR1/ }).tap()
      await page.getByRole('button', { name: 'Teleport' }).tap()
      const transform = page.getByRole('button', { name: /Move\/Rotate\/Scale/ })
      const actions = page.getByRole('group', { name: 'Placement', exact: true })
      const action = (name: string) => actions.getByRole('button', { name, exact: true })
      const id = preview.state.doors.find((door: any) => door.zone === 'befallen').id
      const state = () => readDoorSceneState(page, id)
      const initial = await state()
      const hit = await visibleTerrain(page)
      const edits: string[] = []
      page.on('request', request => {
        if (request.method() === 'PATCH' && request.url().endsWith('/door/' + id)) edits.push(request.url())
      })
      await transform.tap()
      await expect(action('Move')).toHaveAttribute('aria-pressed', 'true')
      await page.touchscreen.tap(hit.clientX, hit.clientY)
      await expect.poll(async () => (await state()).position).not.toEqual(initial.position)
      await action('Cancel').tap()
      await expect(actions).toHaveCount(0)
      expect((await state()).position).toEqual(initial.position)

      const cdp = await page.context().newCDPSession(page)
      const drag = async (x: number, y: number) => {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 220, y: 235 }] })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      }
      await transform.tap()
      await action('Rotate').tap()
      await drag(265, 235)
      await expect.poll(async () => (await state()).rotationYDegrees).toBeCloseTo(initial.rotationYDegrees! + 45)
      await action('Scale').tap()
      await drag(220, 210)
      await expect.poll(async () => (await state()).scale).toBeCloseTo(1.5)
      await page.setViewportSize({ width: 320, height: 568 })
      await expect(action('Save')).toBeInViewport({ ratio: 1 })
      const save = await action('Save').boundingBox()
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [
        { x: save!.x + save!.width / 2, y: save!.y + save!.height / 2 },
      ] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 220, y: 130 }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect(action('Save')).toBeVisible()
      expect(edits).toHaveLength(0)
      const saved = page.waitForResponse(res => res.request().method() === 'PATCH' && res.url().endsWith('/door/' + id))
      await action('Save').tap()
      expect((await saved).ok()).toBe(true)
      await expect(actions).toHaveCount(0)
      await expect.poll(async () => (await state()).reference?.size).toBe(150)
      expect((await state()).reference?.heading).toBeCloseTo((initial.reference!.heading - 64 + 512) % 512)
      expect((await state()).position).toEqual(initial.position)
      await expect(transform).toBeEnabled()
      expect(edits).toHaveLength(1)
      await cdp.detach()
      expect(errors).toEqual([])
    })
  })

  test('separates selectable nameplates for day and night spawns at one location', async ({ page }) => {
    const extraId = 99412
    const original = preview.state.spawns.find((row: any) => row.zone === 'befallen')
    preview.state.spawns.push({ ...original, id: extraId, pathgrid: 0 })
    const errors = await openBefallen(page)
    const initiallyHidden = await page.evaluate(id => {
      const { SpawnController: actors, CameraController: { camera } } = (window as any).gameController
      const position = camera.position.clone()
      camera.position.x += 10000
      actors.setSpawnLOD(80)
      actors.layoutSpawnNameplates()
      const hidden = !actors.spawns[id].rootNode.isEnabled()
      camera.position.copyFrom(position)
      actors.setSpawnLOD(50000)
      return hidden && actors.spawns[id].nameplateMesh.metadata.stackOffset > 0
    }, extraId)
    expect(initiallyHidden).toBe(true)
    await chooseGameEditorMenuItem(page, 'Spawns')
    await page.getByRole('button', { name: 'Edit', exact: true }).first().click()
    await expect(page.getByRole('complementary', { name: 'Spawn editor' })).toBeVisible()
    const label = () => page.evaluate(([id, originalId]) => {
      const gc = (window as any).gameController
      const scene = gc.currentScene
      const actors = gc.SpawnController.spawns
      const other = actors[id].nameplateMesh
      const first = actors[originalId].nameplateMesh
      const rect = scene.getEngine().getRenderingCanvas().getBoundingClientRect()
      const viewport = scene.activeCamera.viewport.toGlobal(rect.width, rect.height)
      const world = other.computeWorldMatrix(true)
      const V = other.position.constructor
      const point = V.Project(V.Zero(), world, scene.getTransformMatrix(), viewport)
      return {
        x: rect.left + point.x, y: rect.top + point.y,
        pickable: [first.isPickable, other.isPickable],
        shared: first !== other && first.material === other.material,
        onCanvas: document.elementFromPoint(rect.left + point.x, rect.top + point.y) ===
          scene.getEngine().getRenderingCanvas(),
        gap: other.getAbsolutePosition().y - first.getAbsolutePosition().y,
        clearance: first.getAbsolutePosition().y - first.metadata.planeHeight * first.parent.scaling.y / 2 -
          actors[originalId].getVisualBounds().maximum.y,
        offset: other.metadata.stackOffset,
        positions: [first.parent.position.asArray(), other.parent.position.asArray()],
      }
    }, [extraId, original.id])
    await expect.poll(async () => (await label()).pickable).toEqual([true, true])
    const before = await label()
    expect(before.positions[0]).toEqual(before.positions[1])
    expect(before.gap).toBeGreaterThan(0.4)
    expect(before.clearance).toBeGreaterThan(0.1)
    expect(before.shared).toBe(true)
    expect(before.onCanvas).toBe(true)
    await page.mouse.click(before.x, before.y)
    await expect(page.getByRole('heading', { name: 'Spawn #' + extraId })).toBeVisible()
    await openSpawnDetails(page)
    await page.getByLabel('Spawn X', { exact: true }).fill('49')
    await expect.poll(async () => (await label()).pickable).toEqual([false, false])
    expect((await label()).offset).toBe(0)
    await page.getByLabel('Spawn X', { exact: true }).press('Enter')
    await expect.poll(() => preview.state.spawns.find((row: any) => row.id === extraId)?.x).toBe(49)
    await page.getByRole('button', { name: 'Delete spawn' }).click()
    await page.getByRole('dialog', { name: 'Delete Spawn' }).getByRole('button', { name: 'Ok' }).click()
    await expect.poll(() => page.evaluate(([id, originalId]) => {
      const { SpawnController: { spawns }, currentScene } = (window as any).gameController
      const original = spawns[originalId].nameplateMesh
      return !spawns[id] && currentScene.materials.includes(original.material) &&
        currentScene.textures.includes(original.material.diffuseTexture) &&
        original.material.diffuseTexture.isReady() && !original.isPickable
    }, [extraId, original.id])).toBe(true)
    expect(errors).toEqual([])
  })

  test('preserves terrain contact through timer and heading edits and a rejected move', async ({ page }) => {
    const errors = await openBefallen(page)
    const [spawn] = await (await page.request.get(`${previewBaseUrl}/api/v1/spawn_2s?where=zone__befallen`)).json()
    await selectAdvancedSpawn(page, spawn.id)
    const placement = () => page.evaluate(id => {
      const visual = (window as any).gameController.SpawnController.spawns[id]
      const { position, metadata } = visual.rootNode
      return {
        originalZ: position.y - metadata.groundOffsetY,
        floor: metadata.spawnGroundY,
        feet: visual.getGroundReferenceWorldY(),
        // The selection ribbon has a raised ridge. Its lower edge sits on this flat floor.
        ring: (window as any).gameController.SpawnController.targetRing.getBoundingInfo().boundingBox.minimumWorld.y,
      }
    }, spawn.id)
    const initial = await placement()
    expect(initial.floor).toBeLessThan(spawn.z - 1)
    expect(initial.ring).toBeCloseTo(initial.floor + 0.08, 2)
    for (const [label, value] of [['Respawn (s)', '1220'], ['Facing', '128']]) {
      const saved = page.waitForResponse(r => r.request().method() === 'PATCH' && r.url().endsWith('/spawn_2/' + spawn.id))
      await page.getByRole('spinbutton', { name: label, exact: true }).fill(value)
      expect((await saved).ok()).toBe(true)
      const current = await placement()
      expect(current.floor).toBe(initial.floor)
      expect(current.ring).toBeCloseTo(current.floor + 0.08, 2)
      expect(current.originalZ).toBeCloseTo(spawn.z, 4)
      expect(Math.abs(current.feet - initial.floor)).toBeLessThan(0.25)
    }
    await page.route('**/spawn_2/' + spawn.id, route => route.request().method() === 'PATCH'
      ? route.fulfill({ status: 500, json: { error: 'rejected' } })
      : route.continue())
    const z = page.getByLabel('Spawn Z', { exact: true })
    await z.fill('12')
    await expect(z).toHaveValue(String(spawn.z))
    await expect.poll(async () => (await placement()).floor).toBe(initial.floor)
    expect((await placement()).originalZ).toBeCloseTo(spawn.z, 4)
    expect(errors).toEqual([])
  })

  test('keeps breakable props intact when targeting them and preserves their action clips', async ({ page }) => {
    test.skip(!['box', 'vas'].every(model => fs.existsSync(path.join(clientFixture, model + '_chr.s3d'))),
      'requires breakable character archives')
    const row = preview.state.spawns.find((s: any) => s.zone === 'befallen')
    const entry = preview.state.spawnentries.find((e: any) => e.spawngroup_id === row.spawngroup_id)
    const npc = preview.state.npcTypes.find((n: any) => n.id === entry.npc_id)
    Object.assign(npc, { race: 376, gender: 2, texture: 0, name: 'a_wooden_box' })
    const id = 22579
    preview.state.spawns.push({ ...row, id, x: row.x + 9, spawngroup_id: id })
    preview.state.spawnentries.push({ ...entry, spawngroup_id: id, npc_id: id, chance: 100 })
    preview.state.npcTypes.push({ ...npc, id, race: 379, name: 'a_clay_vase' })
    const errors = await openBefallen(page)
    const result = await page.evaluate(async () => {
      const actors = (window as any).gameController.SpawnController
      const props = Object.values(actors.spawns).filter((s: any) => ['box', 'vas'].includes(s.modelName)) as any[]
      const before = actors.collectSpawnVisualStats()
      const selected = []
      for (const prop of props) {
        actors.selectSpawn(prop.spawnEntry, { showPath: false })
        await prop.selectedAnimationPromotionPromise
        const source = await actors.getAssetContainer(prop.modelName)
        selected.push({
          model: prop.modelName, groups: prop.animationGroups.length,
          intact: prop.staticPreviewPoseApplied && prop.staticPreviewPoseTargetCount > 0,
          action: source.animationGroups.some((clip: any) => clip.name === 'd01' && clip.targetedAnimations.length),
        })
      }
      const after = actors.collectSpawnVisualStats()
      // A skeleton that failed to apply even the resting pose must still fail validation.
      if (props.length) props[0].staticPreviewPoseApplied = false
      return { selected, poses: before.staticPosedSkeletonSpawnCount, risks: after.tPoseRiskCount,
        damaged: actors.collectSpawnVisualStats().tPoseRiskCount }
    })
    expect(result.selected).toHaveLength(2)
    expect(result.selected).toEqual(expect.arrayContaining(['box', 'vas'].map(model =>
      ({ model, groups: 0, intact: true, action: true }))))
    expect(result.poses).toBe(2)
    expect(result.risks).toBe(0)
    expect(result.damaged).toBe(1)
    expect(errors).toEqual([])
  })

  test('fits Iceclad gnome labels to the selected hair and reuses the same style across tints', async ({ page }) => {
    test.skip(!fs.existsSync(path.join(clientFixture, 'lgequip.s3d')), 'requires Luclin hair')
    const errors = await openBefallen(page)
    const result = await page.evaluate(async () => {
      const { SpawnController: actors, currentScene: scene } = (window as any).gameController
      const source = (Object.values(actors.spawns)[0] as any).spawnEntry
      const camera = scene.activeCamera
      camera.position.y += 1000
      camera.setTarget(camera.position.add(new camera.position.constructor(0, 1, 1)))
      await actors.addSpawns([0, 2, 2].map((style, index) => {
        const id = 23451 + index
        const npc = {
          id, name: 'an_iceclad_gnome', race: 12, gender: 0, size: 3, level: 26,
          texture: 2, luclin_hairstyle: style, luclin_haircolor: index, luclin_beard: 255,
        }
        return {
          id, x: source.x + 5 * index, y: source.y, z: source.z, heading: source.heading, zone: 'befallen',
          spawnentries: [{ chance: 100, npc_id: id, npc_type: npc }],
        }
      }))
      scene.render()
      return Object.values(actors.spawns).map((actor: any) => {
        const bounds = actor.getActiveAnimationBounds()
        return { top: bounds.topY, cached: !!bounds.cached, clear: actor.inspectNameplate().placement.pass }
      })
    })
    expect(result.map(s => s.clear)).toEqual([true, true, true])
    expect(result[1].top).toBeGreaterThan(result[0].top)
    expect(result[2]).toEqual({ ...result[1], cached: true })
    expect(errors).toEqual([])
  })

  test('fits the selected gnome and its ground ring after focusing and resizing', async ({ page }) => {
    const row = preview.state.spawns.find((s: any) => s.zone === 'befallen')
    const entry = preview.state.spawnentries.find((e: any) => e.spawngroup_id === row.spawngroup_id)
    const npc = preview.state.npcTypes.find((n: any) => n.id === entry.npc_id)
    Object.assign(npc, { name: 'Warret_Darklight', race: 12, gender: 0, size: 3 })
    const errors = await openBefallen(page)
    await chooseGameEditorMenuItem(page, 'Spawns')
    await page.getByRole('row').filter({ hasText: 'Warret' }).getByRole('button', { name: 'Edit' }).click()
    await openSpawnDetails(page)
    await page.getByRole('button', { name: 'Focus spawn' }).click()

    for (const [width, height] of [[1280, 800], [320, 800], [390, 844], [768, 1024], [1280, 560]]) {
      await page.setViewportSize({ width, height })
      await expect.poll(() => page.evaluate(async () => {
        const { CameraController: view, SpawnController: actors } = (window as any).gameController
        await new Promise<void>(resolve => view.camera.getScene().onAfterRenderObservable.addOnce(() => resolve()))
        const ring = actors.targetRing
        const { width, height } = view.canvas.getBoundingClientRect()
        const projection = ring.getWorldMatrix().multiply(view.camera.getTransformationMatrix())
        const V = ring.position.constructor
        const positions = ring.getVerticesData('position')
        let margin = Infinity
        for (let i = 0; i < positions.length; i += 3) {
          const point = V.TransformCoordinates(V.FromArray(positions, i), projection)
          const x = (1 + point.x) * width / 2
          const y = (1 - point.y) * height / 2
          margin = Math.min(margin, x - (view.panelBelowCanvas ? 0 : 84),
            width - x - (view.panelBelowCanvas ? 0 : 340), y, height - y)
        }
        return ring.scaling.x >= 0.5 && actors.spawns[actors.selectedSpawnId]?.modelName === 'gnm' ? margin : 0
      }), { message: `Selection ring clearance at ${width} × ${height}` }).toBeGreaterThan(5)
    }
    expect(errors).toEqual([])
  })

  test('measures a new rat against the paused idle pose outside the camera view', async ({ page }) => {
    const errors = await openBefallen(page)
    const status = await page.evaluate(async () => {
      const { SpawnController: actors, currentScene: scene } = (window as any).gameController
      const source = (Object.values(actors.spawns)[0] as any).spawnEntry
      const camera = scene.activeCamera
      camera.position.y += 1000
      camera.setTarget(camera.position.add(new camera.position.constructor(0, 1, 1)))
      const rat = { name: 'a_rodent', id: 10001, race: 36, gender: 2, size: 2, level: 1 }
      // Load two copies to cover both the measured and cached idle.
      await actors.addSpawns([10001, 10002].map(id => ({
        id, x: source.x, y: source.y, z: source.z, heading: source.heading, zone: 'befallen',
        spawnentries: [{ chance: 100, npc_id: rat.id, npc_type: rat }],
      })))
      scene.render()
      scene.render()
      return Object.values(actors.spawns).map((actor: any) => {
        const floor = actor.rootNode.metadata.spawnGroundY
        const gap = actor.getGroundReferenceWorldY() - floor
        return {
          model: actor.modelName, suspended: !!actor.suspendedIdle, gap,
          clear: actor.inspectNameplate().placement.pass,
        }
      })
    })
    expect(status).toHaveLength(2)
    for (const spawn of status) {
      expect(spawn).toMatchObject({ model: 'rat', suspended: true, clear: true })
      expect(spawn.gap).toBeGreaterThanOrEqual(-0.02)
      expect(spawn.gap).toBeLessThan(0.2)
    }
    expect(errors).toEqual([])
  })

  test('resumes the same animated spawn when approaching or selecting it from the overview', async ({ page }) => {
    const row = preview.state.spawns.find((s: any) => s.zone === 'befallen')
    const entry = preview.state.spawnentries.find((e: any) => e.spawngroup_id === row.spawngroup_id)
    const npc = preview.state.npcTypes.find((n: any) => n.id === entry.npc_id)
    Object.assign(npc, { name: 'Grif_Iceblock', race: 1, size: 6, gender: 0 })
    const errors = await openBefallen(page)
    const move = (distance: number) => page.evaluate(({ id, distance }) => {
      const { SpawnController: actors, currentScene: scene } = (window as any).gameController
      const actor = actors.spawns[id]
      const camera = scene.activeCamera
      const point = actor.rootNode.position
      camera.position.set(point.x, point.y + 3, point.z - distance)
      camera.setTarget(point)
      scene.render()
    }, { id: row.id, distance })
    const status = () => page.evaluate(id => {
      const { SpawnController: actors, currentScene: scene } = (window as any).gameController
      const actor = actors.spawns[id]
      const idle = actor.animationGroups[0]
      const body = actor.rootNode.getChildMeshes().find((m: any) => m.isVisible && m.skeleton)
      const candidates = scene.getActiveMeshCandidates()
      return {
        selected: actors.selectedSpawnId === id,
        retained: actor.rootNode.isEnabled() && !actor.rootNode.isDisposed() && scene.meshes.includes(body),
        evaluated: candidates.data.slice(0, candidates.length).includes(body),
        drawn: scene.customLODSelector(body, scene.activeCamera) === body,
        playing: idle.isPlaying,
        frame: idle.animatables[0]?.masterFrame,
        mesh: body.uniqueId,
      }
    }, row.id)
    await move(25)
    const { mesh } = await status()
    for (const select of [false, true]) {
      await move(9000)
      await expect.poll(status).toMatchObject({ mesh, retained: true, evaluated: false, drawn: false, playing: false })
      if (select) {
        await chooseGameEditorMenuItem(page, 'Spawns')
        await page.getByRole('row').filter({ hasText: 'Iceblock' }).getByRole('button', { name: 'Edit' }).click()
      } else {
        await move(25)
      }
      await expect.poll(status).toMatchObject({ mesh, selected: select, retained: true, evaluated: true, drawn: true, playing: true })
      const { frame } = await status()
      await expect.poll(async () => (await status()).frame).not.toBe(frame)
    }
    await move(9000)
    expect(await status()).toMatchObject({ selected: true, evaluated: true, drawn: true, playing: true })
    expect(errors).toEqual([])
  })

  test('replacing spawns leaves unrelated scene animations running', async ({ page }) => {
    const errors = await openBefallen(page)
    const status = await page.evaluate(async () => {
      const { currentScene: scene, SpawnController: actors } = (window as any).gameController
      const idle = scene.animationGroups.find((group: any) => group.isStarted)
      const node = new actors.zoneSpawnsNode.constructor('moving-prop', scene)
      const clip = new idle.constructor('ambient', scene)
      const track = idle.targetedAnimations.find((item: any) => item.animation.targetProperty === 'position')
      clip.addTargetedAnimation(track.animation, node)
      clip.play(true)
      await actors.addSpawns([])
      const result = { spawns: Object.keys(actors.spawns).length, playing: clip.isPlaying,
        active: scene.animatables.includes(clip.animatables[0]) }
      clip.stop()
      clip.dispose()
      node.dispose()
      return result
    })
    expect(status).toEqual({ spawns: 0, playing: true, active: true })
    expect(errors).toEqual([])
  })


  test('releases idle animation tracks before disposing individual spawn bones on exit', async ({ page }) => {
    const errors = await openBefallen(page)
    const active = await page.evaluate(() => {
      const { currentScene: scene, SpawnController: actors } = (window as any).gameController
      const spawns = Object.values(actors.spawns)
      const tracks = new Set(spawns.flatMap((actor: any) =>
        actor.animationGroups.flatMap((group: any) => group.animatables)))
      const counts: number[] = []
      ;(window as any).__tracksOnDispose = counts
      for (const actor of spawns as any[]) {
        const dispose = actor.dispose.bind(actor)
        actor.dispose = () => {
          counts.push(scene.animatables.filter((track: any) => tracks.has(track)).length)
          dispose()
        }
      }
      return tracks.size
    })
    expect(active).toBeGreaterThan(0)
    await page.getByRole('complementary', { name: 'Zone minimap' })
      .getByRole('button', { name: 'Back to map', exact: true }).click()
    await expect(zoneSearch(page)).toBeVisible()
    await expect(gameEditor(page).getByRole('region', { name: 'Befallen map', exact: true })).toBeVisible()
    const counts = await page.evaluate(() => (window as any).__tracksOnDispose)
    expect(counts.length).toBeGreaterThan(0)
    expect(Math.max(...counts)).toBe(0)
    expect(errors).toEqual([])
  })


  test('keeps a wide animal’s name legible both focused and roaming without changing its size', async ({ page }) => {
    const row = preview.state.spawns.find((s: any) => s.zone === 'befallen')
    const entry = preview.state.spawnentries.find((e: any) => e.spawngroup_id === row.spawngroup_id)
    const npc = preview.state.npcTypes.find((n: any) => n.id === entry.npc_id)
    Object.assign(npc, { name: 'Befallen_Spider', race: 38, size: 3, gender: 2 })
    const errors = await openBefallen(page)
    await chooseGameEditorMenuItem(page, 'Spawns')
    await page.getByRole('row').filter({ hasText: 'Spider' }).getByRole('button', { name: 'Edit' }).click()
    await openSpawnDetails(page)
    await page.getByRole('button', { name: 'Focus spawn' }).click()
    const label = () => page.evaluate(id => {
      const { SpawnController: actors, currentScene: scene } = (window as any).gameController
      const actor = actors.spawns[id]
      const plane = actor.nameplateMesh
      const rect = scene.getEngine().getRenderingCanvas().getBoundingClientRect()
      const viewport = scene.activeCamera.viewport.toGlobal(rect.width, rect.height)
      const V = plane.position.constructor
      const projectY = (sign: number) => V.Project(new V(0, sign * plane.metadata.planeHeight / 2, 0),
        plane.computeWorldMatrix(true), scene.getTransformMatrix(), viewport).y
      return {
        model: actor.modelName, scale: actor.rootNode.scaling.y, zoom: plane.scaling.y,
        layer: plane.renderingGroupId, cutoffs: plane.getLODLevels().length,
        fontPixels: Math.abs(projectY(1) - projectY(-1)) * 44 / 64,
        others: Object.values(actors.spawns).filter(other => other !== actor)
          .map((other: any) => other.nameplateMesh.renderingGroupId),
      }
    }, row.id)
    await expect.poll(async () => (await label()).fontPixels).toBeGreaterThan(10)
    expect(await label()).toMatchObject({ model: 'spi', scale: 0.5, layer: 1, cutoffs: 0, others: [0, 0] })
    await page.setViewportSize({ width: 1050, height: 720 })
    await expect.poll(async () => (await label()).fontPixels).toBeGreaterThan(10)
    await page.mouse.move(380, 326)
    await page.mouse.wheel(0, -100)
    await expect.poll(async () => (await label()).layer).toBe(0)
    await expect.poll(async () => (await label()).fontPixels).toBeGreaterThan(14)
    expect(await label()).toMatchObject({ scale: 0.5, layer: 0, cutoffs: 1 })
    expect(errors).toEqual([])
  })

  test('finds a clear view of the selected spawn in a narrow dungeon room', async ({ page }) => {
    const errors = await openBefallen(page)
    await chooseGameEditorMenuItem(page, 'Spawns')
    await page.getByRole('row').filter({ hasText: 'Dwarf' }).getByRole('button', { name: 'Edit' }).click()
    await openSpawnDetails(page)
    await page.getByRole('button', { name: 'Focus spawn' }).click()
    const sightLines = () => page.evaluate(() => {
      const { SpawnController: actors, ZoneController: zone, currentScene: scene } = (window as any).gameController
      const camera = scene.activeCamera
      const actor = actors.spawns[actors.selectedSpawnId]
      const bounds = actor.getVisualBounds()
      const target = actor.rootNode.position.clone()
      const ray = camera.getForwardRay()
      return [0.56, 0.86].map(fraction => {
        target.y = actor.rootNode.metadata.spawnGroundY + bounds.height * fraction
        target.subtractToRef(camera.position, ray.direction)
        ray.length = ray.direction.length()
        ray.direction.normalize()
        return scene.pickWithRay(ray, (mesh: any) => zone.terrainMeshes.has(mesh) ||
          (mesh.metadata?.zoneObject && mesh.isVisible && mesh.isEnabled()))?.hit ?? false
      })
    })
    await expect.poll(sightLines).toEqual([false, false])
    const facing = page.getByRole('spinbutton', { name: 'Facing' })
    await facing.fill('128')
    await facing.press('Enter')
    await page.getByRole('button', { name: 'Focus spawn' }).click()
    await expect.poll(sightLines).toEqual([false, false])
    await expect.poll(() => page.evaluate(() => {
      const actors = (window as any).gameController.SpawnController
      return actors.dynamicPlanes.map((plane: any) => [plane.parent.isPickable, plane.parent.visibility < 1])
    })).toEqual([[true, true], [true, false]])
    const visible = () => page.evaluate(() => {
      const { SpawnController: actors, currentScene: scene, canvas } = (window as any).gameController
      const actor = actors.spawns[actors.selectedSpawnId]
      const plane = actor.nameplateMesh
      const rect = canvas.getBoundingClientRect()
      const viewport = scene.activeCamera.viewport.toGlobal(rect.width, rect.height)
      const V = plane.position.constructor
      const project = (point: any, mesh: any) => V.Project(point, mesh.computeWorldMatrix(true),
        scene.getTransformMatrix(), viewport)
      const top = project(new V(-plane.metadata.textWidth / 2, plane.metadata.planeHeight / 2, 0), plane)
      const bottom = project(new V(plane.metadata.textWidth / 2, -plane.metadata.planeHeight / 2, 0), plane)
      const feet = project(V.Zero(), actor.rootNode)
      return (bottom.y - top.y) * 44 / 64 > 10 && [top, bottom, feet].every(p =>
        document.elementFromPoint(rect.left + p.x, rect.top + p.y) === canvas)
    })
    for (const [width, height] of [[390, 800], [568, 320], [812, 375], [1280, 720]]) {
      await page.setViewportSize({ width, height })
      await expect.poll(visible, { message: `Focused name and feet at ${width} × ${height}` }).toBe(true)
    }
    expect(errors).toEqual([])
  })

  async function openSceneTools(page: Page) {
    const source = preview.state.spawns.find((s: any) => s.zone === 'befallen')
    const entry = preview.state.spawnentries.find((e: any) => e.spawngroup_id === source.spawngroup_id)
    const npc = preview.state.npcTypes.find((n: any) => n.id === entry.npc_id)
    Object.assign(npc, { name: 'a_necro_acolyte', level: 16, aggroradius: 15, assistradius: 25 })
    Object.assign(source, { x: -127, y: -837, z: -68, heading: 53 })
    const errors = await openBefallen(page)
    await page.evaluate(() => {
      const camera = (window as any).gameController.CameraController.camera
      camera.position.set(-841.6, -66, -97.2)
      camera.rotation.set(0.024, 3.15, 0)
    })
    const nameplate = () => page.evaluate(async id => {
      const { SpawnController: actors, currentScene: scene, canvas } = (window as any).gameController
      await new Promise(resolve => scene.onAfterRenderObservable.addOnce(resolve))
      const plane = actors.spawns[id].nameplateMesh
      const rect = canvas.getBoundingClientRect()
      const V = plane.position.constructor
      const p = V.Project(V.Zero(), plane.computeWorldMatrix(true), scene.getTransformMatrix(),
        scene.activeCamera.viewport.toGlobal(rect.width, rect.height))
      return { x: rect.left + p.x, y: rect.top + p.y }
    }, source.id)
    const target = async (button: 'left' | 'right' = 'right', clickCount = 1) => {
      const point = await nameplate()
      await page.mouse.click(point.x, point.y, { button, clickCount })
    }
    const action = (name: string) => page.getByRole('menuitem', { name: new RegExp('^' + name) }).click()
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    return { errors, source, npc, nameplate, target, action, btn }
  }

  test('encounter panels preview NPC edits and launch the requested transform', async ({ page }) => {
    const spawn = preview.state.spawns.find((s: any) => s.zone === 'befallen')
    const first = preview.state.spawnentries.find((e: any) => e.spawngroup_id === spawn.spawngroup_id)
    const owner = preview.state.npcTypes.find((n: any) => n.id === first.npc_id)
    owner.loottable_id = 11
    first.chance = 80
    preview.state.npcTypes.push({ ...owner, id: 99813, name: 'a_crypt_keeper', level: 16 })
    preview.state.spawnentries.push({ ...first, npc_id: 99813, chance: 20 })
    preview.state.items.find((item: any) => item.id === 8001).icon = 675
    preview.state.items.find((item: any) => item.id === 8002).icon = 2518
    preview.state.inventories['loot:11'] = {
      links: [{ lootdrop_id: 9, probability: 100, multiplier: 1 }], drops: [{ id: 9, name: 'Gems' }], stock: [],
      loot: [8001, 8002].map(item_id => ({ item_id, lootdrop_id: 9, chance: 25, item_charges: 1, equip_item: 0, multiplier: 1 })),
    }
    const { target, btn, errors } = await openSceneTools(page)
    await target('left')
    const editor = page.getByRole('complementary', { name: 'Spawn editor' })
    await expect(editor).toBeVisible()
    await expect(btn('Add loot')).toBeVisible()
    await expect(editor.locator('.encounter-heading img')).toBeVisible()
    expect(await editor.locator('.encounter-character').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await expect(btn('Preview Ruby')).toBeVisible()
    await expect(editor.locator('.encounter-members img')).toHaveCount(2)
    await expect(editor.getByText('80%')).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('encounter.png') })
    const level = page.getByRole('spinbutton', { name: 'Level value' })
    await level.fill('21')
    await expect(btn('Rotate')).toBeDisabled()
    await btn('Cancel').click()
    await expect(level).toHaveValue('16')
    await editor.getByText('Difficulty').click()
    await expect(editor.getByLabel('Min damage')).toBeVisible()
    await btn('Rotate').click()
    await expect(page.getByRole('group', { name: 'Placement tools' }).getByRole('button', { name: 'Rotate' })).toHaveAttribute('aria-pressed', 'true')
    await btn('Cancel placement').click()
    await target('left')
    await btn('Advanced ›').click()
    await expect(page.getByLabel('Spawn X', { exact: true })).toBeVisible()
    await btn('‹ Back to encounter').click()
    await btn('Edit spawn chances').click()
    const chances = page.getByRole('complementary', { name: 'Spawn chances' })
    await expect(chances.getByRole('slider')).toHaveCount(2)
    await chances.getByRole('slider').first().press('ArrowLeft')
    await expect(chances.getByText('79%')).toBeVisible()
    await expect(chances.getByText('21%')).toBeVisible()
    await expect(chances.getByRole('slider').first()).toHaveCSS('--fill', '79%')
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath('spawn-chances.png') })
    await btn('Save group').click()
    await expect(chances).toHaveCount(0)
    const weight = () => preview.state.spawnentries.find((e: any) =>
      e.spawngroup_id === spawn.spawngroup_id && e.npc_id === first.npc_id).chance
    await expect.poll(weight).toBe(79)
    await page.keyboard.press('Control+z')
    await expect.poll(weight).toBe(80)
    await expect(page.getByRole('complementary', { name: 'Edit history' })).toHaveCount(0)
    await page.keyboard.press('Control+y')
    await expect.poll(weight).toBe(79)
    await expect(page.getByRole('complementary', { name: 'Edit history' })).toHaveCount(0)
    await target('left')
    await btn('Loot').click()
    await expect(page.getByRole('complementary', { name: 'Loot' })).toBeVisible()
    await page.getByRole('complementary', { name: 'Loot' }).getByRole('button', { name: 'Close', exact: true }).click()
    await expect(editor).toBeVisible()
    await btn('Preview Ruby').click()
    await expect(btn('Remove item')).toBeVisible()
    await btn('Cancel').click()
    await btn('Add loot').click()
    await expect(page.getByRole('combobox', { name: 'Find item by name or ID' })).toBeVisible()
    await btn('Cancel').click()
    await expect(editor).toBeVisible()
    await expect(btn('Add loot')).toBeEnabled()
    await btn('Close spawn editor').click()
    await btn('Game Editor menu').click()
    await expect(btn('Spawns')).toBeVisible()
    await btn('Game Editor menu').click()
    await expect(btn('Spawns')).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('encounter panels remember each corner when switching NPCs', async ({ page }) => {
    const { source, target, btn, errors } = await openSceneTools(page)
    const other = preview.state.spawns.find((s: any) => s.zone === 'befallen' && s.id !== source.id)
    const select = async (id: number) => {
      await selectSpawnFromScene(page, id)
      await expect(page.locator('.encounter-heading h2')).toHaveAttribute('aria-label', 'Spawn #' + id)
    }
    await target('left')
    await btn('Minimize NPC panel').click()
    await select(other.id)
    await expect(btn('Restore NPC panel')).toBeVisible()
    await expect(btn('Add loot')).toBeVisible()
    await btn('Minimize loot and spawn group').click()
    await select(source.id)
    await expect(btn('Restore NPC panel')).toBeVisible()
    await btn('Restore NPC panel').click()
    await select(other.id)
    await expect(btn('Minimize NPC panel')).toBeVisible()
    await expect(btn('Restore loot and spawn group')).toBeVisible()
    await btn('Restore loot and spawn group').click()
    await select(source.id)
    await expect(btn('Add loot')).toBeVisible()
    await expect(btn('Minimize NPC panel')).toBeVisible()
    expect(errors).toEqual([])
  })

  test('encounter panels dock independently and preserve NPC and loot drafts', async ({ page }) => {
    const { target, btn, errors } = await openSceneTools(page)
    await target('left')
    const level = page.getByRole('spinbutton', { name: 'Level value' })
    await level.fill('21')
    await btn('Minimize NPC panel').click()
    await expect(level).toBeHidden()
    await expect(btn('Add loot')).toBeVisible()
    await btn('Minimize loot and spawn group').click()
    const checkCorners = async () => {
      const left = btn('Restore NPC panel')
      const right = btn('Restore loot and spawn group')
      await expect(left).toBeInViewport()
      await expect(right).toBeInViewport()
      const a = (await left.boundingBox())!
      const b = (await right.boundingBox())!
      expect(a.x).toBeLessThan(40)
      expect(page.viewportSize()!.width - b.x - b.width).toBeLessThan(40)
      expect(Math.max(a.y, b.y)).toBeLessThan(100)
      await expect(btn('Move')).toBeVisible()
    }
    await checkCorners()
    await page.screenshot({ path: test.info().outputPath('docked.png') })
    await btn('Restore NPC panel').click()
    await expect(level).toHaveValue('21')
    await btn('Cancel').click()
    await btn('Restore loot and spawn group').click()
    await btn('Add loot').click()
    await btn('Increase quantity').click()
    await btn('Minimize loot and spawn group').click()
    await btn('Minimize NPC panel').click()
    await page.setViewportSize({ width: 390, height: 844 })
    await checkCorners()
    await btn('Restore loot and spawn group').click()
    await expect(page.getByLabel('Quantity', { exact: true })).toHaveValue('2')
    await expect(btn('Move')).toBeHidden()
    await expect(btn('Cancel')).toBeInViewport({ ratio: 0.95 })
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath('mobile-loot.png') })
    await btn('Cancel').click()
    await expect(btn('Move')).toBeVisible()
    await btn('Restore NPC panel').click()
    await expect(level).toBeVisible()
    expect(errors).toEqual([])
  })

  test('quick loot searches and adds directly to the targeted NPC', async ({ page }) => {
    const { target, btn, npc, errors } = await openSceneTools(page)
    await target('left')
    await btn('Add loot').click()
    const form = page.getByRole('form', { name: 'Quick loot' })
    const search = form.getByRole('combobox')
    await expect(search).toBeFocused()
    await expect(btn('Add item')).toBeDisabled()
    await search.fill('Ruby')
    await page.getByRole('option', { name: /Preview Ruby/ }).click()
    await btn('Increase quantity').click()
    await form.getByLabel('Chance').fill('12.5')
    await page.screenshot({ path: test.info().outputPath('quick-loot.png') })
    await btn('Add item').click()
    await expect(form).toHaveCount(0)
    await expect(btn('Preview Ruby')).toBeVisible()
    const saved = preview.state.inventories['loot:' + npc.loottable_id]
    expect(saved.loot).toEqual([expect.objectContaining({ item_id: 8001, multiplier: 2, chance: 12.5 })])
    await btn('Add loot').click()
    await page.keyboard.press('Escape')
    await expect(form).toHaveCount(0)
    await expect(btn('Preview Ruby')).toBeVisible()
    await btn('Preview Ruby').click()
    await form.getByLabel('Equip').check()
    await form.getByLabel('Chance').fill('0')
    await expect(form.getByLabel('Chance')).toHaveAttribute('aria-invalid', 'true')
    await expect(btn('Save item')).toBeDisabled()
    await form.getByLabel('Chance').fill('75')
    await btn('Remove item').click()
    await expect(btn('Confirm removal')).toBeEnabled()
    await btn('Cancel').click()
    await expect(form.getByLabel('Chance')).toHaveValue('75')
    await expect(form.getByLabel('Quantity', { exact: true })).toHaveValue('2')
    await expect(form.getByLabel('Equip')).toBeChecked()
    await page.screenshot({ path: test.info().outputPath('edit-loot.png') })
    await btn('Save item').click()
    const drops = () => preview.state.inventories['loot:' + npc.loottable_id].loot
    await expect.poll(drops).toMatchObject([{ equip_item: 1, chance: 75 }])
    await expect(btn('Preview Ruby')).toBeEnabled()
    for (const [key, chance] of [['z', 12.5], ['z', null], ['y', 12.5], ['y', 75]] as const) {
      await page.keyboard.press('Control+' + key)
      await expect.poll(() => drops()[0]?.chance ?? null).toBe(chance)
      await expect(page.getByRole('complementary', { name: 'Edit history' })).toHaveCount(0)
    }
    await page.keyboard.press('Shift+Insert')
    await expect(btn('Favorites')).toHaveAttribute('aria-pressed', 'true')
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath('favorites.png') })
    await btn('Close library').click()
    expect(errors).toEqual([])
  })

  test('quick loot keeps ten thousand drops searchable and scrollable in both lists', async ({ page }) => {
    const { target, btn, npc, errors } = await openSceneTools(page)
    npc.loottable_id = 11
    const items = Array.from({ length: 10000 }, (_, i) => ({ id: 100000 + i, name: 'Gem ' + i, icon: 675 }))
    preview.state.items.push(...items)
    preview.state.inventories['loot:11'] = {
      links: items.map(({ id }) => ({ lootdrop_id: id, probability: 100, multiplier: 1 })),
      drops: items.map(({ id }) => ({ id, name: 'Gems' })), stock: [],
      loot: items.map(({ id }) => ({ item_id: id, lootdrop_id: id, chance: 25, item_charges: 1, equip_item: 0, multiplier: 1 })),
    }
    await target('left')
    const list = page.locator('.scene-items')
    const last = page.getByRole('button', { name: /Gem 9999/ })
    const checkList = async () => {
      await expect(list).toBeVisible()
      await list.evaluate(el => { el.scrollTop = el.scrollHeight })
      await expect(last).toBeInViewport()
      expect(await list.getByRole('button').count()).toBeLessThan(30)
    }
    await checkList()
    await expect(btn('Add loot')).toBeInViewport()
    await page.screenshot({ path: test.info().outputPath('large-loot.png') })
    await page.getByRole('searchbox', { name: 'Filter loot' }).fill('#109999')
    await expect(list.getByRole('button')).toHaveCount(1)
    await last.click()
    await expect(btn('Remove item')).toBeVisible()
    await btn('Advanced loot').click()
    await expect(page.getByRole('complementary', { name: 'Loot' })).toBeVisible()
    await btn('Cancel').click()
    await checkList()
    await page.getByRole('combobox', { name: 'Loot drop' }).fill('#109999')
    await page.getByRole('option', { name: 'Gems #109999' }).click()
    await expect(list.getByRole('button')).toHaveCount(1)
    await expect(last).toBeInViewport()
    expect(errors).toEqual([])
  })

  test('encounter difficulty blocks invalid damage and commits only the edited fields on mobile', async ({ page }) => {
    const { target, btn, npc, errors } = await openSceneTools(page)
    const writes: any[] = []
    page.on('request', req => {
      if (req.method() === 'PATCH' && req.url().endsWith('/sage-edit/npc_type/' + npc.id)) {
        writes.push(req.postDataJSON().changes)
      }
    })
    await target('left')
    const editor = page.getByRole('complementary', { name: 'Spawn editor' })
    for (const [width, height] of [[390, 800], [568, 320], [320, 568]]) {
      await page.setViewportSize({ width, height })
      await expect(btn('Add loot')).toBeVisible()
      await btn('Add loot').scrollIntoViewIfNeeded()
      await expect(btn('Add loot')).toBeInViewport()
      expect(await editor.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
    await editor.getByText('Difficulty').click()
    await editor.getByLabel('Max damage').fill('37')
    await editor.getByLabel('Min damage').fill('38')
    await expect(btn('Save NPC')).toBeDisabled()
    await expect(btn('Advanced ›')).toBeDisabled()
    await expect(btn('Play')).toHaveCount(0)
    expect(writes).toEqual([])
    await editor.getByLabel('Min damage').fill('13')
    await editor.getByLabel('HP', { exact: true }).fill('451')
    await btn('Save NPC').click()
    await expect(btn('Save NPC')).toHaveCount(0)
    await expect.poll(() => writes).toEqual([{ hp: 451, mindmg: 13, maxdmg: 37 }])
    expect(preview.state.npcTypes.find((n: any) => n.id === npc.id)).toMatchObject(writes[0])
    await btn('Close spawn editor').click()
    await expect(btn('Play')).toBeVisible()
    expect(errors).toEqual([])
  })

  test('scene transforms preview a selected spawn, save once and undo a committed change', async ({ page }) => {
    const { source, npc, errors, target, btn } = await openSceneTools(page)
    const toolbar = page.getByRole('group', { name: 'Placement tools' })
    const hit = (name: string) => toolbar.getByRole('button', { name, exact: true })
    await target('left')
    await btn('Move').click()
    await expect(toolbar).toBeVisible()
    await page.mouse.move(480, 350)
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, -120)
    await page.keyboard.up('Control')
    await expect(page.getByText('Resize all uses of NPC', { exact: false })).toBeVisible()
    await expect(hit('Save')).toBeDisabled()
    await hit('Undo').click()
    await expect(page.getByText('Resize all uses of NPC', { exact: false })).toHaveCount(0)
    const heading = source.heading
    await page.mouse.wheel(0, -120)
    await expect(hit('Save')).toBeEnabled()
    expect(source.heading).toBe(heading)
    const before = npc.size
    await hit('Save').click()
    await expect(toolbar).toHaveCount(0)
    const saved = () => preview.state.spawns.find((s: any) => s.id === source.id).heading
    expect(saved()).not.toBe(heading)
    expect(npc.size).toBe(before)
    await page.keyboard.press('Control+z')
    await expect.poll(saved).toBe(heading)
    await expect(page.getByRole('complementary', { name: 'Edit history' })).toHaveCount(0)
    await btn('Scene tools').click()
    await page.getByRole('menuitem', { name: /Edit history/ }).click()
    await btn('Redo').click()
    await expect.poll(saved).not.toBe(heading)
    expect(errors).toEqual([])
  })

  for (const playing of [false, true]) {
    test('Ctrl ghost copies the selected NPC in ' + (playing ? 'Play' : 'Edit'), async ({ page }) => {
      // These picks hit the floor below the far wall at this viewport.
      await page.setViewportSize({ width: 1280, height: 720 })
      const { target, source, btn, errors } = await openSceneTools(page)
      const original = { ...source }
      const count = preview.state.spawns.length
      if (playing) {
        await btn('Play').click()
        await expect(btn('Exit Play')).toBeVisible()
      }
      await target('left')
      await expect(btn('Close spawn editor')).toBeVisible()
      const ghost = () => page.evaluate(() => {
        const scene = (window as any).gameController.currentScene
        const root = scene.getNodeByName('copy-ghost')
        const spirit = scene.getMaterialByName('copy-spirit')
        return { shown: !!root?.isEnabled(), point: root?.position.asArray(), yaw: root?.rotation.y,
          translucent: !!spirit && spirit.alpha > 0 && spirit.alpha < 1,
          link: !!scene.getMeshByName('copy-link')?.isEnabled(),
          guides: scene.meshes.filter((m: any) => m.name.startsWith('copy-')).length }
      })
      await page.mouse.move(515, 495)
      await page.keyboard.down('Control')
      await expect.poll(ghost).toMatchObject({ shown: true, link: true, translucent: true })
      const first = await ghost()
      await page.mouse.move(745, 500)
      await expect.poll(async () => (await ghost()).point).not.toEqual(first.point)
      await expect.poll(ghost).toMatchObject({ shown: true, link: true })
      await page.screenshot({ path: test.info().outputPath('ghost.png') })
      await page.keyboard.up('Control')
      await expect.poll(ghost).toMatchObject({ shown: false, guides: 0, translucent: false })
      await page.keyboard.down('Control')
      await expect.poll(ghost).toMatchObject({ shown: true })
      const direction = playing ? -1 : 1
      const heading = (source.heading + direction * 5 * 512 / 360 + 512) % 512
      const yaw = -heading * Math.PI / 256
      const start = await ghost()
      await page.mouse.wheel(0, -120 * direction)
      await expect.poll(async () => (await ghost()).yaw).toBeCloseTo(yaw, 5)
      expect((await ghost()).point).toEqual(start.point)
      await page.mouse.move(707, 475)
      await expect.poll(async () => (await ghost()).point).not.toEqual(start.point)
      await expect.poll(async () => (await ghost()).yaw).toBeCloseTo(yaw, 5)
      await page.mouse.click(707, 475)
      await page.keyboard.up('Control')
      await expect(btn('Place copy')).toBeEnabled()
      await expect.poll(ghost).toMatchObject({ shown: false, guides: 0, translucent: true })
      await expect.poll(() => page.evaluate(() =>
        (window as any).gameController.currentScene.getNodeByName('catalogue-preview')?.rotation.y
      )).toBeCloseTo(yaw, 5)
      expect(preview.state.spawns).toHaveLength(count)
      await btn('Place copy').click()
      await expect(btn('Place copy')).toHaveCount(0)
      await expect.poll(ghost).toMatchObject({ shown: false, guides: 0, translucent: false })
      expect(preview.state.spawns).toHaveLength(count + 1)
      const copy = preview.state.spawns.at(-1)
      expect(copy.heading).toBeCloseTo(heading, 4)
      expect(copy.spawngroup_id).not.toBe(source.spawngroup_id)
      expect(source).toEqual(original)
      await expect(page.getByRole('group', { name: 'Placement tools' })).toHaveCount(0)
      await page.keyboard.press('Control+z')
      await expect.poll(() => preview.state.spawns.length).toBe(count)
      await expect(page.getByRole('complementary', { name: 'Edit history' })).toHaveCount(0)
      await page.keyboard.press('Control+y')
      await expect.poll(() => preview.state.spawns.find((s: any) => s.id === copy.id)).toEqual(copy)
      await expect(page.getByRole('complementary', { name: 'Edit history' })).toHaveCount(0)
      await expect.poll(() => page.evaluate(id => !!(window as any).gameController.SpawnController.spawns[id], copy.id)).toBe(true)
      await expect(btn(playing ? 'Exit Play' : 'Play')).toBeVisible()
      expect(errors).toEqual([])
    })
  }

  test('unique ghost creates a separate NPC and awareness previews stay editable in Play', async ({ page }) => {
    const { target, btn, npc, errors } = await openSceneTools(page)
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    await target('left')
    await page.getByText('Awareness', { exact: true }).click()
    await page.getByLabel('Aggro radius', { exact: true }).fill('42')
    await expect(page.getByLabel('Aggro range', { exact: true })).toHaveCSS('--fill', '21%')
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath('awareness.png') })
    await page.locator('#renderCanvas').focus()
    await expect.poll(() => page.evaluate(() => (window as any).gameController.CameraController.play.paused)).toBeFalsy()
    await btn('Cancel').click()
    await expect(btn('Cancel')).toBeHidden()
    await expect(btn('Close spawn editor')).toBeVisible()
    await expect(btn('Close spawn editor')).toBeEnabled()
    await expect(page.getByLabel('Aggro radius', { exact: true })).toHaveValue('15')
    await page.locator('#renderCanvas').focus()
    await page.mouse.move(707, 475)
    await page.keyboard.down('Control')
    await page.keyboard.down('Shift')
    await expect(page.locator('.sage-copy-distance')).toContainText('Unique')
    await page.mouse.click(707, 475)
    await page.keyboard.up('Shift')
    await page.keyboard.up('Control')
    const count = preview.state.npcTypes.length
    await btn('Place unique NPC').click()
    await expect.poll(() => preview.state.npcTypes.length).toBe(count + 1)
    const created = preview.state.npcTypes.at(-1)
    expect(created.id).not.toBe(npc.id)
    expect(created.name).toBe(npc.name)
    expect(created.aggroradius).toBe(15)
    expect(errors).toEqual([])
  })

  test('saved templates and duplicate use separate placement previews and one guarded create', async ({ page }) => {
    const { errors, source, btn, target } = await openSceneTools(page)
    const copies: any[] = []
    await page.route('**/api/v1/sage-edit/scene_copy', async route => {
      const { rows, link } = route.request().postDataJSON()
      copies.push({ rows, link })
      const row = rows[0]
      await route.fulfill({ json: [{ ...row.source, ...row.position, id: 98512, pathgrid: 0 }] })
    })
    await target('left')
    await btn('Move').click()
    await btn('Save as template').click()
    await page.getByRole('textbox', { name: 'Template name' }).fill('Watch post')
    await btn('Save template').click()
    await btn('Duplicate selection').click()
    await expect(btn('Place copy')).toBeVisible()
    await expect(btn('Place copy')).toBeEnabled({timeout:15000})
    await expect.poll(() => page.evaluate(() =>
      (window as any).gameController.currentScene.getNodeByName('catalogue-preview')?.isEnabled())).toBe(true)
    await page.keyboard.press('Escape')
    await expect(btn('Place copy')).toHaveCount(0)
    expect(copies).toHaveLength(0)
    await btn('Scene tools').click()
    await page.getByRole('menuitem', { name: 'Templates' }).click()
    await btn('Watch post · 1').click()
    await page.mouse.click(550, 480)
    await expect(btn('Place copy')).toBeVisible()
    await page.getByLabel('Share original spawn groups').check()
    await btn('Place copy').click()
    await expect(btn('Place copy')).toHaveCount(0)
    expect(copies).toHaveLength(1)
    expect(copies[0].link).toBe(true)
    expect(copies[0].rows[0].source.id).toBe(source.id)
    expect(copies[0].rows[0].position.x).not.toBe(source.x)
    await expect.poll(() => page.evaluate(() => !!(window as any).gameController.SpawnController.spawns[98512])).toBe(true)
    expect(errors).toEqual([])
  })

  test('local spawn preview filters an overnight spawn and Play tests reset without writes', async ({ page }) => {
    const row = preview.state.spawns.find((s: any) => s.zone === 'befallen')
    const entries = preview.state.spawnentries.filter((e: any) => e.spawngroup_id === row.spawngroup_id)
    for (const e of entries) {
      Object.assign(e, { min_time: 19, max_time: 4, condition_value_filter: 1, chance: 100 })
    }
    const original = preview.state.npcTypes.find((n: any) => n.id === entries[0].npc_id)
    preview.state.npcTypes.push({ ...original, id: 99813, name: 'early_watch' })
    preview.state.spawnentries.push({ ...entries[0], npc_id: 99813, min_time: 5, max_time: 9 })
    Object.assign(row, { _condition: 0 })
    preview.state.traps.push({ id: 99812, zone: 'befallen', version: 0, effect: 4, effectvalue: 7, chance: 0,
      x: -97, y: -842, z: -70, radius: 8, maxzdiff: 5 })
    const { errors, source, btn } = await openSceneTools(page)
    const writes: string[] = []
    page.on('request', req => {
      if (req.method() !== 'GET' && req.url().includes('/sage-edit/')) writes.push(req.url())
    })
    const actor = () => page.evaluate(id => {
      const { rootNode, spawnEntry } = (window as any).gameController.SpawnController.spawns[id]
      return { visible: rootNode.isEnabled(), point: rootNode.position.asArray(), npc: spawnEntry.npcTypeId }
    }, source.id)
    const before = await actor()
    await btn('Scene tools').click()
    await page.getByRole('menuitem', { name: 'Spawn preview' }).click()
    await btn('Start preview').click()
    await expect.poll(async () => (await actor()).visible).toBe(false)
    await btn('Preview settings').click()
    await page.getByRole('slider', { name: 'Game hour' }).press('End')
    await btn('Reroll').click()
    await btn('Apply').click()
    await expect.poll(actor).toEqual(before)
    await btn('Preview settings').click()
    const hour = page.getByRole('slider', { name: 'Game hour' })
    await hour.press('Home')
    for (let n = 1; n < 5; n++) await hour.press('ArrowRight')
    await btn('Apply').click()
    await expect.poll(async () => (await actor()).npc).toBe(99813)
    await btn('Stop simulation').click()
    await expect.poll(actor).toEqual(before)
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    await btn('Scene tools').click()
    await page.getByRole('menuitem', { name: 'Play tests' }).click()
    await btn('Start preview').click()
    await expect(page.getByRole('group', { name: 'Simulation' })).toContainText('Trap #99812')
    await btn('Restart').click()
    await expect(page.getByRole('group', { name: 'Simulation' })).toContainText('Trap #99812')
    await btn('Stop simulation').click()
    await expect.poll(actor).toEqual(before)
    expect(writes).toEqual([])
    expect(errors).toEqual([])
  })

  test('scene checks focus overlapping spawns and open the in-scene repair tool', async ({ page }) => {
    const row = preview.state.spawns.find((s: any) => s.zone === 'befallen')
    preview.state.spawns.push({ ...row, id: 99124, x: -127, y: -837, z: -68, pathgrid: 0 })
    const { btn, errors } = await openSceneTools(page)
    await btn('Scene tools').click()
    await page.getByRole('menuitem', { name: 'Scene checks' }).click()
    const checks = page.getByRole('complementary', { name: 'Scene checks' })
    await checks.getByRole('button', { name: 'Check terrain' }).click()
    await expect(checks.getByRole('button', { name: 'Scan again' })).toBeVisible()
    await checks.getByLabel('Search issues').fill('Same position')
    const warning = checks.locator('.scene-issue').filter({ hasText: 'Same position' }).first()
    await warning.locator('button').first().click()
    await warning.getByRole('button', { name: /^Edit / }).click()
    await expect(page.getByRole('group', { name: 'Placement tools' })).toBeVisible()
    await page.keyboard.press('Escape')
    expect(errors).toEqual([])
  })

  test('scene layers survive distance culling and bookmarks restore the camera', async ({ page }) => {
    const { errors, source, btn } = await openSceneTools(page)
    const menu = async (name: string) => {
      await btn('Scene tools').click()
      await page.getByRole('menuitem', { name }).click()
      return page.getByRole('complementary', { name })
    }
    const visible = () => page.evaluate(id => {
      const actors = (window as any).gameController.SpawnController
      actors.setSpawnLOD(50000)
      return actors.spawns[id].rootNode.isEnabled()
    }, source.id)
    const panel = await menu('Scene layers')
    await panel.getByRole('button', { name: 'NPCs' }).click()
    await panel.getByRole('button', { name: 'Current floor' }).click()
    await expect(panel.getByRole('slider', { name: 'Floor range' })).toBeVisible()
    await panel.getByRole('button', { name: 'Close' }).click()
    await expect.poll(visible).toBe(false)
    await btn('Active layers').click()
    await panel.getByRole('button', { name: 'Reset', exact: true }).click()
    await panel.getByRole('button', { name: 'Close' }).click()
    await expect.poll(visible).toBe(true)
    const x = () => page.evaluate(() => (window as any).gameController.CameraController.camera.position.x)
    const start = await x()
    const bookmarks = await menu('Bookmarks')
    await bookmarks.getByLabel('Bookmark name').fill('Upper landing')
    await btn('Save viewpoint').click()
    await bookmarks.getByRole('button', { name: 'Close' }).click()
    await page.evaluate(() => { (window as any).gameController.CameraController.camera.position.x += 30 })
    await menu('Bookmarks')
    await btn('Upper landing').click()
    await expect.poll(x).toBeCloseTo(start)
    expect(errors).toEqual([])
  })

  test('Shift selection frames a group and cancels layout changes without writing', async ({ page }) => {
    const row = preview.state.spawns.find((s: any) => s.zone === 'befallen')
    preview.state.spawns.push({ ...row, id: 99506, x: -132, y: -845, z: -68, pathgrid: 0 })
    const { errors, target, btn, nameplate } = await openSceneTools(page)
    const tools = page.getByRole('group', { name: 'Placement tools' })
    const pt = await nameplate()
    await page.keyboard.down('Shift')
    await target('left')
    await expect(tools).toBeVisible()
    await page.mouse.move(110, 110)
    await page.mouse.down()
    await page.mouse.move(page.viewportSize()!.width - 100, pt.y + 167, { steps: 4 })
    await page.mouse.up()
    await page.keyboard.up('Shift')
    await expect(btn('Align X')).toBeVisible()
    await btn('Align X').click()
    await expect(tools.getByRole('button', { name: 'Save' })).toBeEnabled()
    await page.keyboard.press('Escape')
    await expect(tools).toHaveCount(0)
    expect(preview.state.spawns.find((r: any) => r.id === 99506).x).toBe(-132)
    expect(errors).toEqual([])
  })

  test('target sliders preview in place, cancel and save shared NPC fields in Edit and Play', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const { source, npc, target, btn, errors } = await openSceneTools(page)
    const panel = page.getByRole('region', { name: 'Quick NPC edits' })
    const slider = (name: string) => panel.getByRole('slider', { name: 'NPC ' + name })
    const action = (name: string) => panel.getByRole('button', { name, exact: true })
    const visual = () => page.evaluate(id => {
      const gc = (window as any).gameController
      const actor = gc.SpawnController.spawns[id]
      return {
        root: actor.rootNode.uniqueId, scale: actor.rootNode.scaling.y, y: actor.rootNode.position.y,
        level: actor.nameplateMesh.metadata.level,
        ring: gc.SpawnController.targetRing?.metadata.spawnId,
        ranges: gc.currentScene.meshes.filter((m: any) => m.name === 'spawn-footprint').length,
        paused: gc.CameraController.play?.paused,
      }
    }, source.id)
    const writes: any[] = []
    page.on('request', req => {
      if (req.method() === 'PATCH' && req.url().endsWith('/sage-edit/npc_type/' + npc.id)) {
        writes.push(req.postDataJSON().changes)
      }
    })
    await target('left', 2)
    await expect(btn('Exit Play')).toHaveCount(0)
    await expect(slider('Size')).toBeVisible()
    const before = await visual()
    const track = (await slider('Size').boundingBox())!
    await page.mouse.move(track.x + track.width * 0.3, track.y + track.height / 2)
    await page.mouse.down()
    await page.mouse.move(track.x + track.width * 0.6, track.y + track.height / 2, { steps: 5 })
    await expect.poll(async () => (await visual()).scale).toBeGreaterThan(before.scale)
    await page.mouse.up()
    expect(await visual()).toMatchObject({ root: before.root, ring: source.id })
    await slider('Level').fill('125')
    await expect.poll(visual).toMatchObject({ level: 125 })
    await page.keyboard.press('Escape')
    await expect.poll(visual).toMatchObject({ root: before.root, scale: before.scale, y: before.y, level: 16 })
    expect(writes).toEqual([])
    await btn('Advanced ›').click()
    await slider('Size').fill('9')
    await action('Level').click()
    await action('Increase Level').click()
    await action('Aggro').click()
    await slider('Aggro').fill('25')
    await expect.poll(() => page.evaluate(() => (window as any).gameController.currentScene.meshes
      .filter((m: any) => m.name === 'spawn-footprint')
      .filter((m: any) => m.material.diffuseTexture.wrapU === m.material.diffuseTexture.constructor.WRAP_ADDRESSMODE)
      .map((m: any) => m.material.diffuseTexture.uOffset).sort())).toEqual([0, 0.5])
    await slider('Aggro').fill('20')
    await expect.poll(visual).toMatchObject({ ranges: 2 })
    await action('Save NPC').click()
    await expect(action('Save NPC')).toHaveCount(0, { timeout: 15000 })
    await expect.poll(visual).toMatchObject({ scale: 1.5, ranges: 0, level: 17 })
    expect(writes).toEqual([{ size: 9, level: 17, aggroradius: 20 }])
    const saved = preview.state.npcTypes.find((n: any) => n.id === npc.id)
    expect(saved).toMatchObject({ size: 9, level: 17, aggroradius: 20, assistradius: 25 })
    await btn('Close spawn editor').click()
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    await target('left')
    await expect(slider('Size')).toHaveValue('9')
    await slider('Size').fill('6')
    await expect.poll(visual).toMatchObject({ scale: 1, paused: false, level: 17 })
    await action('Cancel').click()
    await expect.poll(visual).toMatchObject({ scale: 1.5, paused: false })
    await btn('Advanced ›').click()
    await action('Auto').click()
    await expect(action('Auto')).toHaveAttribute('aria-pressed', 'true')
    saved.size = 12
    await action('Save NPC').click()
    await expect(panel.getByRole('alert')).toHaveText('NPC changed')
    await action('Reload').click()
    await expect(slider('Size')).toHaveValue('12')
    await btn('‹ Back to encounter').click()
    await expect.poll(visual).toMatchObject({ scale: 2, paused: false })
    expect(writes).toHaveLength(1)
    expect(errors).toEqual([])
  })

  test('drops NPCs and items on a model to edit spawn chances and group loot', async ({ page }) => {
    test.slow()
    Object.assign(preview.state.items.find((i: any) => i.id === 8001), { slots: 131072, material: 2 })
    preview.state.npcTypes.forEach((n: any) => { n.class = 41 })
    await page.setViewportSize({ width: 1280, height: 800 })
    const { source, npc, nameplate, btn, errors } = await openSceneTools(page)
    const count = preview.state.spawns.length
    const other = preview.state.npcTypes.find((n: any) => n.id !== npc.id)
    const entries = () => preview.state.spawnentries.filter((e: any) => e.spawngroup_id === source.spawngroup_id)
    const drag = async (id: number, item = false) => {
      await btn('Add to scene').click()
      const drawer = page.getByRole('complementary', { name: 'Add to scene' })
      if (item) await drawer.getByRole('button', { name: 'Items', exact: true }).click()
      await drawer.getByRole('searchbox').fill(String(id))
      const card = drawer.locator('[data-model="' + id + '"]')
      await card.hover()
      const p = await nameplate()
      await page.mouse.down()
      await page.mouse.move(p.x, p.y + (item ? 0 : 50), { steps: 5 })
      await expect(page.locator('.npc-drop-hint')).toContainText('a necro acolyte')
      await page.mouse.up()
      await expect(page.getByRole('group', { name: 'Drop on NPC' })).toBeVisible()
    }
    await drag(other.id)
    await btn('Add to spawn group').click()
    const panel = page.getByRole('complementary', { name: 'Spawn chances' })
    const chances = panel.getByRole('slider')
    await expect(chances.first()).toHaveValue('50')
    await chances.first().fill('30')
    await expect(chances.last()).toHaveValue('70')
    expect(entries()).toHaveLength(1)
    await btn('Save group').click()
    await expect(panel).toHaveCount(0, { timeout: 15000 })
    expect(entries()).toMatchObject([{ npc_id: npc.id, chance: 70 }, { npc_id: other.id, chance: 30 }])
    expect(preview.state.spawns).toHaveLength(count)
    await drag(8001, true)
    await expect(btn('Add to stock')).toBeVisible()
    await expect(btn('Try on appearance')).toBeVisible()
    await btn('Equip as loot').click()
    await expect(page.getByRole('checkbox', { name: 'Equip' })).toBeChecked()
    await btn('Cancel').click()
    await drag(8001, true)
    await btn('Add as loot').click()
    const loot = page.getByRole('complementary', { name: 'Loot' })
    const recipient = loot.getByRole('combobox', { name: /Give loot to/ })
    await expect(recipient).toContainText('a necro acolyte')
    await recipient.click()
    await page.getByRole('option', { name: /All 2 NPCs/ }).click()
    await loot.getByRole('slider', { name: 'Drop rate' }).fill('12.5')
    await loot.getByRole('spinbutton', { name: 'Charges' }).fill('3')
    await btn('Add to 2 NPCs').click()
    await expect(loot).toHaveCount(0)
    const rolls = (id: number) => {
      const owner = preview.state.npcTypes.find((n: any) => n.id === id)
      return preview.state.inventories['loot:' + owner.loottable_id].loot
    }
    for (const id of [npc.id, other.id]) {
      expect(rolls(id)).toMatchObject([
        { item_id: 8001, chance: 12.5, item_charges: 3 },
      ])
    }
    await drag(8002, true)
    await btn('Add as loot').click()
    await recipient.click()
    await page.getByRole('option', { name: new RegExp('#' + other.id + '$') }).click()
    await loot.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(loot).toHaveCount(0)
    expect(rolls(npc.id)).toHaveLength(1)
    expect(rolls(other.id)).toContainEqual(expect.objectContaining({ item_id: 8002 }))
    expect(errors).toEqual([])
  })

  test('favorite shortcuts and the scene eyedropper both start cancellable placement', async ({ page }) => {
    const { errors, btn, target } = await openSceneTools(page)
    await btn('Add to scene').click()
    const drawer = page.getByRole('complementary', { name: 'Add to scene' })
    await drawer.getByRole('button', { name: 'Doors', exact: true }).click()
    const card = drawer.locator('[data-model="door1"]')
    await card.locator('..').getByRole('button', { name: /^Pin / }).click()
    await btn('Close library').click()
    await btn('Add to scene').click()
    await drawer.getByRole('button', { name: 'Doors', exact: true }).click()
    await btn('Favorites').click()
    await expect(card).toBeVisible()
    await page.keyboard.press('1')
    await expect(btn('Cancel placement')).toContainText(/door1/i)
    await page.keyboard.press('Escape')
    await btn('Sample from scene').click()
    await target('left')
    await expect(btn('Cancel placement')).toContainText('a necro acolyte')
    await page.keyboard.press('Escape')
    await btn('Close library').click()
    expect(errors).toEqual([])
  })

  test('model drawer previews a drag, groups transforms for undo and places only on confirmation', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const { errors, btn } = await openSceneTools(page)
    const count = preview.state.doors.length
    await btn('Add to scene').click()
    const drawer = page.getByRole('complementary', { name: 'Add to scene' })
    await drawer.getByRole('button', { name: 'Doors', exact: true }).click()
    await drawer.getByRole('searchbox').fill('door1')
    const card = drawer.locator('[data-model="door1"]')
    await expect(card.locator('img')).toBeVisible({ timeout: 15000 })
    await card.hover()
    await page.mouse.down()
    await page.mouse.move(560, 515, { steps: 6 })
    await page.mouse.up()
    const toolbar = page.getByRole('group', { name: 'Placement tools' })
    const tool = (name: string) => toolbar.getByRole('button', { name, exact: true })
    await expect(tool('Save')).toBeEnabled()
    const angle = tool('Rotate').locator('output')
    const metric = tool('Scale').locator('output')
    await page.mouse.wheel(0, -100)
    await expect(angle).toHaveText('275.0°')
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, -100)
    await page.mouse.wheel(0, -100)
    await page.keyboard.up('Control')
    await expect(metric).toHaveText('110%')
    await tool('Undo').click()
    await expect(metric).toHaveText('100%')
    await expect(angle).toHaveText('275.0°')
    await tool('Undo').click()
    await expect(angle).toHaveText('270.0°')
    await tool('Rotate').click()
    await page.mouse.move(631, 515)
    await page.mouse.down()
    await page.mouse.move(560, 586, { steps: 4 })
    await page.mouse.up()
    await expect(angle).toHaveText('180.0°')
    await tool('Scale').click()
    await page.mouse.move(430, 478)
    await page.mouse.down()
    await page.mouse.move(475, 440, { steps: 5 })
    await page.mouse.up()
    await expect(metric).toHaveText('147%')
    await tool('Undo').click()
    await expect(metric).toHaveText('100%')
    await tool('Redo').click()
    await expect(metric).toHaveText('147%')
    await tool('Properties').click()
    const size = page.getByRole('spinbutton', { name: 'Size (%)' })
    await size.fill('0')
    await expect(tool('Save')).toBeDisabled()
    await size.fill('147')
    await expect(tool('Save')).toBeEnabled()
    expect(preview.state.doors).toHaveLength(count)
    await tool('Save').click()
    await expect(toolbar).toHaveCount(0)
    await expect(drawer).toBeVisible()
    expect(preview.state.doors).toHaveLength(count + 1)
    const saved = preview.state.doors.at(-1)
    expect(saved).toMatchObject({ name: 'door1', zone: 'befallen', size: 147 })
    expect(saved.heading).toBeCloseTo(256, 1)
    expect(saved.pos_z).toBeCloseTo(-69.96, 1)
    await drawer.getByRole('button', { name: 'Recent' }).click()
    await card.click()
    await page.mouse.click(560, 515)
    await expect(tool('Save')).toBeEnabled()
    await page.keyboard.press('Escape')
    await btn('Edit door1').click()
    await expect(toolbar).toHaveCount(0)
    await expect(page.getByRole('spinbutton', { name: 'Door Size' })).toHaveValue('147')
    expect(preview.state.doors).toHaveLength(count + 1)
    expect(errors).toEqual([])
  })

  test('placement wheel rotates and scales an NPC copy without moving the camera or modifying the source', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const { npc, errors, btn } = await openSceneTools(page)
    const count = preview.state.spawns.length
    const size = npc.size
    await btn('Add to scene').click()
    const drawer = page.getByRole('complementary', { name: 'Add to scene' })
    await drawer.locator('[data-model="' + npc.id + '"]').click()
    await page.mouse.click(560, 515)
    const toolbar = page.getByRole('group', { name: 'Placement tools' })
    await expect(toolbar.getByRole('button', { name: 'Save' })).toBeEnabled({ timeout: 15000 })
    const view = () => page.evaluate(() => {
      const { CameraController: camera, currentScene: scene } = (window as any).gameController
      const ghost = scene.getNodeByName('catalogue-preview')
      return { camera: camera.camera.position.asArray(), zoom: window.devicePixelRatio,
        yaw: ghost.rotation.y, scale: ghost.scaling.y }
    })
    const before = await view()
    await page.mouse.move(400, 420)
    await page.mouse.wheel(0, 100)
    await expect.poll(async () => (await view()).yaw).not.toBe(before.yaw)
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, -100)
    await page.keyboard.up('Control')
    await expect(btn('Save NPC copy')).toBeEnabled()
    const after = await view()
    expect(after.scale).toBeCloseTo(before.scale * 1.05)
    expect(after.camera).toEqual(before.camera)
    expect(after.zoom).toEqual(before.zoom)
    expect(preview.state.spawns).toHaveLength(count)
    await btn('Save NPC copy').click()
    await expect(drawer).toBeVisible()
    expect(preview.state.spawns).toHaveLength(count + 1)
    expect(preview.state.npcTypes.at(-1)).toMatchObject({ name: npc.name, size: expect.closeTo(after.scale * 6, 3) })
    expect(preview.state.npcTypes.at(-1).id).not.toBe(npc.id)
    expect(npc.size).toBe(size)
    expect(errors).toEqual([])
  })

  test('model drawer keeps a lost insert locked across Escape, closing and entering Play', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const { errors, btn, npc } = await openSceneTools(page)
    const count = preview.state.spawns.length
    let inserts = 0
    await page.route(previewBaseUrl + '/api/v1/sage-edit/spawn_2', async route => {
      inserts++
      const response = await route.fetch()
      expect(response.ok()).toBe(true)
      await route.abort('failed')
    })
    const drawer = page.getByRole('complementary', { name: 'Add to scene' })
    const stage = async (search = false, x = 560) => {
      await btn('Add to scene').click()
      if (search) await drawer.getByRole('searchbox').fill(String(npc.id))
      await drawer.locator('[data-model="' + npc.id + '"]').click()
      await page.mouse.click(x, 515)
    }
    const place = page.getByRole('group', { name: 'Placement tools' }).getByRole('button', { name: 'Save', exact: true })
    const warning = page.getByText(/Save unconfirmed.*Reload the zone/)
    await stage()
    await place.click({ timeout: 15000 })
    await expect(warning).toBeVisible()
    await page.keyboard.press('Escape')
    await btn('Close library').click()
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    await stage()
    await expect(warning).toBeVisible()
    await expect(page.locator('.placement-readout output')).not.toHaveText('Loading…', { timeout: 15000 })
    await expect(place).toBeDisabled()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    await btn('Close library').click()
    await btn('Exit Play').click()
    await page.route('**/api/v1/spawn_2s?*', route => route.fulfill({ status: 503, json: [] }), { times: 1 })
    await chooseGameEditorMenuItem(page, 'Reload')
    await expect(page.getByText('Could not load spawns', { exact: true })).toBeVisible({ timeout: 30000 })
    await waitForRealZoneReadiness(page)
    await page.evaluate(() => {
      const camera = (window as any).gameController.CameraController.camera
      camera.position.set(-841.6, -66, -97.2)
      camera.rotation.set(0.024, 3.15, 0)
    })
    await stage(true)
    await expect(warning).toBeVisible()
    await expect(place).toBeDisabled()
    await page.keyboard.press('Escape')
    await btn('Close library').click()
    await btn('Retry').click()
    await openGameEditorMenu(page)
    await expect(btn('Spawns')).toBeEnabled({ timeout: 30000 })
    await btn('Game Editor menu').click()
    // The lost insert was saved, so its NPC now stands at the first point.
    // A model dropped there would join that NPC's group instead.
    await stage(false, 760)
    await expect(place).toBeEnabled({ timeout: 15000 })
    expect(inserts).toBe(1)
    expect(preview.state.spawns).toHaveLength(count + 1)
    expect(errors).toEqual([])
  })

  test('door and location drawers prevent duplicates after losing a create response', async ({ page }) => {
    const errors = await openBefallen(page)
    const base = previewBaseUrl + '/api/v1'
    const doors = preview.state.doors.length
    const traps = preview.state.traps.length
    for (const kind of ['door', 'trap']) {
      await page.route(base + '/' + kind, async route => {
        const response = await route.fetch()
        expect(response.ok()).toBe(true)
        await route.abort('failed')
      })
    }
    const warning = /Save unconfirmed.*Reload the zone/
    await chooseGameEditorMenuItem(page, 'Doors')
    const panel = page.getByRole('complementary', { name: 'Doors' })
    await panel.getByRole('combobox', { name: 'Select Door' }).click()
    await page.getByRole('option').first().click()
    const add = panel.getByRole('button', { name: /Add Door \[/ })
    const hit = await visibleTerrain(page)
    await add.click()
    await page.mouse.click(hit.clientX, hit.clientY)
    await expect(panel.getByText(warning)).toBeVisible()
    await expect(add).toBeDisabled()
    await panel.getByRole('button', { name: 'Close Doors' }).click()

    const editor = await locationsPanel(page, 'Traps')
    await editor.btn('New Trap').click()
    await editor.place()
    const save = editor.btn('Save')
    await save.click()
    await expect(editor.panel.getByText(warning)).toBeVisible()
    await expect(save).toBeDisabled()
    await editor.btn('Cancel').click()
    await editor.btn('New Trap').click()
    await editor.place()
    await expect(save).toBeDisabled()
    expect(preview.state.doors).toHaveLength(doors + 1)
    expect(preview.state.traps).toHaveLength(traps + 1)
    expect(errors).toEqual([])
  })

  test('model drawer retries a skipped actor once without repeating the save', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const { errors, btn, npc } = await openSceneTools(page)
    const count = preview.state.spawns.length
    await btn('Add to scene').click()
    const drawer = page.getByRole('complementary', { name: 'Add to scene' })
    await drawer.locator('[data-model="' + npc.id + '"]').click()
    await page.mouse.click(560, 515)
    const place = page.getByRole('group', { name: 'Placement tools' }).getByRole('button', { name: 'Save', exact: true })
    await expect(place).toBeEnabled({ timeout: 15000 })
    await page.evaluate(() => {
      const actors = (window as any).gameController.SpawnController
      actors.redraws = []
      actors.addSpawns = async () => 0
      actors.updateSpawn = async (spawn: { id: number }, id: number) => { actors.redraws.push([spawn.id, id]) }
    })
    await place.click()
    await expect(page.getByText('Saved. Reload the zone to refresh the model.')).toBeVisible()
    await expect(drawer).toBeVisible()
    expect(preview.state.spawns).toHaveLength(count + 1)
    expect(await page.evaluate(() => (window as any).gameController.SpawnController.redraws))
      .toEqual([[preview.state.spawns.at(-1).id, npc.id]])
    expect(errors).toEqual([])
  })

  test('model drawer retries the zone item list and paginates after the cards in portrait', async ({ page }) => {
    let failed = true
    await page.route('**/api/v1/ground_spawns?*', route => failed
      ? route.fulfill({ status: 503, json: { error: 'Temporarily unavailable' } })
      : route.fulfill({ json: [] }))
    const { errors, btn } = await openSceneTools(page)
    await btn('Add to scene').click()
    const drawer = page.getByRole('complementary', { name: 'Add to scene' })
    await drawer.getByRole('button', { name: 'Items', exact: true }).click()
    await drawer.getByRole('button', { name: 'This zone' }).click()
    const retry = drawer.getByRole('button', { name: /Retry/ })
    await expect(retry).toBeVisible()
    failed = false
    await retry.click()
    await expect(drawer.getByText('No matching models')).toBeVisible()
    await page.setViewportSize({ width: 390, height: 800 })
    await drawer.getByRole('button', { name: 'Doors', exact: true }).click()
    const more = drawer.getByRole('button', { name: 'More', exact: true })
    await expect(more).toBeVisible()
    expect(await more.evaluate(el => el.getBoundingClientRect().left >= el.previousElementSibling!.getBoundingClientRect().right))
      .toBe(true)
    expect(errors).toEqual([])
  })

  test('scene tools place independent and linked copies and restore a canceled move', async ({ page }) => {
    const { errors, source, target, action, btn } = await openSceneTools(page)
    const count = preview.state.spawns.length
    const groups = preview.state.spawngroups.length
    const original = { ...source }
    const models = () => page.evaluate(() => Object.keys((window as any).gameController.SpawnController.spawns).length)
    const before = await models()
    await target()
    await action('Move & turn')
    await expect.poll(models).toBe(before + 1)
    const position = () => page.evaluate(id => {
      const actors = (window as any).gameController.SpawnController
      actors.setSpawnLOD(200)
      return {
        position: actors.spawns[Number.MAX_SAFE_INTEGER]?.rootNode.position.asArray(),
        body: actors.spawns[id].rootNode.isEnabled(),
      }
    }, source.id)
    await expect.poll(position).toMatchObject({ body: false })
    const start = await position()
    await page.mouse.move(410, 570)
    await page.mouse.down()
    await page.mouse.move(810, 490, { steps: 8 })
    await page.mouse.up()
    await expect.poll(position).not.toEqual(start)
    const moved = await position()
    await page.keyboard.press('Control+z')
    await expect.poll(position).toEqual(start)
    await expect(btn('Undo change')).toBeDisabled()
    await btn('Redo change').click()
    await expect.poll(position).toEqual(moved)
    await btn('Face me').click()
    await btn('Cancel').click()
    await expect.poll(models).toBe(before)
    await expect.poll(position).toMatchObject({ body: true })
    expect(source).toEqual(original)
    for (const link of [false, true]) {
      await target()
      await action('Duplicate')
      if (link) {
        await page.getByRole('combobox', { name: 'Spawn group' }).click()
        await page.getByRole('option', { name: /Share group/ }).click()
        await expect(page.locator('.MuiMenu-root')).toHaveCount(0)
      }
      await expect(btn('Place')).toBeDisabled()
      await page.mouse.click(link ? 635 : 815, 540)
      await expect.poll(models).toBe(before + (link ? 2 : 1))
      await page.getByRole('spinbutton', { name: 'Facing' }).fill('176')
      await btn('Place').click()
      await expect(btn('Close spawn editor')).toBeVisible()
      await btn('Close spawn editor').click()
      expect(preview.state.spawns).toHaveLength(count + (link ? 2 : 1))
      expect(preview.state.spawngroups).toHaveLength(groups + 1)
      const copy = preview.state.spawns.at(-1)
      expect(copy.heading).toBe(176)
      expect(copy.pathgrid).toBe(0)
      expect(copy.spawngroup_id === source.spawngroup_id).toBe(link)
      expect(copy.x).not.toBe(source.x)
      expect(source).toEqual(original)
    }
    await expect(btn('Play')).toHaveCount(1)
    expect(errors).toEqual([])
  })

  test('Play movement stays attached to the player while moving a spawn', async ({ page }) => {
    const { source, target, btn, action, errors } = await openSceneTools(page)
    const before = { ...source }
    const view = () => page.evaluate(() => {
      const { CameraController: c } = (window as any).gameController
      const point = (v: any) => v.asArray().map((n: number) => +n.toFixed(4))
      return {
        feet: point(c.play.player.feet), position: point(c.camera.position), rotation: point(c.camera.rotation),
        distance: c.play.distance, paused: c.play.paused, keys: c.movementKeys.size, speed: c.camera.speed,
      }
    })
    // The OS can keep sending key repeats from the previous mode after a
    // tool has released all the held keys. They must never start a new action.
    const repeatHeldKeys = async () => {
      const canvas = page.locator('#renderCanvas')
      await canvas.focus()
      const before = await view()
      await canvas.evaluate(el => {
        for (const [key, code] of [['Shift', 'ShiftLeft'], ['e', 'KeyE'], [' ', 'Space']]) {
          el.dispatchEvent(new KeyboardEvent('keydown', { key, code, repeat: true, bubbles: true, cancelable: true }))
        }
      })
      expect(await view()).toEqual(before)
    }
    // Once regions are ready, sample the first frame before the human model resolves.
    await page.evaluate(() => (window as any).gameController.ZoneController.ensureRegions())
    const initial = await btn('Play').evaluate(el => {
      (el as HTMLButtonElement).click()
      const { play, camera } = (window as any).gameController.CameraController
      const eye = play.player.feet.clone()
      eye.y += 5.1
      return { ready: play.avatar.ready, distance: camera.position.subtract(eye).length() }
    })
    expect(initial.ready).toBe(false)
    expect(initial.distance).toBeGreaterThan(3)
    await expect(btn('Exit Play')).toBeVisible()
    // The real human rig can still be converting on a cold client. Once
    // loaded, hiding and restoring the avatar must happen with the panel.
    await page.waitForFunction(() => (window as any).gameController.CameraController.play.avatar?.ready,
      null, { timeout: 65000 })
    const playerShown = () => page.evaluate(() =>
      (window as any).gameController.CameraController.play.avatar.root.isEnabled())
    expect(await playerShown()).toBe(true)
    const start = await view()
    await target()
    await action('Aggro & assist')
    await expect.poll(playerShown).toBe(false)
    await btn('Cancel').click()
    await expect.poll(playerShown).toBe(true)
    await target()
    await action('Spawn settings')
    await action('Roam area')
    await btn('Draw on ground').click()
    await expect.poll(playerShown).toBe(false)
    await btn('Pick first corner').click()
    await expect.poll(playerShown).toBe(true)
    await btn('Cancel').click()
    await expect.poll(view).toEqual(start)
    await target()
    await action('Move & turn')
    await expect.poll(playerShown).toBe(true)
    await page.mouse.click(365, 530)
    await expect(btn('Save')).toBeEnabled()
    await repeatHeldKeys()
    await page.mouse.move(430, 460)
    await page.mouse.wheel(0, -100)
    await expect.poll(async () => (await view()).distance).toBeLessThan(start.distance)
    expect(await view()).toMatchObject({ paused: false, feet: start.feet })
    await page.keyboard.down('w')
    await expect.poll(async () => (await view()).feet).not.toEqual(start.feet)
    await page.keyboard.up('w')
    await page.keyboard.press('Escape')
    await expect(btn('Exit Play')).toBeVisible()
    expect((await view()).feet).not.toEqual(start.feet)
    expect(source).toEqual(before)
    expect(errors).toEqual([])
  })

  test('scene tools allow Duplicate to retry if the source timer fails before the copy is sent', async ({ page }) => {
    const { source, target, btn, action, errors } = await openSceneTools(page)
    const spawnCount = preview.state.spawns.length
    const editUrl = '**/api/v1/sage-edit/spawn_2/' + source.id
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    await page.route(editUrl, async route => {
      await wait
      await route.fulfill({ status: 422, json: { error: 'Rejected timer' } })
    }, { times: 1 })
    let copies = 0
    page.on('request', req => { if (req.url().endsWith('/sage-edit/spawn_copy')) copies++ })
    await target('left')
    await btn('Advanced ›').click()
    try {
      const timer = page.getByLabel('Respawn (s)')
      const pending = page.waitForRequest(editUrl)
      await timer.fill(String(source.respawntime + 60))
      await timer.blur()
      await pending
      await btn('Spawn actions').click()
      await action('Duplicate')
      await page.mouse.click(385, 540)
      await btn('Place').click()
      await expect(btn('Place')).toBeDisabled()
    } finally {
      release()
    }
    await expect(page.getByRole('complementary', { name: 'Duplicate spawn' })).toContainText('source spawn')
    expect(copies).toBe(0)
    await btn('Place').click()
    await expect(btn('Close spawn editor')).toBeVisible()
    expect(copies).toBe(1)
    expect(preview.state.spawns).toHaveLength(spawnCount + 1)
    expect(preview.state.spawns.at(-1).respawntime).toBe(source.respawntime)
    expect(errors).toEqual([])
  })

  test('scene tools keep a rejected move visible for retry in Play Mode', async ({ page }) => {
    const { source, target, btn, action, errors } = await openSceneTools(page)
    const before = { ...source }
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    await target()
    await action('Move & turn')
    await page.mouse.click(365, 530)
    await page.getByRole('spinbutton', { name: 'Facing' }).fill('127')
    const pose = () => page.evaluate(() => {
      const gc = (window as any).gameController
      const actor = gc.SpawnController.spawns[Number.MAX_SAFE_INTEGER]
      return { position: actor?.rootNode.position.asArray() ?? null, paused: gc.CameraController.play.paused }
    })
    await expect(btn('Save')).toBeEnabled()
    const draft = await pose()
    expect(draft.position).not.toBeNull()
    const visibleRing = () => page.evaluate(() => {
      const { targetRing } = (window as any).gameController.SpawnController
      return targetRing?.isEnabled() ? targetRing.metadata.spawnId : null
    })
    expect(await visibleRing()).toBeNull()
    await page.route('**/api/v1/sage-edit/spawn_2/' + source.id,
      route => route.fulfill({ status: 422, json: { error: 'Rejected move' } }), { times: 1 })
    await btn('Save').click()
    await expect(btn('Retry move')).toBeEnabled()
    expect(await pose()).toEqual(draft)
    expect(await visibleRing()).toBeNull()
    expect(source).toEqual(before)
    await btn('Retry move').click()
    await expect.poll(pose).toEqual({ position: null, paused: false })
    await expect.poll(visibleRing).toBe(source.id)
    const moved = preview.state.spawns.find((s: any) => s.id === source.id)
    expect(moved.heading).toBe(127)
    expect(moved.x).not.toBe(before.x)
    expect(errors).toEqual([])
  })

  async function delayGroupPreview(page: Page) {
    const index = await page.evaluate(() => {
      const actors = (window as any).gameController.SpawnController
      const gates = actors.previewGates ??= []
      const index = gates.length
      const resolve = actors.resolveAvailableSpawnModel.bind(actors)
      actors.resolveAvailableSpawnModel = async (npc: any) => {
        actors.resolveAvailableSpawnModel = resolve
        await new Promise<void>(done => { gates[index] = done })
        return resolve(npc)
      }
      return index
    })
    return {
      started: () => page.waitForFunction(i => !!(window as any).gameController.SpawnController.previewGates[i], index),
      release: () => page.evaluate(i => (window as any).gameController.SpawnController.previewGates[i](), index),
    }
  }

  test('scene tools edit the displayed NPC when selection changes during a group preview', async ({ page }) => {
    const state = preview.state
    const [first, second] = state.spawns.filter((s: any) => s.zone === 'befallen')
    const base = state.spawnentries.find((e: any) => e.spawngroup_id === second.spawngroup_id)
    const other = { ...state.npcTypes.find((n: any) => n.id === base.npc_id), id: 99107, name: 'a_second_keeper' }
    state.npcTypes.push(other)
    state.spawnentries.push({ ...base, npc_id: other.id, chance: 30 })
    const { errors, btn } = await openSceneTools(page)
    await selectSpawnFromScene(page, first.id)
    await expect(page.getByRole('heading', { name: 'Spawn #' + first.id })).toBeVisible()
    const slow = await delayGroupPreview(page)
    await page.evaluate(id => (window as any).gameController.canvas.dispatchEvent(
      new CustomEvent('sage-spawn-group', { detail: { id, left: 290, top: 240 } })), second.id)
    await page.getByRole('menuitemradio').filter({ hasText: 'second keeper' }).click()
    await slow.started()
    await selectSpawnFromScene(page, second.id)
    await expect(page.getByRole('heading', { name: 'Spawn #' + second.id })).toBeVisible()
    await expect(btn('Advanced ›')).toBeDisabled()
    await slow.release()
    await btn('Advanced ›').click()
    await btn('Edit NPC').click()
    await expect(page.getByRole('dialog')).toContainText('NPC #' + other.id)
    expect(errors).toEqual([])
  })

  test('scene tools keep stacked names selectable when a preview is canceled just after replacement', async ({ page }) => {
    const row = preview.state.spawns.find((s: any) => s.zone === 'befallen')
    const second = { ...row, id: 99506, x: -127, y: -837, z: -68, pathgrid: 0 }
    preview.state.spawns.push(second)
    const { errors, source, npc } = await openSceneTools(page)
    const result = await page.evaluate(async ({ source, npc, neighbor }) => {
      const actors = (window as any).gameController.SpawnController
      const before = actors.spawns[source.id].nameplateMesh
      const abort = new AbortController()
      const add = actors.addSpawn
      actors.addSpawn = async (...args: any[]) => {
        const count = await add.apply(actors, args)
        abort.abort()
        return count
      }
      try {
        await actors.updateSpawn({ ...source, spawnentries: [{ npc_id: npc.id, npc_type: npc }] },
          npc.id, { signal: abort.signal })
      } finally {
        actors.addSpawn = add
      }
      const a = actors.spawns[source.id].nameplateMesh
      const b = actors.spawns[neighbor].nameplateMesh
      return {
        replaced: before.isDisposed() && before !== a,
        stacked: !!a.metadata.stack && a.metadata.stack === b.metadata.stack,
        selectable: a.isPickable && b.isPickable,
      }
    }, { source, npc, neighbor: second.id })
    expect(result).toEqual({ replaced: true, stacked: true, selectable: true })
    expect(errors).toEqual([])
  })

  test('scene tools close a pending finder preview without reopening or retargeting Play Mode', async ({ page }) => {
    const state = preview.state
    const row = state.spawns.find((s: any) => s.zone === 'befallen')
    const base = state.spawnentries.find((e: any) => e.spawngroup_id === row.spawngroup_id)
    const other = { ...state.npcTypes.find((n: any) => n.id === base.npc_id), id: 99503, name: 'Temple_Warden' }
    state.npcTypes.push(other)
    state.spawnentries.push({ ...base, npc_id: other.id, chance: 10 })
    const second = { ...row, id: 99506, x: -154, y: -848, z: -68, pathgrid: 0 }
    state.spawns.push(second)
    const { errors, btn } = await openSceneTools(page)
    await btn('Play').click()
    await btn('Find in zone').click()
    const older = await delayGroupPreview(page)
    const panel = page.getByRole('complementary', { name: 'Find in zone' })
    await panel.getByRole('searchbox').fill('Warden')
    const matches = panel.getByRole('button', { name: /^Temple Warden/ })
    await matches.first().click()
    await older.started()
    await expect(matches.first()).toHaveAttribute('aria-busy', 'true')
    const slow = await delayGroupPreview(page)
    await matches.nth(1).click()
    await slow.started()
    await older.release()
    await expect.poll(() => page.evaluate(id => {
      const actors = (window as any).gameController.SpawnController
      return [actors.spawnUpdates.has(id), actors.spawns[id].spawnEntry.npcTypeId]
    }, row.id)).toEqual([false, base.npc_id])
    await expect(matches.nth(1)).toHaveAttribute('aria-busy', 'true')
    await panel.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(btn('Exit Play')).toBeVisible()
    await slow.release()
    await expect.poll(() => page.evaluate(id => {
      const { SpawnController: actors, CameraController: camera } = (window as any).gameController
      return [actors.spawnUpdates.has(id), actors.spawns[id].spawnEntry.npcTypeId, actors.selectedSpawnId, camera.play.paused]
    }, second.id)).toEqual([false, base.npc_id, null, false])
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(btn('Exit Play')).toBeVisible()
    expect(errors).toEqual([])
  })

  test('scene tools show the previewed group member on nearby map dots', async ({ page }) => {
    const state = preview.state
    const origin = state.spawns.find((s: any) => s.zone === 'befallen')
    const first = state.spawnentries.find((e: any) => e.spawngroup_id === origin.spawngroup_id)
    const base = state.npcTypes.find((n: any) => n.id === first.npc_id)
    const group = 99502
    state.npcTypes.push({ ...base, id: 99503, name: 'Temple_Warden' })
    state.spawngroups.push({ id: group, name: 'temple' })
    state.spawnentries.push({ ...first, spawngroup_id: group, chance: 50 },
      { ...first, spawngroup_id: group, npc_id: 99503, chance: 50 })
    state.spawns.push({ ...origin, id: 99501, spawngroup_id: group, pathgrid: 0, x: -136, y: -847, z: -68 })
    const { target, action, btn, errors } = await openSceneTools(page)
    await btn('Find in zone').click()
    await page.getByRole('searchbox').fill('Warden')
    await page.locator('.scene-results').getByRole('button', { name: /^Temple Warden/ }).click()
    await expect(page.getByRole('menu', { name: 'Temple Warden' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await target()
    await action('Aggro & assist')
    await expect(page.locator('.scene-map circle title')).toContainText(['Temple Warden'])
    await btn('Cancel').click()
    expect(errors).toEqual([])
  })

  test('Play keeps the session through the Game Editor menu and full spawn editor', async ({ page }) => {
    const { errors, btn } = await openSceneTools(page)
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    await btn('Game Editor menu').click()
    await expect(btn('Spawns')).toBeVisible()
    await expect(btn('Game Editor menu')).toHaveAttribute('aria-expanded', 'true')
    await btn('Spawns').click()
    await btn('Edit').first().click()
    await expect(btn('Close spawn editor')).toBeVisible()
    await expect(btn('Exit Play')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(btn('Close spawn editor')).toHaveCount(0)
    await expect(btn('Exit Play')).toBeVisible()
    expect(errors).toEqual([])
  })

  test('Play Add walks the player through browsing, staging and canceling an NPC', async ({ page }) => {
    const { errors, btn, npc } = await openSceneTools(page)
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    const state = () => page.evaluate(() => {
      const c = (window as any).gameController.CameraController
      return { feet: c.play.player.feet.asArray(), free: c.freeCamera, paused: c.play.paused,
        distance: c.play.distance, shown: c.play.avatar.root.isEnabled() }
    })
    const start = await state()
    await btn('Add to scene').click()
    const drawer = page.getByRole('complementary', { name: 'Add to scene' })
    await expect(drawer).toBeVisible()
    await expect.poll(state).toMatchObject({ paused: false, free: false, shown: true, distance: start.distance })
    await page.keyboard.down('w')
    await expect.poll(async () => (await state()).feet).not.toEqual(start.feet)
    await page.keyboard.up('w')
    const search = drawer.getByRole('searchbox')
    await search.fill('wolf')
    await page.keyboard.press('Escape')
    await expect(drawer).toBeVisible()
    await search.fill(String(npc.id))
    await drawer.locator('[data-model="' + npc.id + '"]').first().click()
    await page.mouse.click(560, 515)
    await expect(page.getByRole('group', { name: 'Placement tools' })).toBeVisible()
    const staged = await state()
    await page.keyboard.down('s')
    await expect.poll(async () => (await state()).feet).not.toEqual(staged.feet)
    await page.keyboard.up('s')
    await page.keyboard.press('Escape')
    await btn('Close library').click()
    await expect(btn('Exit Play')).toBeVisible()
    expect(await state()).toMatchObject({ paused: false, free: false, distance: start.distance })
    const count = preview.state.spawns.length
    await page.keyboard.press('Insert')
    await expect(drawer).toBeVisible()
    await search.fill(String(npc.id))
    await drawer.locator('[data-model="' + npc.id + '"]').first().click()
    await page.mouse.click(560, 515)
    await page.getByRole('group', { name: 'Placement tools' }).getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(() => preview.state.spawns.length).toBe(count + 1)
    await btn('Close library').click()
    await btn('Find in zone').click()
    const finder = page.getByRole('complementary', { name: 'Find in zone' })
    await finder.getByRole('searchbox').fill('acolyte')
    await btn('Focus a necro acolyte').first().click()
    await expect.poll(state).toMatchObject({ paused: true, free: false })
    const focused = await state()
    await page.locator('#renderCanvas').focus()
    await page.keyboard.down('w')
    await expect.poll(async () => (await state()).feet).not.toEqual(focused.feet)
    await page.keyboard.up('w')
    await page.keyboard.press('Escape')
    await expect(btn('Exit Play')).toBeVisible()
    expect(errors).toEqual([])
  })

  test('Clicking an NPC in Play opens the same encounter controls and keeps player movement', async ({ page }) => {
    const { target, btn, errors } = await openSceneTools(page)
    const editor = page.getByRole('complementary', { name: 'Spawn editor' })
    await target('left')
    await expect(btn('Add loot')).toBeVisible()
    const editControls = await editor.ariaSnapshot()
    await btn('Close spawn editor').click()
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    await target('left')
    await expect(btn('Add loot')).toBeVisible()
    await expect.poll(() => editor.ariaSnapshot()).toEqual(editControls)
    await expect(btn('Target actions')).toHaveCount(0)
    await expect(btn('Exit Play')).toBeVisible()
    const feet = () => page.evaluate(() => (window as any).gameController.CameraController.play.player.feet.asArray())
    const before = await feet()
    await page.keyboard.down('w')
    await expect.poll(feet).not.toEqual(before)
    await page.keyboard.up('w')
    await btn('Rotate').click()
    await expect(page.getByRole('group', { name: 'Placement tools' })).toBeVisible()
    await btn('Cancel placement').click()
    await expect(btn('Exit Play')).toBeVisible()
    expect(errors).toEqual([])
  })

  test('Live stays idle when the rule is off', async ({ page }) => {
    const actions: string[] = []
    await page.route('**/eqemuserver/live-positions?*', route => {
      actions.push(new URL(route.request().url()).searchParams.get('action')!)
      return route.fulfill({ json: {status: 'disabled'} })
    })
    const errors = await openBefallen(page)
    await expect.poll(() => actions).toEqual(['atlas', 'check'])
    await expect(page.getByRole('button', {name: 'Live', exact: true})).toHaveCount(0)
    await page.getByRole('button', {name: 'Play', exact: true}).click()
    await expect(page.getByRole('button', {name: 'Exit Play'})).toBeVisible()
    await expect(page.getByRole('button', {name: 'Live', exact: true})).toHaveCount(0)
    await expect(page.getByRole('button', {name: 'Start zone'})).toHaveCount(0)
    expect(actions).toEqual(['atlas', 'check'])
    expect(errors).toEqual([])
  })

  async function mockLiveFeed(page: Page, changes: (number | string)[][], actions = false, { heartbeats = true } = {}) {
    await page.route('**/eqemuserver/live-positions?*', route => {
      const action = new URL(route.request().url()).searchParams.get('action')
      if (action === 'atlas') return route.fulfill({ json: { status: 'enabled', zones: [] } })
      return route.fulfill({ json: action === 'check' ? {status: 'enabled'} : {status: 'ok', instances: [0, 31], actions} })
    })
    await page.addInitScript(({ changes, heartbeats, actions }) => {
      const w = window as any
      const original = window.fetch
      w.connections = []
      w.playStreams = []
      w.liveBoots = []
      w.liveActions = actions
      window.fetch = async (url, init) => {
        if (!String(url).includes('live-positions?') || !String(url).includes('action=stream')) return original(url, init)
        const instance = new URL(String(url)).searchParams.get('instance')
        let stop: (close: boolean) => void
        const stream = new ReadableStream({
          start(controller) {
            w.connections.push('start-' + instance)
            const play = new URL(String(url)).searchParams.get('play')
            w.playStreams.push(play)
            w.liveBoots.push(new Headers(init?.headers).get('X-Spire-Live-Boot'))
            const encoder = new TextEncoder()
            let ended = false
            let timer: number | undefined
            const abort = () => stop(true)
            stop = close => {
              if (ended) return
              ended = true
              window.clearInterval(timer)
              init?.signal?.removeEventListener('abort', abort)
              w.connections.push('stop-' + instance)
              if (close) controller.close()
            }
            const send = (frame: Record<string, unknown>) => {
              if (ended) return
              controller.enqueue(encoder.encode(JSON.stringify({status: 'ok', ...frame}) + '\n'))
              if (frame.status && frame.status !== 'ok') stop(true)
            }
            w.liveFrame = send
            init?.signal?.addEventListener('abort', abort, {once: true})
            send({full: true, removed: [], changes, play_active: play && w.liveActions ? true : undefined})
            if (heartbeats) timer = window.setInterval(() => send({changes: [], removed: []}), 2000)
          },
          cancel() { stop(false) },
        })
        const headers = new Headers({'Content-Type': 'application/x-ndjson'})
        if (w.liveActions != null) headers.set('X-Spire-Live-Actions', String(w.liveActions))
        return new Response(stream, {headers})
      }
    }, { changes, heartbeats, actions })
  }

  test('world zoom selects a populated instance and follows a surveyed exit without opening 3D', async ({ page }) => {
    await mockLiveFeed(page, [
      [7, 0, -70, 105, 20, 64, 'Mirae', 0, 0, 1, 0, 0, 6, 3, 25, 101, 119],
      [8, 1, 20, 50, 0, 0, 'Guard', 0, 0, 1, 0, 0, 6, 3, 22, 107, 119],
    ])
    await page.route('**/eqemuserver/live-positions?*', route => {
      const action = new URL(route.request().url()).searchParams.get('action')
      return action === 'atlas' ? route.fulfill({ json: {
        status: 'enabled', zones: [{ zone: 54, version: 0, players: 1, instance: 31 }],
      } }) : route.fallback()
    })
    await page.route('**/assets/eq-maps/*.txt', route => route.fulfill({
      contentType: 'text/plain', body: route.request().url().endsWith('/gfaydark.txt') ?
        'L -2600, -2600, 0, 2600, 2600, 0, 0, 0, 0\nP -700, -900, 3, 0, 0, 0, 2, to_Crushbone' : '',
    }))
    await page.goto(previewBaseUrl + '/game-editor')
    const pin = gameEditor(page).getByRole('button', { name: /Greater Faydark · 1 player/ })
    await expect(pin).toBeVisible()
    for (let i = 0; i < 3; i++) {
      await pin.evaluate(el => {
        const box = el.getBoundingClientRect()
        el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -260,
          clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }))
      })
    }
    const map = gameEditor(page).getByRole('region', { name: 'The Greater Faydark map' })
    await expect(map).toBeVisible()
    await expect(page.getByLabel('Zone instance')).toHaveValue('31')
    await expect(map.getByRole('button', { name: 'Select Guard' })).toHaveCount(0)
    await map.getByRole('button', { name: 'Select Mirae' }).press('Enter')
    const player = gameEditor(page).getByRole('region', { name: 'Mirae' })
    await expect(player).toContainText('105.0, -70.0, 20.0')
    await page.evaluate(() => (window as any).liveFrame({ changes: [[7, 12, 150, 30, 64]], removed: [] }))
    await expect(player).toContainText('150.0, 12.0, 30.0')
    await page.evaluate(() => (window as any).liveFrame({ changes: [], removed: [7] }))
    await expect(player).toHaveCount(0)
    await map.getByRole('button', { name: 'Map of Crushbone' }).press('Enter')
    await expect(gameEditor(page).getByRole('region', { name: 'Crushbone map' })).toBeVisible()
    await expect(page.locator('#renderCanvas')).toHaveCount(0)
    await gameEditor(page).getByRole('button', { name: 'Back to Norrath' }).press('Enter')
    await expect(gameEditor(page).getByRole('region', { name: 'Norrath' })).toBeVisible()
    await expect.poll(() => page.evaluate(() => (window as any).connections))
      .toEqual(['start-31', 'stop-31', 'start-0', 'stop-0'])
  })

  async function openPlayerMap(page: Page, players: (number | string)[][],
    survey = 'L -3000, -1500, 0, 3000, 1500, 0, 0, 0, 0') {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await startUnlinked(page)
    await mockLiveFeed(page, players)
    // These tests supply their own line work, which cannot match Befallen's terrain.
    await page.route('**/static/atlas/zones/manifest.json', route => route.fulfill({ status: 404 }))
    await page.route('**/assets/eq-maps/*.txt', route => route.fulfill({
      contentType: 'text/plain', body: route.request().url().endsWith('/befallen.txt') ? survey : '',
    }))
    await page.goto(previewBaseUrl + '/game-editor')
    await zoneSearch(page).fill('befallen')
    await page.getByRole('option', { name: 'Befallen - befallen', exact: true }).press('Enter')
    return gameEditor(page).getByRole('region', { name: 'Befallen map', exact: true })
  }

  test('zone map exit diamonds stay at their coordinates when text flips or slides inward', async ({ page }) => {
    // A player at the identical EQ coordinates gives an independent screen projection.
    const map = await openPlayerMap(page, [
      [7, 0, 0, 1488, 3, 64, 'North', 0, 0, 1, 0, 0, 6, 3, 25, 101, 119],
      [8, 0, 2930, 0, 3, 64, 'West', 0, 0, 1, 0, 0, 6, 3, 25, 102, 119],
    ], [
      'L -3000, -1500, 0, 3000, 1500, 0, 0, 0, 0',
      'P 0, -1488, 3, 0, 0, 0, 2, to_Crushbone',
      'P -2930, 0, 3, 0, 0, 0, 2, to_Oasis_of_Marr',
    ].join('\n'))
    const check = async (zone: string, player: string) => {
      const exit = map.getByRole('button', { name: 'Map of ' + zone, exact: true })
      const pin = map.getByRole('button', { name: 'Select ' + player, exact: true })
      await expect(exit).toBeVisible()
      await expect(pin).toBeVisible()
      const point = await pin.evaluate(el => el.getBoundingClientRect().toJSON())
      const diamond = await exit.evaluate(el => {
        const rect = el.getBoundingClientRect()
        const style = getComputedStyle(el, '::after')
        const matrix = new DOMMatrix(style.transform)
        const x = parseFloat(style.left) + parseFloat(style.width) / 2 + matrix.e
        const y = parseFloat(style.top) + parseFloat(style.height) / 2 + matrix.f
        return { x: rect.left + x, y: rect.top + y, below: y < rect.height / 2, inset: x < rect.width / 4 }
      })
      expect(Math.abs(diamond.x - point.x - point.width / 2)).toBeLessThan(1)
      expect(Math.abs(diamond.y - point.y - point.height / 2)).toBeLessThan(1)
      return diamond
    }
    expect((await check('Crushbone', 'North')).below).toBe(false)
    await map.press('ArrowDown')
    expect((await check('Crushbone', 'North')).below).toBe(true)
    await map.press('ArrowRight')
    expect((await check('Oasis of Marr', 'West')).inset).toBe(true)
  })

  test('zone map NPCs are opt-in, selectable by dot and keyboard, and share one Live stream', async ({ page }) => {
    const guard = [8, 1, 780, 460, 6, 64, 'Guard', 101, 0, 1, 0, 0, 6, 3, 15, 101, 119]
    const scout = [9, 1, 780, 460, 12, 64, 'Scout', 102, 0, 1, 0, 0, 6, 3, 33, 102, 119]
    const map = await openPlayerMap(page, [
      [7, 0, -760, -370, 3, 64, 'Mirae', 0, 0, 1, 0, 0, 6, 3, 25, 103, 119], guard, scout,
    ])
    const toggle = page.getByRole('button', { name: 'Show NPCs' })
    const dots = map.locator('canvas.atlas-npcs')
    const info = page.locator('.atlas-npc-info')
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(dots).toHaveCount(0)
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(dots).toHaveCount(1)
    await expect(map.locator('.atlas-player')).toHaveCount(1)
    const focus = map.locator('.atlas-npc-key')
    const dot = await focus.evaluate(el => {
      const r = el.getBoundingClientRect()
      const x = r.x + r.width / 2, y = r.y + r.height / 2
      const canvas = document.querySelector('canvas.atlas-npcs') as HTMLCanvasElement
      const box = canvas.getBoundingClientRect()
      const [red, green, blue] = canvas.getContext('2d')!.getImageData(
        Math.floor((x - box.x) * canvas.width / box.width), Math.floor((y - box.y) * canvas.height / box.height), 1, 1).data
      return { x, y, red, green, blue }
    })
    expect(dot.red).toBeGreaterThan(Math.max(dot.green, dot.blue) + 50)
    await page.mouse.click(dot.x, dot.y)
    await expect(info).toContainText('Level 15')
    await info.getByRole('combobox', {name: 'NPCs here'}).selectOption('9')
    await expect(info).toContainText('Level 33')
    await expect(info.getByRole('button', {name: 'View in 3D'})).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(info).toHaveCount(0)
    await expect(map).toBeVisible()
    await focus.press('Home')
    await focus.press('Enter')
    await expect(info).toContainText('Level 15')
    // An illusion refreshes the panel. A repop using the same runtime id
    // must never transfer the selection to the next occupant.
    await page.evaluate(row => (window as any).liveFrame({changes: [row], removed: []}),
      [...guard.slice(0, 9), 54, ...guard.slice(10, 14), 27, 101, 119])
    await expect(info).toContainText('Level 27')
    await page.evaluate(row => (window as any).liveFrame({changes: [row], removed: []}),
      [...guard.slice(0, 15), 997, 119])
    await expect(info).toHaveCount(0)
    await toggle.click()
    await expect(dots).toHaveCount(0)
    await expect(focus).toHaveCount(0)
    expect(await page.evaluate(() => (window as any).connections)).toEqual(['start-0'])
    expect(await page.evaluate(() => (window as any).playStreams)).toEqual([null])
  })

  test('zone map NPC search filters paint, hit targets and stacks while players keep moving on one feed', async ({page}) => {
    const guard = [8, 1, 1450, 250, 6, 64, '#Guard_Valon001', 101, 0, 1, 0, 0, 6, 3, 15, 101, 119]
    const scout = [9, 1, 1450, 250, 12, 64, 'Scout', 102, 0, 1, 0, 0, 6, 3, 33, 102, 119]
    const map = await openPlayerMap(page, [
      [7, 0, -760, -370, 3, 64, 'Mirae', 0, 0, 1, 0, 0, 6, 3, 25, 103, 119], guard, scout,
    ])
    const toggle = page.getByRole('button', {name: 'Show NPCs'})
    const field = page.getByRole('searchbox', {name: 'Filter NPCs'})
    const count = page.getByLabel('NPC matches')
    const focus = map.locator('.atlas-npc-key')
    const info = page.locator('.atlas-npc-info')
    await expect(field).toHaveCount(0)
    await toggle.click()
    await expect(count).toHaveText('2')
    const point = await focus.evaluate(el => {
      const r = el.getBoundingClientRect()
      return {x: r.left + r.width / 2, y: r.top + r.height / 2}
    })
    await field.fill('vAL_on')
    await expect(count).toHaveText('1 match')
    await page.mouse.click(point.x, point.y)
    await expect(info).toContainText('Guard Valon')
    await expect(info.getByRole('combobox')).toHaveCount(0)
    await field.fill('not-here')
    await expect(count).toHaveText('No matches')
    await expect(info).toHaveCount(0)
    await expect(focus).toHaveCount(0)
    expect(await map.locator('canvas.atlas-npcs').evaluate((el: HTMLCanvasElement) => {
      const pixels = el.getContext('2d')!.getImageData(0, 0, el.width, el.height)
      return pixels.data.some(value => value !== 0)
    })).toBe(false)
    await page.mouse.click(point.x, point.y)
    await expect(info).toHaveCount(0)
    const player = map.getByRole('button', {name: 'Select Mirae'})
    const before = (await player.boundingBox())!.x
    await page.evaluate(() => (window as any).liveFrame({changes: [[7, 300, -370, 3, 64]], removed: []}))
    await expect.poll(async () => (await player.boundingBox())!.x).not.toEqual(before)
    await field.fill('#102')
    await expect(focus).toHaveAccessibleName('Select NPC Scout')
    await field.press('Enter')
    await expect(info).toContainText('Level 33')
    await expect(field).toBeFocused()
    await field.press('Escape')
    await expect(field).toHaveValue('')
    await expect(count).toHaveText('2')
    await expect(info).toHaveCount(0)
    await expect(map).toBeVisible()
    await field.fill('scout')
    await toggle.click()
    await expect(field).toHaveCount(0)
    await toggle.click()
    await expect(field).toHaveValue('')
    expect(await page.evaluate(() => (window as any).connections)).toEqual(['start-0'])
  })

  test('zone map NPC search moves between distant matches and drops stale selections after a repop or renewal', async ({page}) => {
    const west = [8, 1, 2800, 0, 6, 64, 'West_Guard001', 101, 0, 1, 0, 0, 6, 3, 15, 101, 119]
    const east = [9, 1, -2800, 0, 12, 64, 'East_Guard002', 102, 0, 1, 0, 0, 6, 3, 33, 102, 119]
    await openPlayerMap(page, [west, east])
    await page.emulateMedia({reducedMotion: 'no-preference'})
    const field = page.getByRole('searchbox', {name: 'Filter NPCs'})
    const info = page.locator('.atlas-npc-info')
    const count = page.getByLabel('NPC matches')
    const key = page.locator('.atlas-npc-key')
    await page.getByRole('button', {name: 'Show NPCs'}).click()
    await field.fill('guard')
    await expect(count).toHaveText('2 matches')
    const centered = async (name: string) => {
      await expect(info).toContainText(name)
      await expect.poll(async () => {
        const r = await key.boundingBox()
        return r ? Math.abs(r.x + r.width / 2 - 640) : Infinity
      }).toBeLessThan(2)
    }
    await field.press('Enter')
    await centered('West Guard')
    await field.press('Enter')
    await centered('East Guard')
    await expect(field).toBeFocused()
    await expect(count).toHaveText('2 / 2')
    await field.press('Shift+Enter')
    await centered('West Guard')
    await page.getByRole('button', {name: 'Previous NPC match'}).click()
    await centered('East Guard')
    await page.evaluate(row => (window as any).liveFrame({changes: [row], removed: []}),
      [...east.slice(0, 15), 981, 119])
    await expect(info).toHaveCount(0)
    await expect(count).toHaveText('2 matches')
    await page.evaluate(() => (window as any).liveFrame({changes: [], removed: [8]}))
    await expect(count).toHaveText('1 match')
    await page.getByRole('button', {name: 'Next NPC match'}).click()
    await expect(info).toContainText('East Guard')
    await page.evaluate(() => (window as any).liveFrame({status: 'renew'}))
    await expect(count).toHaveText('2 matches')
    await expect(field).toHaveValue('guard')
    await expect(info).toHaveCount(0)
    await page.getByRole('combobox', {name: 'Zone instance'}).selectOption('31')
    await expect(field).toHaveValue('')
    await field.fill('east')
    await expect(count).toHaveText('1 match')
    await page.getByRole('button', {name: 'Clear NPC filter'}).click()
    await expect(field).toBeFocused()
    await expect(count).toHaveText('2')
    await page.evaluate(() => (window as any).liveFrame({status: 'disabled'}))
    await expect(field).toHaveCount(0)
    await expect(count).toHaveCount(0)
  })

  test('zone map NPC search leaves the map and player controls reachable on a narrow screen', async ({page}) => {
    await openPlayerMap(page, [
      [7, 0, -760, -370, 3, 64, 'Mirae', 0, 0, 1, 0, 0, 6, 3, 25, 103, 119],
      [8, 1, 780, 460, 6, 64, 'Guard', 101, 0, 1, 0, 0, 6, 3, 15, 101, 119],
    ])
    await page.getByRole('button', {name: 'Show NPCs'}).click()
    const filter = page.getByRole('searchbox', {name: 'Filter NPCs'})
    await filter.fill('guard')
    const local = page.locator('.atlas-presence')
    for (const width of [320, 390, 736, 900, 1251]) {
      await page.setViewportSize({width, height: 600})
      await expect.poll(() => local.evaluate(el => {
        const r = el.getBoundingClientRect()
        const inside = [...el.querySelectorAll('input, select, button')].every(control => {
          const b = control.getBoundingClientRect()
          return b.width >= 24 && b.height >= 24 && control.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
        })
        return inside && r.left >= 0 && r.right <= innerWidth && el.scrollWidth <= el.clientWidth
      }), {message: `NPC controls at ${width}px`}).toBe(true)
    }
    await page.setViewportSize({width: 320, height: 568})
    await local.getByRole('button', {name: 'Next NPC match'}).click()
    await expect(page.locator('.atlas-npc-info')).toContainText('Guard')
    await page.getByRole('button', {name: 'Players online · 1'}).click()
    await expect(page.locator('.atlas-players .atlas-options')).toContainText('Mirae')
    await expect(filter).toHaveValue('guard')
  })

  test('zone map preserves the NPC canvas through renewal without keeping any clickable actor', async ({page}) => {
    const map = await openPlayerMap(page, [
      [7, 0, -760, -370, 3, 64, 'Mirae', 0, 0, 1, 0, 0, 6, 3, 25, 103, 119],
      [8, 1, 780, 460, 6, 64, 'Guard', 101, 0, 1, 0, 0, 6, 3, 15, 101, 119],
    ])
    const toggle = page.getByRole('button', {name: 'Show NPCs'})
    const focus = map.locator('.atlas-npc-key')
    const info = page.locator('.atlas-npc-info')
    await toggle.click()
    await focus.press('Enter')
    await expect(info).toBeVisible()
    const during = await focus.evaluate(async key => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas.atlas-npcs')!
      const box = canvas.getBoundingClientRect()
      const dot = key.getBoundingClientRect()
      const x = Math.floor((dot.x + dot.width / 2 - box.x) * canvas.width / box.width)
      const y = Math.floor((dot.y + dot.height / 2 - box.y) * canvas.height / box.height)
      const fetch = window.fetch
      let resume!: () => void
      const held = new Promise<void>(resolve => { resume = resolve })
      window.fetch = async (...args) => {
        if (String(args[0]).includes('action=stream')) await held
        return fetch(...args)
      }
      try {
        ;(window as any).liveFrame({status: 'renew'})
        for (let i = 0; i < 8 && key.isConnected; i++) await new Promise(requestAnimationFrame)
        const [r, g, b] = canvas.getContext('2d')!.getImageData(x, y, 1, 1).data
        return {
          painted: canvas.isConnected && r > Math.max(g, b) + 50,
          tracked: !!document.querySelector('.atlas-player, .atlas-npc-key, .atlas-npc-info'),
          blocked: !!document.querySelector('[aria-label="Show NPCs"][aria-pressed="true"]:disabled'),
        }
      } finally {
        window.fetch = fetch
        resume()
      }
    })
    expect(during).toEqual({painted: true, tracked: false, blocked: true})
    await expect(focus).toBeAttached()
    await expect(toggle).toBeEnabled()
    await expect(info).toHaveCount(0)
    await focus.press('Enter')
    await expect(info).toContainText('Guard')
    await page.evaluate(() => (window as any).liveFrame({status: 'disabled'}))
    await expect(map.locator('.atlas-npcs')).toHaveCount(0)
    await expect(info).toHaveCount(0)
    await expect(toggle).toHaveCount(0)
  })

  test('zone map combat glow tracks stacked players and NPCs without movement or a second feed', async ({ page }) => {
    const player = [7, 0, -760, -370, 3, 64, 'Mirae', 0, 0, 1, 0, 0, 6, 3, 25, 103, 119]
    const npc = [8, 1, 780, 460, 6, 64, 'Guard', 101, 0, 1, 0, 0, 6, 3, 15, 101, 119]
    const map = await openPlayerMap(page, [player, npc])
    const update = (changes: (string | number)[][], removed: number[] = []) =>
      page.evaluate(frame => (window as any).liveFrame(frame), {changes, removed})
    await page.getByRole('button', {name: 'Show NPCs'}).click()
    const dot = map.getByRole('button', {name: 'Select Mirae'})
    const key = map.locator('.atlas-npc-key')
    const halo = () => key.evaluate(el => {
      const r = el.getBoundingClientRect()
      const canvas = document.querySelector('canvas.atlas-npcs') as HTMLCanvasElement
      const box = canvas.getBoundingClientRect()
      // Sample outside the plain red disc, on the eight-pixel engagement ring.
      const [red, green, , alpha] = canvas.getContext('2d')!.getImageData(
        Math.floor((r.x + r.width / 2 + 8 - box.x) * canvas.width / box.width),
        Math.floor((r.y + r.height / 2 - box.y) * canvas.height / box.height), 1, 1).data
      return alpha > 180 && red > green + 100
    })
    await expect(dot).toBeVisible()
    expect(await halo()).toBe(false)
    await update([[...player, 1], [...npc, 1]])
    await expect(dot).toHaveAttribute('aria-description', 'In combat')
    await expect(dot.locator('.atlas-light')).toHaveCSS('box-shadow', /255, 18, 56/)
    await expect(key).toHaveAttribute('aria-description', 'In combat')
    await expect.poll(halo).toBe(true)
    await update([[7, -762, -370, 3, 64], [8, 782, 460, 6, 64],
      [9, 0, -762, -370, 3, 64, 'Quell', 0, 0, 1, 0, 0, 6, 3, 25, 104, 119]])
    const stack = map.locator('.atlas-player-stack')
    await expect(stack).toHaveAttribute('aria-description', '1 of 2 players in combat')
    await stack.click()
    const here = page.getByRole('region', {name: 'Players here'})
    await expect(here.locator('button[data-combat]')).toHaveText(/Mirae/)
    await update([player, npc])
    await expect(here.locator('button[data-combat]')).toHaveCount(0)
    await expect(stack).not.toHaveAttribute('data-combat', 'true')
    await expect.poll(halo).toBe(false)
    expect(await page.evaluate(() => (window as any).connections)).toEqual(['start-0'])
  })

  test('zone map mannequin follows the pointer and Escape cancels the drag without leaving the zone', async ({ page }) => {
    const map = await openPlayerMap(page, [])
    const figure = gameEditor(page).getByRole('button', { name: 'Drop into 3D' })
    const ghost = page.locator('.atlas-ghost')
    await figure.hover()
    await page.mouse.down()
    try {
      await page.mouse.move(670, 380, { steps: 4 })
      await expect(ghost).toBeAttached()
      const box = (await ghost.boundingBox())!
      expect.soft(Math.abs(box.x + box.width / 2 - 670)).toBeLessThan(6)
      expect.soft(Math.abs(box.y + box.height - 380)).toBeLessThan(6)
      await expect(ghost).not.toHaveClass(/\binvalid\b/)
      await page.mouse.move(160, 46)
      await expect(ghost).toHaveClass(/\binvalid\b/)
      await page.mouse.move(540, 390)
      await expect(ghost).not.toHaveClass(/\binvalid\b/)
      await page.keyboard.press('Escape')
      await expect(ghost).toHaveCount(0)
    } finally {
      await page.mouse.up()
    }
    await expect(map).toBeVisible()
    await expect(figure).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.locator('#renderCanvas')).toHaveCount(0)
  })

  test('zone map finishes a pan over the toolbar after the original player disappears', async ({ page }) => {
    const map = await openPlayerMap(page, [
      [7, 0, 1000, 500, 3, 64, 'Bryn', 0, 0, 1, 0, 0, 6, 3, 25, 101],
      [8, 0, -1350, -500, 3, 64, 'Mirae', 0, 0, 1, 0, 0, 6, 3, 26, 102],
    ])
    const origin = map.getByRole('button', { name: 'Select Bryn' })
    const other = map.getByRole('button', { name: 'Select Mirae' })
    await origin.hover()
    const start = (await other.boundingBox())!
    await page.mouse.down()
    try {
      await page.mouse.move(425, 270)
      await expect(map).toHaveClass(/\bpanning\b/)
      await page.evaluate(() => (window as any).liveFrame({ changes: [], removed: [7] }))
      await expect(origin).toHaveCount(0)
      // A final move outside the pan surface must still reach the map.
      await page.mouse.move(230, 46)
    } finally {
      await page.mouse.up()
    }
    await expect(map).not.toHaveClass(/\bpanning\b/)
    const end = (await other.boundingBox())!
    expect(start.x - end.x).toBeGreaterThan(180)
    expect(start.y - end.y).toBeGreaterThan(200)
    await other.click()
    await expect(gameEditor(page).getByRole('region', { name: 'Mirae' })).toBeVisible()
  })

  test('zone map keeps grid coordinates left aligned across repeated pans without a survey', async ({ page }) => {
    const map = await openPlayerMap(page, [], '')
    await expect(map.locator('canvas')).toBeVisible()
    await map.evaluate(plane => {
      const ctx = plane.querySelector('canvas')!.getContext('2d')!
      const draw = ctx.fillText.bind(ctx)
      const alignments: string[] = []
      ;(window as any).gridAlignments = alignments
      ctx.fillText = (...args) => {
        if (args[1] === 16) alignments.push(ctx.textAlign)
        draw(...args)
      }
    })
    await map.press('ArrowRight')
    await map.press('ArrowDown')
    await expect.poll(() => page.evaluate(() => (window as any).gridAlignments.length)).toBeGreaterThan(1)
    expect(await page.evaluate(() => (window as any).gridAlignments.every((a: string) =>
      a === 'left' || a === 'start'))).toBe(true)
  })

  test('zone map player names stay visible at the edges and overlapping dots split on zoom', async ({ page }) => {
    const map = await openPlayerMap(page, [
      [7, 0, -20, 0, 3, 64, 'Mirae', 0, 0, 1, 0, 0, 6, 3, 25, 101, 119],
      [8, 0, 20, 0, 7, 64, 'Wylin', 0, 0, 1, 0, 0, 6, 3, 36, 102, 119],
      [9, 0, -2100, 500, 4, 64, 'Ravenshadow', 0, 0, 1, 0, 0, 6, 3, 42, 103, 119],
      [10, 0, 2100, 500, 5, 64, 'Silverthorn', 0, 0, 1, 0, 0, 6, 3, 47, 104, 119],
    ])
    const stack = map.getByRole('button', { name: 'Choose from 2 players', exact: true })
    await expect(stack).toBeVisible()
    const edgeNames = ['Ravenshadow', 'Silverthorn']
    for (const name of edgeNames) {
      await expect(map.getByText(name, { exact: true })).toBeVisible()
      await expect(map.getByRole('button', { name: 'Select ' + name, exact: true })).toBeVisible()
    }
    // One step puts the outside dots within 27 px of opposite edges of the map.
    await map.press('=')
    for (const name of edgeNames) {
      await expect(map.getByText(name, { exact: true })).toBeInViewport({ ratio: 1 })
    }
    for (let i = 0; i < 5; i++) await map.press('=')
    await expect(map.locator('.atlas-player-stack')).toHaveCount(0)
    for (const name of ['Mirae', 'Wylin']) {
      await expect(map.getByText(name, { exact: true })).toBeVisible()
      await map.getByRole('button', { name: 'Select ' + name, exact: true }).click()
      const detail = gameEditor(page).getByRole('region', { name, exact: true })
      await detail.getByRole('button', { name: 'Close player' }).click()
    }
    await map.press('Home')
    await expect(stack).toBeVisible()
  })

  test('zone map pulses only visible markers and respects reduced motion and keyboard focus', async ({ page }) => {
    const map = await openPlayerMap(page, [
      [7, 0, 200, 200, 3, 64, 'Alder', 0, 0, 1, 0, 0, 6, 3, 25, 101, 119],
      [8, 0, 200, 200, 7, 64, 'Wylin', 0, 0, 1, 0, 0, 6, 3, 36, 102, 119],
      [9, 0, -500, -500, 3, 64, 'Mirae', 0, 0, 1, 0, 0, 6, 3, 47, 103, 119],
    ])
    const stack = map.getByRole('button', { name: 'Choose from 2 players', exact: true })
    await expect(stack).toBeVisible()
    const pulses = () => map.locator('.atlas-player').evaluateAll(pins =>
      pins.map(pin => getComputedStyle(pin, '::before').animationName))
    await expect.poll(pulses).toEqual(['none', 'none'])
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect.poll(pulses).toEqual([expect.stringMatching(/atlas-pulse/), expect.stringMatching(/atlas-pulse/)])
    await stack.press('Enter')
    const list = gameEditor(page).getByRole('region', { name: 'Players here' })
    await expect(list.getByRole('button', { name: 'Select Alder' })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(list.getByRole('button', { name: 'Select Wylin' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(stack).toBeFocused()
    await expect(list).toHaveCount(0)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect.poll(pulses).toEqual(['none', 'none'])
    await map.getByText('Mirae', { exact: true }).click()
    await expect(gameEditor(page).getByRole('region', { name: 'Mirae' })).toBeVisible()
  })

  test('zone map keeps a selected stack open when its neighbour also touches another player', async ({ page }) => {
    const map = await openPlayerMap(page, [
      [1, 0, 220, 0, 0, 64, 'Alder', 0, 0, 1, 0, 0, 6, 3, 22, 71],
      [2, 0, 100, 0, 0, 64, 'Bryn', 0, 0, 1, 0, 0, 6, 3, 24, 72],
      [3, 0, 0, 0, 0, 64, 'Cora', 0, 0, 1, 0, 0, 6, 3, 26, 73],
    ])
    await map.getByRole('button', { name: 'Select Cora' }).click()
    await expect(gameEditor(page).getByRole('region', { name: 'Cora' })).toBeVisible()
    await map.getByRole('button', { name: 'Choose from 2 players' }).click()
    const list = gameEditor(page).getByRole('region', { name: 'Players here' })
    await expect(list.getByRole('button', { name: 'Select Cora' })).toBeVisible()
    await list.getByRole('button', { name: 'Select Bryn' }).click()
    await expect(gameEditor(page).getByRole('region', { name: 'Bryn' })).toBeVisible()
  })

  test('zone map keeps focus when an anchor leaves and resets it on a deliberate switch', async ({ page }) => {
    const map = await openPlayerMap(page, [
      [1, 0, -1400, 100, 4, 64, 'Alder', 0, 0, 1, 0, 0, 6, 3, 20, 71],
      [2, 0, -1400, 100, 3, 64, 'Bryn', 0, 0, 1, 0, 0, 6, 3, 21, 72],
      [3, 0, -1400, 100, 0, 64, 'Cora', 0, 0, 1, 0, 0, 6, 3, 22, 73],
      [4, 0, 1400, 100, 4, 64, 'Dawn', 0, 0, 1, 0, 0, 6, 3, 23, 74],
      [5, 0, 1400, 100, 8, 64, 'Elowen', 0, 0, 1, 0, 0, 6, 3, 24, 75],
    ])
    const list = gameEditor(page).getByRole('region', { name: 'Players here' })
    const option = (name: string) => list.getByRole('button', { name: 'Select ' + name })
    await map.getByRole('button', { name: 'Choose from 3 players' }).press('Enter')
    await page.keyboard.press('ArrowDown')
    await expect(option('Bryn')).toBeFocused()
    await page.evaluate(() => (window as any).liveFrame({ changes: [], removed: [1] }))
    await expect(option('Alder')).toHaveCount(0)
    await expect(option('Bryn')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(option('Cora')).toBeFocused()
    const other = map.locator('.atlas-player-stack').filter({ hasText: 'Dawn' })
    await other.click()
    await expect(option('Dawn')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(option('Elowen')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(other).toBeFocused()
  })

  test('zone map restores focus after a departure and keeps edge labels selectable without repainting', async ({ page }) => {
    const map = await openPlayerMap(page, [
      [1, 0, 100, 100, 4, 64, 'Alder', 0, 0, 1, 0, 0, 6, 3, 20, 71],
      [2, 0, 100, 100, 3, 64, 'Bryn', 0, 0, 1, 0, 0, 6, 3, 21, 72],
      [3, 0, 100, 100, 0, 64, 'Cora', 0, 0, 1, 0, 0, 6, 3, 22, 73],
      [4, 0, 3531, 100, 4, 64, 'Edge', 0, 0, 1, 0, 0, 6, 3, 23, 74],
      [5, 0, 2956, 1860, 8, 64, 'Underbar', 0, 0, 1, 0, 0, 6, 3, 24, 75],
    ])
    const editor = gameEditor(page)
    await map.getByRole('button', { name: 'Choose from 3 players' }).press('Enter')
    const list = editor.getByRole('region', { name: 'Players here' })
    await list.getByRole('button', { name: 'Select Bryn' }).focus()
    await page.evaluate(() => (window as any).liveFrame({ changes: [], removed: [2] }))
    await expect(list.getByRole('button', { name: 'Select Cora' })).toBeFocused()
    await page.keyboard.press('Escape')
    await map.getByText('Underbar', { exact: true }).click()
    await editor.getByRole('region', { name: 'Underbar' }).getByRole('button', { name: 'Close player' }).click()
    await map.getByText('Edge', { exact: true }).click()
    const detail = editor.getByRole('region', { name: 'Edge' })
    await expect(detail).toContainText('100.0, 3531.0')
    await page.evaluate(() => {
      const ctx = document.querySelector<HTMLCanvasElement>('.atlas-plan')!.getContext('2d')!
      const clear = ctx.clearRect.bind(ctx)
      const w = window as any
      w.terrainClears = 0
      ctx.clearRect = (...args) => { w.terrainClears++; clear(...args) }
      w.liveFrame({ changes: [[4, 3525, 104, 4, 64]], removed: [] })
    })
    await expect(detail).toContainText('104.0, 3525.0')
    expect(await page.evaluate(() => (window as any).terrainClears)).toBe(0)
  })

  test('zone map stacked players are individually selectable through movement and ID reuse', async ({ page }) => {
    const map = await openPlayerMap(page, [
      [7, 0, -70.5, 105.5, 20, 64, 'Mirae', 0, 0, 1, 0, 0, 6, 3, 25, 101, 119],
      [8, 0, -70.5, 105.5, 20, 64, 'Alder', 0, 0, 1, 0, 0, 6, 3, 36, 102, 119],
      [9, 0, -70.5, 105.5, 41.5, 64, 'Wylin', 0, 0, 1, 0, 0, 6, 3, 47, 103, 119],
    ])
    const editor = gameEditor(page)
    const stack = map.getByRole('button', { name: 'Choose from 3 players', exact: true })
    await expect(map.locator('.atlas-player-stack')).toHaveCount(1)
    await expect(map.getByRole('button', { name: /^Select / })).toHaveCount(0)
    await expect(map.getByText(/Alder|Mirae|Wylin/)).toBeVisible()
    await expect(map.getByText(/\+2/)).toBeVisible()
    await stack.press('Enter')
    const choices = editor.getByRole('region', { name: 'Players here', exact: true })
    const option = (name: string) => choices.getByRole('button', { name: 'Select ' + name, exact: true })
    await expect(choices.getByRole('button', { name: /^Select / })).toHaveCount(3)
    for (const [name, level] of Object.entries({ Mirae: 25, Alder: 36, Wylin: 47 })) {
      await expect(option(name)).toBeVisible()
      await expect(option(name)).toContainText(String(level))
    }
    await option('Mirae').press('Enter')
    const mirae = editor.getByRole('region', { name: 'Mirae', exact: true })
    await mirae.getByRole('button', { name: 'Close player' }).click()
    await stack.click()
    await option('Wylin').click()
    await expect(choices).toHaveCount(0)
    const player = editor.getByRole('region', { name: 'Wylin', exact: true })
    await expect(player).toContainText('105.5, -70.5, 41.5')
    await expect(player.getByRole('button', { name: 'View in 3D', exact: true })).toBeVisible()

    await page.evaluate(() => (window as any).liveFrame({ changes: [[9, 1400, -750, 12.5, 64]], removed: [] }))
    await expect(player).toContainText('-750.0, 1400.0, 12.5')
    await expect(map.getByText('Wylin', { exact: true })).toBeVisible()
    const pair = map.getByRole('button', { name: 'Choose from 2 players', exact: true })
    await expect(pair).toBeVisible()
    await page.evaluate(() => (window as any).liveFrame({
      changes: [[9, 0, 1400, -750, 12.5, 64, 'Cora', 0, 0, 1, 0, 0, 6, 3, 28, 104, 119]], removed: [],
    }))
    await expect(map.getByRole('button', { name: 'Select Cora', exact: true })).toBeVisible()
    await expect(map.getByRole('button', { name: 'Select Wylin', exact: true })).toHaveCount(0)
    await expect(player).toHaveCount(0)
    await expect(editor.getByRole('region', { name: 'Cora', exact: true })).toHaveCount(0)
    await pair.click()
    await expect(choices.getByRole('button', { name: /^Select / })).toHaveCount(2)
    await expect(option('Wylin')).toHaveCount(0)
    await option('Alder').press('Enter')
    await expect(editor.getByRole('region', { name: 'Alder', exact: true })).toContainText('105.5, -70.5, 20.0')
    await expect(page.locator('#renderCanvas')).toHaveCount(0)
  })

  async function openBefallenMap(page: Page, actors: (number | string)[][]) {
    test.setTimeout(150000)
    test.skip(!fs.existsSync(path.join(clientFixture, 'eqsage', 'zones', 'befallen.glb')),
      'requires the local Befallen zone')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await mockLiveFeed(page, actors)
    await page.goto(previewBaseUrl + '/game-editor?sageEqDir=' + encodeURIComponent(clientFixture))
    await zoneSearch(page).fill('befallen')
    await page.getByRole('option', { name: 'Befallen - befallen', exact: true }).press('Enter')
    return gameEditor(page)
  }

  test('zone map opens the selected floor of a stack and returns to the same players', async ({ page }) => {
    // Two walkable floors share this column. Play reports feet and Edit reports eyes.
    const editor = await openBefallenMap(page, [
      [7, 0, -161, -522, -39, 64, 'Linnet', 0, 0, 1, 0, 0, 6, 3, 22, 101, 119],
      [8, 0, -161, -522, -67, 64, 'Orion', 0, 0, 1, 0, 0, 6, 3, 26, 102, 119],
    ])
    const stack = editor.getByRole('button', { name: 'Choose from 2 players' })
    for (const [name, feet, eye] of [['Linnet', '-42.0', -37.2], ['Orion', '-70.0', -65.2]] as const) {
      await stack.click()
      const picker = editor.getByRole('region', { name: 'Players here' })
      await picker.getByRole('button', { name: 'Select ' + name }).click()
      await editor.getByRole('button', { name: 'View in 3D' }).click()
      await waitForRealZoneReadiness(page)
      const mini = page.getByRole('complementary', { name: 'Zone minimap' })
      const exit = page.getByRole('button', { name: 'Exit Play' })
      await expect(exit).toBeVisible()
      await expect(page.getByRole('button', { name: 'Players 2', exact: true })).toBeVisible()
      await expect(mini.locator('output')).toContainText(`-522.0, -161.0, ${feet}`)
      if (name === 'Linnet') {
        await expect.poll(() => playBodyVisible(page), { timeout: 30000 }).toBe(false)
        await page.getByRole('button', { name: 'Exit Live' }).click()
        await expect.poll(() => playBodyVisible(page)).toBe(true)
        await page.getByRole('button', { name: 'Switch camera' }).click()
        await expect(page.getByRole('button', { name: 'Live', exact: true })).toBeVisible()
        await expect(exit).toBeVisible()
        expect(await page.evaluate(() => (window as any).connections)).toEqual(['start-0', 'stop-0', 'start-0', 'stop-0'])
        await exit.click()
        await expect(mini.locator('output')).toContainText(`-522.0, -161.0, ${eye}`)
        await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
      }
      await page.getByRole('button', { name: 'Back to map' }).press('Enter')
      await expect(editor.locator('.atlas-last')).toBeVisible()
      await expect(stack).toBeVisible()
    }
  })

  async function selectBefallenNpc(page: Page) {
    const editor = await openBefallenMap(page, [
      [8, 1, -161, -522, -67, 64, 'Guard', 101, 0, 1, 0, 0, 6, 3, 15, 101, 119],
    ])
    await expect.poll(() => page.evaluate(() => (window as any).connections)).toEqual(['start-0'])
    await editor.getByLabel('Zone instance').selectOption('31')
    await editor.getByRole('button', { name: 'Show NPCs' }).click()
    await editor.getByRole('button', { name: 'Select NPC Guard' }).press('Enter')
    return editor.getByRole('button', { name: 'View in 3D' })
  }

  async function holdSceneLiveCheck(page: Page) {
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    await page.route('**/eqemuserver/live-positions?*', async route => {
      if (new URL(route.request().url()).searchParams.get('action') === 'check') await hold
      return route.fallback()
    })
    return release
  }

  const editSpawnsVisible = (page: Page) => page.evaluate(() =>
    (window as any).gameController.SpawnController.zoneSpawnsNode?.isEnabled())

  const playBodyVisible = (page: Page) => page.evaluate(() => {
    const avatar = (window as any).gameController.CameraController.play?.avatar
    return avatar?.ready ? avatar.root.getChildren()[0].isEnabled(false) : null
  })

  test('zone map opens a selected NPC in Play with Live on its exact instance', async ({ page }) => {
    const view = await selectBefallenNpc(page)
    const release = await holdSceneLiveCheck(page)
    await view.click()
    await waitForRealZoneReadiness(page)
    await expect(page.getByRole('button', { name: 'Exit Play' })).toBeVisible()
    await expect.poll(() => editSpawnsVisible(page)).toBe(false)
    await expect(page.getByText('Checking Live', { exact: true })).toBeVisible()
    expect(await page.evaluate(() => (window as any).connections)).toEqual(['start-0', 'stop-0', 'start-31', 'stop-31'])
    release()
    await expect(page.getByRole('button', { name: 'Exit Live' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'NPCs 1', exact: true })).toBeVisible()
    await expect(page.getByLabel('Zone instance')).toHaveValue('31')
    await expect(page.locator('.atlas-mini output')).toContainText('-522.0, -161.0, -70.0')
    expect(await page.evaluate(() => (window as any).connections))
      .toEqual(['start-0', 'stop-0', 'start-31', 'stop-31', 'start-31'])
    expect(await editSpawnsVisible(page)).toBe(false)
    await expect(page.getByRole('combobox', { name: 'Follow entity' })).toHaveValue('0')
    await expect(page.getByRole('complementary', { name: 'Live target' })).toHaveCount(0)
    // The two bodies occupy the same point. Keep the operator's feet in
    // place and bring their avatar back as soon as the live actor moves.
    await expect.poll(() => playBodyVisible(page), { timeout: 30000 }).toBe(false)
    const hide = (hidden: boolean) => page.evaluate(value => {
      Object.defineProperty(document, 'hidden', { configurable: true, value })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
    await hide(true)
    await expect.poll(() => playBodyVisible(page)).toBe(true)
    await hide(false)
    await expect.poll(() => playBodyVisible(page)).toBe(false)
    expect(await page.evaluate(() => (window as any).connections.slice(-2))).toEqual(['stop-31', 'start-31'])
    await page.evaluate(() => (window as any).liveFrame({ changes: [[8, -155, -522, -67, 64]], removed: [] }))
    await expect.poll(() => playBodyVisible(page)).toBe(true)
    await expect(page.locator('.atlas-mini output')).toContainText('-522.0, -161.0, -70.0')
    await page.evaluate(() => (window as any).liveFrame({ status: 'expired' }))
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    await expect(page.getByText('Session expired', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Exit Play' })).toBeVisible()
  })

  test('zone map hides possible spawns while starting Play and restores them on cancellation', async ({ page }) => {
    const view = await selectBefallenNpc(page)
    await page.evaluate(() => {
      // The map loads the 3D controller lazily. Hold the first region read
      // before the automatic Play request can run, even on a warm cache.
      const holdRegions = ({ ZoneController: zone }: any) => {
        const ensure = zone.ensureRegions.bind(zone)
        const blocked = new Promise<void>(resolve => { zone.release = resolve })
        zone.ensureRegions = () => Promise.all([ensure(), blocked])
      }
      if ((window as any).gameController) return holdRegions((window as any).gameController)
      Object.defineProperty(window, 'gameController', {
        configurable: true,
        set(controller) {
          Object.defineProperty(window, 'gameController', { configurable: true, writable: true, value: controller })
          holdRegions(controller)
        },
      })
    })
    await view.click()
    const starting = page.getByRole('dialog', { name: 'Starting Play' })
    await expect(starting).toBeVisible({ timeout: 30000 })
    await expect.poll(() => editSpawnsVisible(page)).toBe(false)
    await starting.getByRole('button', { name: 'Cancel' }).click()
    await page.evaluate(() => (window as any).gameController.ZoneController.release())
    await expect.poll(() => editSpawnsVisible(page)).toBe(true)
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Live', exact: true })).toBeVisible()
    expect(await page.evaluate(() => (window as any).connections)).toEqual(['start-0', 'stop-0', 'start-31', 'stop-31'])
  })

  test('zone map cannot replace an open Play settings dialog with a late Live response', async ({ page }) => {
    const view = await selectBefallenNpc(page)
    const release = await holdSceneLiveCheck(page)
    await view.click()
    await waitForRealZoneReadiness(page)
    await expect(page.getByRole('button', { name: 'Exit Play' })).toBeVisible()
    await chooseGameEditorMenuItem(page, 'Settings')
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await expect(settings).toBeVisible()
    const checked = page.waitForResponse(response => new URL(response.url()).searchParams.get('action') === 'check')
    release()
    await checked
    await settings.getByRole('button', { name: 'Done' }).click({ timeout: 5000 })
    await expect(page.getByRole('button', { name: 'Live', exact: true })).toBeVisible()
    await expect.poll(() => editSpawnsVisible(page)).toBe(true)
    expect(await page.evaluate(() => (window as any).connections)).toEqual(['start-0', 'stop-0', 'start-31', 'stop-31'])
  })

  test('zone map forgets a pending Live entry when the operator exits Play', async ({ page }) => {
    const view = await selectBefallenNpc(page)
    const release = await holdSceneLiveCheck(page)
    await view.click()
    await waitForRealZoneReadiness(page)
    await page.getByRole('button', { name: 'Exit Play' }).click()
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
    await expect.poll(() => editSpawnsVisible(page)).toBe(true)
    release()
    await expect(page.getByRole('button', { name: 'Live', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Exit Play' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Live', exact: true })).toBeVisible()
    expect(await page.evaluate(() => (window as any).connections)).toEqual(['start-0', 'stop-0', 'start-31', 'stop-31'])
  })

  test('zone map keeps Play local when Live is disabled during the handoff', async ({ page }) => {
    const view = await selectBefallenNpc(page)
    const actions: string[] = []
    await page.route('**/eqemuserver/live-positions?*', route => {
      actions.push(new URL(route.request().url()).searchParams.get('action') ?? '')
      return route.fulfill({ json: { status: 'disabled' } })
    })
    await view.click()
    await waitForRealZoneReadiness(page)
    await expect(page.getByRole('button', { name: 'Exit Play' })).toBeVisible()
    await expect(page.getByText('Live is unavailable. Showing the zone in Play.', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Live', exact: true })).toHaveCount(0)
    await expect.poll(() => editSpawnsVisible(page)).toBe(true)
    expect(actions).toEqual(['check'])
    expect(await page.evaluate(() => (window as any).connections)).toEqual(['start-0', 'stop-0', 'start-31', 'stop-31'])
  })

  test('zone map avoids the base stream in 3D when the selected NPC instance disappears', async ({ page }) => {
    const view = await selectBefallenNpc(page)
    await page.route('**/eqemuserver/live-positions?*', route => {
      if (new URL(route.request().url()).searchParams.get('action') !== 'instances') return route.fallback()
      return route.fulfill({ json: { status: 'ok', instances: [0], actions: true, can_control: true } })
    })
    await view.click()
    await waitForRealZoneReadiness(page)
    await expect(page.getByRole('button', { name: 'Exit Play' })).toBeVisible()
    await expect(page.locator('.atlas-mini output')).toContainText('-522.0, -161.0, -70.0')
    await expect(page.getByText('The selected zone instance is no longer running.', { exact: true })).toBeVisible()
    // These controls appear only after 3D has processed the new instance list.
    await expect(page.getByRole('button', { name: /^(Refresh zone|Zone controls)$/ })).toBeVisible()
    expect(await page.evaluate(() => (window as any).connections)).toEqual(['start-0', 'stop-0', 'start-31', 'stop-31'])
  })

  async function centerOnBefallenEntry(page: Page) {
    const editor = await openBefallenMap(page, [[7, 0, 35, -82, 3, 64, 'Mirae', 0, 0, 1, 0, 0, 6, 3, 25, 101, 119]])
    await editor.getByRole('button', { name: 'Players online · 1' }).press('Enter')
    await editor.getByRole('button', { name: /^Mirae/ }).press('Enter')
  }

  test('the Unrest map safe point lands on textured terrain in a numbered WLD slot', async ({ page }) => {
    test.setTimeout(150000)
    await withArchiveFixture(page, ['unrest.s3d'], async root => {
      await page.goto(previewBaseUrl + '/game-editor?sageEqDir=' + encodeURIComponent(root))
      await zoneSearch(page).fill('unrest')
      await page.getByRole('option', { name: / - unrest$/ }).press('Enter')
      await gameEditor(page).getByRole('button', { name: 'Open 3D at safe point' }).press('Enter')
      await waitForRealZoneReadiness(page)
      const mini = page.getByRole('complementary', { name: 'Zone minimap' })
      await expect(mini.locator('output')).toContainText('-38.0, 52.0, 4.8')
      await expect(page.getByText(/No clear floor at that point/)).toHaveCount(0)
    })
  })

  test('Erudin water without a pass-through flag stays visible but cannot catch map landings', async ({ page }) => {
    test.setTimeout(150000)
    await withArchiveFixture(page, ['erudnext.s3d'], async root => {
      await page.goto(previewBaseUrl + '/game-editor?sageEqDir=' + encodeURIComponent(root))
      await zoneSearch(page).fill('erudnext')
      await page.getByRole('option', { name: / - erudnext$/ }).press('Enter')
      await open3DButton(page).press('Enter')
      await waitForRealZoneReadiness(page)
      const layers = await page.evaluate(() => {
        const zone = (window as any).gameController.ZoneController
        const water = Array.from<any>(zone.waterMeshes).filter(m => /^w1$/i.test(m.material?.name))
        const ground = zone.getSurfaceMeshes()
        return {
          visible: water.some(m => m.isEnabled() && m.isVisible && m.visibility > 0 && zone.effectMeshes.has(m)),
          pickable: water.some(m => m.isPickable || ground.includes(m)),
          merged: Array.from<any>(zone.terrainMeshes).some(m =>
            (m.material?.subMaterials ?? [m.material]).some((mat: any) => /^w1$/i.test(mat?.name))),
        }
      })
      expect(layers).toEqual({ visible: true, pickable: false, merged: false })
    })
  })

  test('a dragged mannequin starts Play once, then Open 3D still opens Edit', async ({ page }) => {
    await centerOnBefallenEntry(page)
    const editor = gameEditor(page)
    const plane = editor.getByRole('region', { name: 'Befallen map' })
    const rect = (await plane.boundingBox())!
    await editor.getByRole('button', { name: 'Drop into 3D' }).hover()
    await page.mouse.down()
    try {
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2, { steps: 6 })
      await expect(page.locator('.atlas-ghost')).toBeAttached()
    } finally {
      await page.mouse.up()
    }
    await waitForRealZoneReadiness(page)
    await expect(page.getByRole('button', { name: 'Exit Play' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Live', exact: true })).toBeVisible()
    await expect(page.locator('.atlas-mini output')).toContainText('-82.0, 35.0,')
    await page.getByRole('button', { name: 'Back to map' }).click()
    await expect(plane).toBeVisible()
    await open3DButton(page).click()
    await waitForRealZoneReadiness(page)
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Live', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Exit Play' })).toHaveCount(0)
  })

  test('the keyboard mannequin, minimap and return marker share the same EQ position', async ({ page }) => {
    await centerOnBefallenEntry(page)
    await gameEditor(page).getByRole('button', { name: 'Drop into 3D' }).press('Space')
    await page.keyboard.press('Enter')
    await waitForRealZoneReadiness(page)
    const mini = page.getByRole('complementary', { name: 'Zone minimap' })
    await expect(page.getByRole('button', { name: 'Exit Play' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Live', exact: true })).toBeVisible()
    await expect(mini.locator('output')).toContainText('-82.0, 35.0,')
    const feet = () => page.evaluate(() => (window as any).gameController.CameraController.play.player.feet.asArray())
    await page.locator('#renderCanvas').focus()
    const start = await feet()
    await page.keyboard.down('w')
    try {
      await expect.poll(feet).not.toEqual(start)
    } finally {
      await page.keyboard.up('w')
    }
    const [y, z, x] = await feet()
    await expect(mini.locator('output')).toContainText([y, x, z].map(n => n.toFixed(1)).join(', '))
    await page.getByRole('button', { name: 'Back to map' }).press('Enter')
    await expect(gameEditor(page).getByRole('region', { name: 'Befallen map' })).toBeVisible()
    await expect(page.locator('#renderCanvas')).toHaveCount(0)
    await expect.poll(() => page.locator('.atlas-last').evaluate(el => {
      const r = el.getBoundingClientRect()
      return Math.hypot(r.left + r.width / 2 - innerWidth / 2, r.top + r.height / 2 - innerHeight / 2)
    })).toBeLessThan(1)
  })

  test('Live model loading counts distinct appearances and stays clear of controls until exit', async ({ page }) => {
    await mockLiveFeed(page, [
      [7, 0, 0, -81, 3.75, 256, 'Mirae', 0, 0, 1, 1, 0, 6, 3.75, 26, 102, 119],
      [8, 0, -50, -55, 3.75, 0, 'Wylin', 0, 0, 6, 0, 0, 6, 3.75, 25, 103, 119],
      [9, 0, -45, -55, 3.75, 0, 'Alder', 0, 0, 6, 0, 0, 6, 3.75, 25, 104, 119],
    ], true)
    const errors = await openBefallen(page)
    const release = await page.evaluateHandle(() => {
      const spawns = (window as any).gameController.SpawnController
      const original = spawns.resolveAvailableSpawnModel
      let resume!: () => void
      const held = new Promise<void>(resolve => { resume = resolve })
      spawns.resolveAvailableSpawnModel = async function (...args: any[]) {
        if (args[0].race === 6) await held
        return original.apply(this, args)
      }
      return () => {
        spawns.resolveAvailableSpawnModel = original
        resume()
      }
    })
    const bar = page.getByRole('progressbar', { name: 'Loading models' })
    try {
      await page.getByRole('button', {name: 'Live', exact: true}).click()
      await expect(bar).toHaveAttribute('aria-valuenow', '1', {timeout: 20000})
      await expect(bar).toHaveAttribute('aria-valuemax', '2')
      await page.getByRole('button', {name: 'Go to Mirae'}).click()
      await expect(page.locator('.sage-live-target')).toBeVisible()
      for (const [width, height] of [[1440, 900], [1280, 800], [800, 520], [320, 568]]) {
        await page.setViewportSize({width, height})
        await expect.poll(() => page.locator('.sage-live-progress').evaluate(el => {
          const meter = el.getBoundingClientRect()
          return getComputedStyle(el).pointerEvents === 'none' && el.scrollWidth <= el.clientWidth &&
            meter.bottom <= el.closest('header')!.getBoundingClientRect().bottom &&
            ['.sage-live-clients', '.sage-live-target'].every(selector =>
              meter.bottom <= document.querySelector(selector)!.getBoundingClientRect().top)
        })).toBe(true)
      }
      await page.getByRole('button', {name: 'Exit Live'}).click()
      await expect(bar).toHaveCount(0)
    } finally {
      await release.evaluate(resume => resume())
      await release.dispose()
    }
    expect(errors).toEqual([])
  })

  test('Zone controls keep destructive actions away from permanent, occupied and non-base zones', async ({page}) => {
    await mockLiveFeed(page, [], true)
    const calls: string[] = []
    let occupied = true, permanent = true
    const token = 'f18c0c2e-8849-4be6-85b1-fc9f592b39fd'
    await page.route('**/eqemuserver/live-positions?*', route => {
      if (new URL(route.request().url()).searchParams.get('action') !== 'instances') return route.fallback()
      return route.fulfill({json: {status: 'ok', actions: true, can_control: true, instances: [0, 32]}})
    })
    await page.route('**/eqemuserver/live-zone-control*', route => {
      const request = route.request()
      expect(request.method()).toBe('POST')
      expect(new URL(request.url()).search).toBe('')
      expect(request.postDataJSON()).toEqual({op: 'status', zone: 36, instance: 0, version: 0})
      calls.push('status')
      return route.fulfill({json: {status: 'ok', token, occupied, static: permanent, active: false}})
    })
    const errors = await openBefallen(page)
    const b = (name: string) => page.getByRole('button', {name, exact: true})
    const dialog = page.getByRole('dialog')
    await b('Zone controls').click()
    await expect(dialog).toContainText('Permanent zone')
    await expect(b('Restart')).toHaveCount(0)
    await expect(b('Stop')).toHaveCount(0)
    await expect(b('Keep active')).toHaveCount(0)
    await b('Refresh zone').click()
    permanent = false
    await b('Play').click()
    await b('Exit Play').waitFor()
    await b('Zone controls').click()
    await expect(dialog).toContainText('Players present')
    await expect(b('Restart')).toHaveCount(0)
    await expect(b('Stop')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(b('Exit Play')).toBeVisible()
    expect(await page.evaluate(() => (window as any).connections)).toEqual([])
    occupied = false
    await b('Live').click()
    await b('Zone controls').click()
    await b('Stop').click()
    await expect(dialog).toContainText('Stop Befallen')
    await page.keyboard.press('Escape')
    await expect(b('Exit Live')).toBeVisible()
    await page.getByLabel('Zone instance').selectOption('32')
    await expect(b('Zone controls')).toHaveCount(0)
    await expect(b('Refresh zone')).toBeVisible()
    await b('Refresh zone').click()
    await expect(page.getByLabel('Zone instance')).toHaveValue('32')
    await b('Exit Live').click()
    await expect(b('Exit Play')).toBeVisible()
    await expect(b('Refresh zone')).toBeVisible()
    await expect(b('Zone controls')).toHaveCount(0)
    await b('Exit Play').click()
    await expect(b('Refresh zone')).toBeVisible()
    await expect(b('Zone controls')).toHaveCount(0)
    await b('Back to map').click()
    await expect(page.getByLabel('Zone instance')).toHaveValue('32')
    // Changing tabs drops the feed, but must never drop the selected instance
    // from the controls while discovery is pending.
    let resume!: () => void
    const delayed = new Promise<void>(resolve => { resume = resolve })
    let checking = false
    await page.route('**/eqemuserver/live-positions?*', async route => {
      if (new URL(route.request().url()).searchParams.get('action') === 'instances') {
        checking = true
        await delayed
      }
      return route.fallback()
    })
    try {
      await page.evaluate(() => {
        for (const hidden of [true, false]) {
          Object.defineProperty(document, 'hidden', {configurable: true, value: hidden})
          document.dispatchEvent(new Event('visibilitychange'))
        }
      })
      await expect.poll(() => checking).toBe(true)
      await expect(page.getByLabel('Zone instance')).toHaveCount(0)
      await expect(b('Zone controls')).toHaveCount(0)
      await expect(b('Refresh zone')).toBeVisible()
    } finally {
      resume()
    }
    await expect(page.getByLabel('Zone instance')).toHaveValue('32')
    await b('Open 3D editor').click()
    await expect(b('Play')).toBeVisible({timeout: 30000})
    await expect(b('Refresh zone')).toBeVisible()
    await expect(b('Zone controls')).toHaveCount(0)
    expect(calls).toEqual(['status', 'status', 'status'])
    expect(errors).toEqual([])
  })

  test('Zone controls ignore a delayed Keep active reply after the base vanishes', async ({page}) => {
    await mockLiveFeed(page, [], true)
    const token = '86da8aa9-b194-4270-912a-5501a38a572f'
    let finish!: () => void
    const gate = new Promise<void>(resolve => { finish = resolve })
    const calls: string[] = []
    let instances = [0, 31]
    await page.route('**/eqemuserver/live-positions?*', route => {
      if (new URL(route.request().url()).searchParams.get('action') !== 'instances') return route.fallback()
      return route.fulfill({json: {status: 'ok', actions: true, can_control: true, instances}})
    })
    await page.route('**/eqemuserver/live-zone-control*', async route => {
      const {op} = route.request().postDataJSON()
      calls.push(op)
      if (op === 'hold') await gate
      return route.fulfill({json: {status: 'ok', token, occupied: false, static: false, active: op === 'hold'}})
    })
    const b = (name: string) => page.getByRole('button', {name, exact: true})
    await page.goto(previewBaseUrl + '/game-editor')
    await zoneSearch(page).fill('befallen')
    await page.getByRole('option', { name: 'Befallen - befallen', exact: true }).press('Enter')
    const choice = page.getByLabel('Zone instance')
    await expect(choice).toHaveValue('0')
    await b('Zone controls').click()
    await b('Keep active').click()
    await b('Keep active').click()
    try {
      await expect.poll(() => calls).toEqual(['status', 'hold'])
      await expect(choice).toBeDisabled()
      instances = [31]
      await page.evaluate(() => (window as any).liveFrame({status: 'offline'}))
      await expect(choice).toHaveValue('31')
    } finally {
      finish()
    }
    await expect(choice).toBeEnabled()
    instances = [0, 31]
    await page.evaluate(() => (window as any).liveFrame({status: 'offline'}))
    await choice.selectOption('0')
    await expect(b('Zone controls')).toHaveText('Online')
    expect(await page.evaluate(() => (window as any).liveBoots)).not.toContain(token)
    expect(calls).toEqual(['status', 'hold'])
  })

  test('zone map rechecks a stale initial stream once and exposes Start without booting a worker', async ({page}) => {
    await mockLiveFeed(page, [], true)
    let reads = 0, commands = 0
    await page.route('**/eqemuserver/live-positions?*', route => {
      if (new URL(route.request().url()).searchParams.get('action') !== 'instances') return route.fallback()
      const active = ++reads === 1
      return route.fulfill({json: {status: 'ok', actions: true, can_control: active,
        can_start: !active, instances: active ? [0] : []}})
    })
    await page.route('**/eqemuserver/live-zone-*', route => {
      commands++
      return route.abort()
    })
    await page.goto(previewBaseUrl + '/game-editor')
    await zoneSearch(page).fill('befallen')
    await page.evaluate(() => {
      const original = window.fetch
      window.fetch = async (url, init) => String(url).includes('action=stream') ?
        new Response(null, {status: 409}) : original(url, init)
    })
    await page.getByRole('option', {name: 'Befallen - befallen', exact: true}).press('Enter')
    await expect(page.getByRole('button', {name: 'Start zone'})).toBeVisible()
    expect(reads).toBe(2)
    expect(commands).toBe(0)
  })

  test('Live rediscovers an idle zone unloaded between Edit and the first stream request', async ({ page }) => {
    await mockLiveFeed(page, [], true)
    let discoveries = 0, starts = 0
    await page.route('**/eqemuserver/live-positions?*', route => {
      if (new URL(route.request().url()).searchParams.get('action') !== 'instances') return route.fallback()
      const active = ++discoveries === 1
      return route.fulfill({json: {status: 'ok', actions: true, can_control: active,
        can_start: !active, instances: active ? [0] : []}})
    })
    await page.route('**/eqemuserver/live-zone-start*', route => {
      starts++
      return route.abort()
    })
    const errors = await openBefallen(page)
    const b = (name: string) => page.getByRole('button', {name, exact: true})
    await expect(b('Zone controls')).toBeVisible()
    await page.evaluate(() => {
      const original = window.fetch
      window.fetch = async (url, init) => String(url).includes('action=stream') ?
        new Response(null, {status: 409}) : original(url, init)
    })
    await b('Live').click()
    await expect(b('Start zone')).toBeVisible()
    await expect(page.getByText('Zone offline', {exact: true})).toBeVisible()
    expect(discoveries).toBe(2)
    expect(starts).toBe(0)
    expect(errors).toEqual([])
  })

  test('Zone controls wait for a slow Restart before reconnecting and confirm Stop exactly once', async ({page}) => {
    const guard = [8, 1, 780, 460, 6, 64, 'Guard', 101, 0, 1, 0, 0, 6, 3, 15, 101, 119]
    await mockLiveFeed(page, [guard], true)
    const before = 'bb54a66d-36f2-4509-9058-d304ffc32b0a'
    const after = '2f6c9190-7c8d-43b1-8749-30212fc86269'
    let token = before, running = true, reads = 0
    const calls: string[] = []
    let finish!: () => void
    const delayed = new Promise<void>(resolve => { finish = resolve })
    await page.route('**/eqemuserver/live-positions?*', route => {
      if (new URL(route.request().url()).searchParams.get('action') !== 'instances') return route.fallback()
      reads++
      return route.fulfill({json: {status: 'ok', actions: true, can_control: running,
        can_start: !running, instances: running ? [0] : []}})
    })
    await page.route('**/eqemuserver/live-zone-control*', async route => {
      const body = route.request().postDataJSON()
      const {op} = body
      calls.push(op)
      if (op === 'status' || op === 'keep') return route.fulfill({json: {
        status: 'ok', token, occupied: false, static: false, active: token === after,
      }})
      expect(body).toEqual({op, zone: 36, instance: 0, version: 0, confirm: true, token})
      running = false
      await page.evaluate(() => (window as any).liveFrame({status: 'offline'}))
      if (op === 'stop') return route.fulfill({json: {status: 'stopped'}})
      expect(op).toBe('restart')
      await delayed
      running = true
      token = after
      return route.fulfill({json: {status: 'starting', token}})
    })
    const errors = await openBefallen(page)
    const b = (name: string) => page.getByRole('button', {name, exact: true})
    const dialog = page.getByRole('dialog')
    await b('Live').click()
    await expect(page.getByLabel('Follow entity')).toBeVisible()
    await b('Zone controls').click()
    await b('Restart').click()
    await expect(dialog).toContainText('Restart Befallen')
    expect(calls).toEqual(['status'])
    await b('Restart zone').click()
    await expect.poll(() => calls).toContain('restart')
    try {
      await expect(page.getByLabel('Follow entity')).toHaveCount(0)
      // A normal disconnect would have scheduled a discovery after 800 ms.
      await page.waitForTimeout(1200)
      expect(reads).toBe(1)
    } finally {
      finish()
    }
    await expect(page.getByLabel('Follow entity')).toBeVisible()
    await expect.poll(() => page.evaluate(() => (window as any).liveBoots)).toEqual([null, after])
    await expect(b('Zone controls')).toContainText('Active')
    await b('Zone controls').click()
    await b('Stop').click()
    await expect(b('Stop zone')).toBeVisible()
    expect(calls.filter(op => op === 'stop')).toHaveLength(0)
    await b('Stop zone').click()
    await expect(b('Start zone')).toBeVisible()
    await expect(page.getByLabel('Follow entity')).toHaveCount(0)
    expect(calls.filter(op => ['restart', 'stop'].includes(op))).toEqual(['restart', 'stop'])
    expect(errors).toEqual([])
  })

  test('Zone controls preserve NPC visibility across map recovery and report a partial Restart', async ({ page }) => {
    const token = '2f6c9190-7c8d-43b1-8749-30212fc86269'
    const guard = [8, 1, 780, 460, 6, 64, 'Guard', 101, 0, 1, 0, 0, 6, 3, 15, 101, 119]
    await mockLiveFeed(page, [guard], true)
    const ops: string[] = []
    let running = true, held = false
    await page.route('**/eqemuserver/live-positions?*', route => {
      if (new URL(route.request().url()).searchParams.get('action') !== 'instances') return route.fallback()
      return route.fulfill({json: {status: 'ok', actions: true, can_control: running,
        can_start: !running, instances: running ? [0] : []}})
    })
    await page.route('**/eqemuserver/live-zone-control*', async route => {
      const body = route.request().postDataJSON()
      ops.push(body.op)
      if (body.op === 'status') return route.fulfill({json: {
        status: 'ok', token, active: held, occupied: false, static: false,
      }})
      expect(body).toEqual({op: body.op, zone: 36, version: 0, instance: 0, token, confirm: true})
      if (body.op === 'hold') {
        held = true
        return route.fulfill({json: {status: 'ok', token, active: true, occupied: false, static: false}})
      }
      expect(body.op).toBe('restart')
      running = false
      await page.evaluate(() => (window as any).liveFrame({status: 'offline'}))
      return route.fulfill({json: {status: 'no_capacity', previous_stopped: true}})
    })
    await page.route('**/assets/eq-maps/*.txt', route => route.fulfill({
      contentType: 'text/plain', body: route.request().url().endsWith('/befallen.txt') ?
        'L -3000, -1500, 0, 3000, 1500, 0, 0, 0, 0' : '',
    }))
    await page.goto(previewBaseUrl + '/game-editor')
    await zoneSearch(page).fill('befallen')
    await page.getByRole('option', { name: 'Befallen - befallen', exact: true }).press('Enter')
    const b = (name: string) => page.getByRole('button', {name, exact: true})
    const npc = page.locator('.atlas-npc-key')
    const boots = () => page.evaluate(() => (window as any).liveBoots)
    await b('Show NPCs').click()
    await expect(npc).toBeAttached()
    await b('Zone controls').click()
    await b('Keep active').click()
    expect(ops).toEqual(['status'])
    await b('Keep active').click()
    await expect.poll(boots).toEqual([null, token])
    await expect(npc).toBeAttached()
    await npc.press('Enter')
    await expect(page.locator('.atlas-npc-info')).toBeVisible()
    await page.evaluate(() => (window as any).liveFrame({status: 'offline'}))
    await expect(page.locator('.atlas-npc-info')).toHaveCount(0)
    await expect.poll(boots).toEqual([null, token, token])
    await expect(b('Show NPCs')).toHaveAttribute('aria-pressed', 'true')
    await expect(npc).toBeAttached()
    await b('Zone controls').click()
    await b('Release hold').click()
    await expect.poll(boots).toEqual([null, token, token, null])
    await b('Zone controls').click()
    await b('Restart').click()
    await b('Restart zone').click()
    await expect(page.getByRole('alert')).toContainText('Befallen stopped. No idle zone server is available.')
    await expect(b('Start zone')).toBeVisible()
    await expect(npc).toHaveCount(0)
    await expect(b('Reconnect Live')).toHaveCount(0)
    await page.setViewportSize({width: 320, height: 568})
    // Another operator started the base. Refresh without starting it again or claiming their hold.
    running = true
    await page.locator('.atlas-location').getByRole('button', {name: 'Refresh zone'}).click()
    await expect(b('Zone controls')).toContainText('Online')
    await expect(b('Show NPCs')).toHaveAttribute('aria-pressed', 'true')
    await expect(npc).toBeAttached()
    await expect.poll(boots).toEqual([null, token, token, null, null])
    expect(ops).toEqual(['status', 'hold', 'status', 'status', 'restart'])
  })

  test('Zone controls wait through brief World and worker failures without replay or losing the tracked hold', async ({ page }) => {
    const token = '41f179a6-b778-4a67-b03a-c60bee195ba5'
    await mockLiveFeed(page, [], true)
    let posts = 0, checks = 0, reads = 0, probes = 0
    await page.route('**/eqemuserver/live-positions?*', route => {
      const action = new URL(route.request().url()).searchParams.get('action')
      if (action === 'check') checks++
      if (action !== 'instances') return route.fallback()
      if (++reads === 1) return route.fulfill({json: {status: 'ok', actions: true, can_start: true, instances: []}})
      if (reads === 2) return route.fulfill({status: 503, json: {status: 'offline'}})
      // The first World reply races cache invalidation and lacks capabilities.
      return route.fulfill({json: {status: 'ok', actions: true, can_control: reads > 3, instances: [0]}})
    })
    await page.route('**/eqemuserver/live-zone-start*', route => {
      posts++
      return route.fulfill({json: {status: 'starting', token}})
    })
    await page.route('**/eqemuserver/live-zone-control*', route => {
      expect(route.request().postDataJSON().op).toBe('status')
      if (++probes === 1) return route.fulfill({status: 503, json: {status: 'unavailable'}})
      return route.fulfill({json: {status: 'ok', token, occupied: false, static: false, active: true}})
    })
    await page.route('**/assets/eq-maps/*.txt', route => route.fulfill({
      contentType: 'text/plain', body: route.request().url().endsWith('/befallen.txt') ?
        'L -3000, -1500, 0, 3000, 1500, 0, 0, 0, 0' : '',
    }))
    await page.goto(previewBaseUrl + '/game-editor')
    await zoneSearch(page).fill('befallen')
    await page.getByRole('option', { name: 'Befallen - befallen', exact: true }).press('Enter')
    const b = (name: string) => page.getByRole('button', {name, exact: true})
    await b('Start zone').click()
    await page.getByRole('dialog').getByRole('button', {name: 'Start zone'}).click()
    await expect(b('Open 3D editor')).toBeDisabled()
    await expect(b('Drop into 3D')).toBeDisabled()
    await expect(zoneSearch(page)).toBeDisabled()
    await expect(b('Zone controls')).toContainText('Active', {timeout: 16000})
    await expect(b('Open 3D editor')).toBeEnabled()
    await expect.poll(() => page.evaluate(() => (window as any).liveBoots)).toEqual([token])
    expect({posts, checks, reads, probes}).toEqual({posts: 1, checks: 1, reads: 5, probes: 2})
  })

  test('Zone controls do not claim a racing reservation when switching from Edit to Live', async ({ page }) => {
    await mockLiveFeed(page, [], true)
    const token = 'd1506654-c51d-498e-934b-61d63e4a1843'
    let attempts = 0, statuses = 0, running = false
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    await page.route('**/eqemuserver/live-positions?*', route => {
      if (new URL(route.request().url()).searchParams.get('action') !== 'instances') return route.fallback()
      return route.fulfill({json: {status: 'ok', actions: true, can_control: running,
        can_start: !running, instances: running ? [0] : []}})
    })
    await page.route('**/eqemuserver/live-zone-start*', async route => {
      if (++attempts === 1) return route.fulfill({status: 429, json: {status: 'unavailable'}})
      await pending
      running = true
      return route.fulfill({json: {status: 'starting'}})
    })
    await page.route('**/eqemuserver/live-zone-control*', route => {
      expect(route.request().postDataJSON().op).toBe('status')
      statuses++
      return route.fulfill({json: {status: 'ok', token, occupied: false, static: false, active: true}})
    })
    const errors = await openBefallen(page)
    const b = (name: string) => page.getByRole('button', {name, exact: true})
    const start = async () => {
      await b('Start zone').click()
      await page.getByRole('dialog').getByRole('button', {name: 'Start zone'}).click()
    }
    await start()
    await expect(page.getByRole('alert')).toContainText('Wait five seconds')
    await start()
    try {
      await expect.poll(() => attempts).toBe(2)
      await b('Live').click()
      await expect(b('Exit Live')).toBeVisible()
    } finally {
      finish()
    }
    await expect(b('Zone controls')).toContainText('Online')
    await expect.poll(() => page.evaluate(() => (window as any).playStreams)).toEqual([null])
    expect(statuses).toBe(1)
    expect(attempts).toBe(2)
    expect(errors).toEqual([])
  })

  test('Play starts an offline zone only after confirmation and joins its base without replay', async ({ page }) => {
    await mockLiveFeed(page, [[8, 1, 0, -81, 3.75, 0, 'Guard', 101, 0, 1, 0, 0, 6, 3, 15, 101, 119]], true)
    const posts: unknown[] = []
    let discoveries = 0
    let accepted = false
    await page.route('**/eqemuserver/live-positions?*', route => {
      const query = new URL(route.request().url()).searchParams
      if (query.get('action') !== 'instances') return route.fallback()
      discoveries++
      return route.fulfill({ json: {status: 'ok', actions: true, can_start: !accepted,
        instances: !accepted ? [] : discoveries < 3 ? [31] : [0, 31]} })
    })
    await page.route('**/eqemuserver/live-zone-start*', route => {
      posts.push([route.request().method(), new URL(route.request().url()).search, route.request().postDataJSON()])
      accepted = true
      return route.fulfill({json: {status: 'starting'}})
    })
    const errors = await openBefallen(page)
    const button = (name: string) => page.getByRole('button', {name, exact: true})
    await expect(button('Start zone')).toBeVisible()
    await button('Live').click()
    await expect(page.getByText('Zone offline', {exact: true})).toBeVisible()
    await expect(button('Start zone')).toBeVisible()
    await button('Play').click()
    await expect(button('Exit Play')).toBeVisible()
    const session = await page.evaluateHandle(() => (window as any).gameController.CameraController.play)
    const dialog = page.getByRole('dialog', {name: /Start .*Befallen.* on the game server/i})
    await button('Start zone').click()
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', {name: 'Cancel'}).click()
    await expect(dialog).toHaveCount(0)
    await button('Start zone').click()
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(button('Exit Play')).toBeVisible()
    expect(posts).toEqual([])
    expect(discoveries).toBe(1)
    await button('Start zone').click()
    await dialog.getByRole('button', { name: 'Start zone' }).click()
    await expect(page.getByRole('status').filter({hasText: /Starting .*Befallen/})).toBeVisible()
    await expect(page.getByRole('combobox', {name: 'Zone instance'})).toHaveValue('0')
    await expect(button('Start zone')).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => (window as any).playStreams)).toEqual(['1'])
    const list = page.getByRole('combobox', {name: 'Follow entity'})
    await expect(list.getByRole('option', {name: /Guard/})).toHaveCount(1)
    expect(await page.evaluate(play => (window as any).gameController.CameraController.play === play, session)).toBe(true)
    await button('Exit Play').click()
    // The same zone is still being viewed. Keep the current feed and hold.
    await expect(button('Play')).toBeVisible()
    expect(await page.evaluate(() => (window as any).playStreams)).toEqual(['1'])
    await expect(list.getByRole('option', {name: /Guard/})).toHaveCount(1)
    expect(posts).toEqual([['POST', '', {zone: 36, version: 0, instance: 0, confirm: true}]])
    expect(discoveries).toBe(3)
    expect(errors).toEqual([])
  })

  for (const lost of ['zone activity', 'GM permission']) {
    test('Play stops keeping a zone active after losing ' + lost, async ({ page }) => {
      await mockLiveFeed(page, [[7, 0, 0, -81, 3.75, 256, 'Mirae', 0, 0, 1, 1, 0, 6, 3.75, 25, 102, 119]], true)
      let starts = 0
      await page.route('**/eqemuserver/live-positions?*', route => {
        if (new URL(route.request().url()).searchParams.get('action') !== 'instances') return route.fallback()
        return route.fulfill({json: {status: 'ok', instances: starts ? [0] : [], actions: true, can_start: !starts}})
      })
      await page.route('**/eqemuserver/live-zone-start*', route => {
        starts++
        return route.fulfill({json: {status: 'starting'}})
      })
      await page.route('**/eqemuserver/live-action?*', route => route.fulfill({status: 403, json: {error: 'Permission denied'}}))
      await page.setViewportSize({width: 1440, height: 840})
      const errors = await openBefallen(page)
      const button = (name: string) => page.getByRole('button', {name, exact: true})
      await button('Play').click()
      await button('Live').click()
      await button('Start zone').click()
      await page.getByRole('dialog').getByRole('button', {name: 'Start zone'}).click()
      await choosePlayPlayer(page, 'Mirae')
      await expect(button('Summon')).toBeVisible()
      if (lost === 'zone activity') {
        await page.evaluate(() => (window as any).liveFrame({changes: [], removed: [], play_active: false}))
        await expect(page.getByRole('alert')).toContainText('could not stay active')
      } else {
        await page.evaluate(() => { (window as any).liveActions = false })
        await button('Heal').click()
        await expect(page.getByRole('alert')).toContainText('permission')
        await expect(button('Summon')).toHaveCount(0)
      }
      await expect.poll(() => page.evaluate(() => (window as any).playStreams)).toEqual(['1', null])
      await expect(button('Go To')).toBeVisible()
      await expect(button('Exit Play')).toBeVisible()
      expect(starts).toBe(1)
      expect(errors).toEqual([])
    })
  }

  test('A delayed GM denial from a closed Live view cannot release the new session’s hold', async ({page}) => {
    await mockLiveFeed(page, [[7, 0, 0, -81, 3.75, 256, 'Mirae', 0, 0, 1, 1, 0, 6, 3.75, 25, 102, 119]], true)
    let started = false, sent = false, finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    await page.route('**/eqemuserver/live-positions?*', route => {
      if (new URL(route.request().url()).searchParams.get('action') !== 'instances') return route.fallback()
      return route.fulfill({json: {status: 'ok', instances: started ? [0] : [], actions: true, can_start: !started}})
    })
    await page.route('**/eqemuserver/live-zone-start*', route => {
      started = true
      return route.fulfill({json: {status: 'starting'}})
    })
    await page.route('**/eqemuserver/live-action?*', async route => {
      sent = true
      await pending
      return route.fulfill({status: 403, json: {error: 'Permission denied'}})
    })
    const errors = await openBefallen(page)
    const button = (name: string) => page.getByRole('button', {name, exact: true})
    await button('Live').click()
    await button('Start zone').click()
    await page.getByRole('dialog').getByRole('button', {name: 'Start zone'}).click()
    const follow = page.getByLabel('Follow entity')
    await follow.selectOption('7')
    await button('Heal').click()
    try {
      await expect.poll(() => sent).toBe(true)
      await button('Exit Live').click()
      await button('Live').click()
      await follow.selectOption('7')
      await expect(button('Heal')).toBeDisabled()
    } finally {
      finish()
    }
    await expect(page.getByRole('alert')).toContainText('permission')
    await expect(button('Heal')).toBeEnabled()
    expect(await page.evaluate(() => (window as any).playStreams)).toEqual(['1', '1'])
    expect(errors).toEqual([])
  })

  test('Play can recheck an uncertain base start from another instance and drops a denied grant', async ({ page }) => {
    await mockLiveFeed(page, [[7, 0, 0, -81, 3.75, 256, 'Mirae', 0, 0, 1, 1, 0, 6, 3.75, 25, 102, 119]], true)
    let reply!: () => void
    const pending = new Promise<void>(resolve => { reply = resolve })
    let starts = 0, discoveries = 0
    await page.route('**/eqemuserver/live-positions?*', route => {
      if (new URL(route.request().url()).searchParams.get('action') !== 'instances') return route.fallback()
      discoveries++
      return route.fulfill({json: {status: 'ok', instances: [31], actions: true, can_start: true}})
    })
    await page.route('**/eqemuserver/live-zone-start*', async route => {
      if (++starts === 1) await pending
      return starts === 1 ? route.fulfill({json: {status: 'unknown'}}) :
        route.fulfill({status: 403, json: {status: 'disabled'}})
    })
    await page.setViewportSize({width: 1440, height: 840})
    const errors = await openBefallen(page)
    const button = (name: string) => page.getByRole('button', {name, exact: true})
    const attempt = async () => {
      await button('Start base zone').click()
      await page.getByRole('dialog').getByRole('button', {name: 'Start zone'}).click()
    }
    await button('Play').click()
    await button('Live').click()
    await choosePlayPlayer(page, 'Mirae')
    await expect(button('Summon')).toBeVisible()
    await attempt()
    const instance = page.getByRole('combobox', {name: 'Zone instance'})
    try {
      await expect(instance).toBeDisabled()
    } finally {
      reply()
    }
    await expect(page.getByRole('alert')).toContainText('Start unconfirmed')
    await expect(instance).toBeEnabled()
    await expect(button('Start base zone')).toHaveCount(0)
    await expect(button('Summon')).toBeVisible()
    await button('Reconnect').click()
    await expect(page.getByRole('combobox', {name: 'Zone instance'})).toHaveValue('31')
    await expect(button('Start base zone')).toBeVisible()
    expect(discoveries).toBe(2)
    expect(starts).toBe(1)
    await attempt()
    await expect(page.getByRole('alert')).toContainText('no longer available')
    await choosePlayPlayer(page, 'Mirae')
    await expect(button('Summon')).toHaveCount(0)
    await expect(button('Start base zone')).toHaveCount(0)
    await expect(button('Go To')).toBeVisible()
    await expect(button('Reconnect')).toBeVisible()
    expect(starts).toBe(2)
    expect(await page.evaluate(() => (window as any).playStreams)).toEqual([null, null])
    expect(errors).toEqual([])
  })

  test('Zone controls explain no capacity on the map and wait for a manual start when a worker frees up', async ({ page }) => {
    await mockLiveFeed(page, [], true)
    const calls: string[] = []
    let available = false, running = false
    await page.route('**/eqemuserver/live-positions?*', route => {
      if (new URL(route.request().url()).searchParams.get('action') !== 'instances') return route.fallback()
      calls.push('instances')
      return route.fulfill({json: {status: 'ok', actions: true, can_start: !running, instances: running ? [0] : []}})
    })
    await page.route('**/eqemuserver/live-zone-*', route => {
      const request = route.request()
      expect(request.url()).toMatch(/\/eqemuserver\/live-zone-start$/)
      expect(request.method()).toBe('POST')
      expect(request.postDataJSON()).toEqual({zone: 36, instance: 0, version: 0, confirm: true})
      calls.push('start')
      running = available
      return route.fulfill({json: {status: running ? 'starting' : 'no_capacity'}})
    })
    await page.route('**/assets/eq-maps/*.txt', route => route.fulfill({
      contentType: 'text/plain', body: route.request().url().endsWith('/befallen.txt') ?
        'L -3000, -1500, 0, 3000, 1500, 0, 0, 0, 0' : '',
    }))
    await page.goto(previewBaseUrl + '/game-editor')
    await zoneSearch(page).fill('befallen')
    await page.getByRole('option', { name: 'Befallen - befallen', exact: true }).press('Enter')
    const start = page.locator('.atlas-location').getByRole('button', {name: 'Start zone'})
    const confirm = page.getByRole('dialog').getByRole('button', {name: 'Start zone'})
    await start.click()
    await confirm.click()
    await expect(page.getByRole('alert')).toHaveText(
      'No idle zone server is available. Stop an empty dynamic zone or ask an admin to add capacity.')
    await expect(start).toBeEnabled()
    expect(calls).toEqual(['instances', 'start'])
    available = true
    await start.click()
    await expect(confirm).toBeVisible()
    expect(calls).toEqual(['instances', 'start'])
    await confirm.click()
    await expect(page.getByRole('status').filter({hasText: 'Befallen is online.'})).toBeVisible()
    await expect.poll(() => page.evaluate(() => (window as any).playStreams)).toEqual(['1'])
    expect(calls).toEqual(['instances', 'start', 'start', 'instances'])
  })

  test('Play respects offline capabilities and never retries an uncertain zone start', async ({ page }) => {
    await mockLiveFeed(page, [], true)
    let starts = 0, discoveries = 0
    await page.route('**/eqemuserver/live-positions?*', route => {
      if (new URL(route.request().url()).searchParams.get('action') !== 'instances') return route.fallback()
      discoveries++
      return route.fulfill({json: {status: 'ok', instances: [], actions: discoveries !== 2, can_start: discoveries > 1}})
    })
    await page.route('**/eqemuserver/live-zone-start*', route => {
      starts++
      return route.fulfill({json: {status: starts === 1 ? 'no_capacity' : 'unknown'}})
    })
    const errors = await openBefallen(page)
    const button = (name: string) => page.getByRole('button', {name, exact: true})
    await button('Play').click()
    await expect(button('Exit Play')).toBeVisible()
    // Edit and Play share discovery with Live, without starting a stream.
    await expect.poll(() => discoveries).toBe(1)
    expect(await page.evaluate(() => (window as any).playStreams)).toEqual([])
    await button('Live').click()
    for (let i = 1; i <= 2; i++) {
      await expect.poll(() => discoveries).toBe(i)
      await expect(page.getByText('Zone offline', {exact: true})).toBeVisible()
      await expect(button('Start zone')).toHaveCount(0)
      await button('Reconnect').click()
    }
    for (const message of ['No idle zone server', 'Start unconfirmed']) {
      await button('Start zone').click()
      await page.getByRole('dialog').getByRole('button', {name: 'Start zone'}).click()
      await expect(page.getByRole('alert')).toContainText(message)
    }
    await button('Reconnect').click()
    await expect.poll(() => discoveries).toBe(4)
    await button('Exit Live').click()
    await expect(button('Exit Play')).toBeVisible()
    await page.setViewportSize({width: 320, height: 568})
    await expect(button('Start zone')).toBeVisible()
    await expect(button('Refresh zone')).toBeVisible()
    const header = page.locator('header.sage-ribbon')
    expect(await header.evaluate(el => [...el.querySelectorAll('a,button')].every(node => {
      const r = node.getBoundingClientRect()
      return !r.width || (r.width >= 24 && r.height >= 24 && r.right <= innerWidth && r.bottom <= el.getBoundingClientRect().bottom)
    }))).toBe(true)
    expect(starts).toBe(2)
    expect(errors).toEqual([])
  })

  test('Live finds its zone again by itself after World restarts', async ({ page }) => {
    await mockLiveFeed(page, [[8, 1, 0, -81, 3.75, 0, 'Guard', 101, 0, 1, 0, 0, 6, 3, 15, 101, 119]], true)
    let reads = 0
    await page.route('**/eqemuserver/live-positions?*', route => {
      const query = new URL(route.request().url()).searchParams
      if (query.get('action') !== 'instances') return route.fallback()
      // World is down, then answers before its zones have registered.
      if (++reads === 1) return route.fulfill({ status: 502, json: {} })
      return route.fulfill({ json: { status: 'ok', actions: true, instances: reads < 4 ? [] : [0] } })
    })
    const errors = await openBefallen(page)
    await page.getByRole('button', { name: 'Live', exact: true }).click()
    await expect(page.getByText('World unavailable', { exact: true })).toBeVisible()
    await expect(page.getByText('Zone offline', { exact: true })).toBeVisible({ timeout: 10000 })
    await expect(page.getByLabel('Follow entity')).toBeVisible({ timeout: 20000 })
    expect(errors).toEqual([])
  })

  test('Live hides Edit spawns during discovery, failure and an offline reconnect', async ({ page }) => {
    await mockLiveFeed(page, [[7, 0, 0, -81, 3.75, 256, 'Mirae', 0, 0, 1, 1, 0, 6, 3.75]])
    let fail!: () => void
    const discovery = new Promise<void>(resolve => { fail = resolve })
    let first = true
    await page.route('**/eqemuserver/live-positions?*', async route => {
      if (!first || new URL(route.request().url()).searchParams.get('action') !== 'instances') return route.fallback()
      first = false
      await discovery
      await route.fulfill({status: 503, json: {status: 'offline'}})
    })
    const errors = await openBefallen(page)
    const button = (name: string) => page.getByRole('button', {name, exact: true})
    const spawns = () => page.evaluate(() => {
      const { SpawnController: actors, settings } = (window as any).gameController
      const root = actors.zoneSpawnsNode
      return { enabled: root.isEnabled(), children: root.getChildren().length, show: settings.showSpawns }
    })
    const edit = await spawns()
    expect(edit.children).toBeGreaterThan(0)
    expect(edit).toMatchObject({enabled: true, show: true})
    const hidden = { ...edit, enabled: false }
    await expect(button('Live')).toBeVisible()
    try {
      await button('Live').click()
      await expect(page.getByText('Connecting…', {exact: true})).toBeVisible()
      await expect(page.locator('.sage-live [role="status"] .sage-wait')).toBeVisible()
      expect(await spawns()).toEqual(hidden)
    } finally {
      fail()
    }
    await expect(page.getByText('World unavailable', {exact: true})).toBeVisible()
    await expect(page.locator('.sage-live .sage-wait')).toHaveCount(0)
    expect(await spawns()).toEqual(hidden)
    await button('Play').click()
    await expect(button('Exit Play')).toBeVisible()
    expect(await spawns()).toEqual(hidden)
    await button('Reconnect').click()
    await button('Zone players').click()
    await expect(page.getByRole('region', { name: 'Zone players' }).getByRole('button', { name: 'Mirae' })).toBeVisible()
    expect(await spawns()).toEqual(hidden)
    await page.evaluate(() => (window as any).liveFrame({status: 'offline'}))
    await page.route('**/eqemuserver/live-positions?*', route =>
      route.fulfill({json: {status: 'ok', instances: [], actions: false}}))
    await button('Reconnect').click()
    await expect(page.getByText('Zone offline', {exact: true})).toBeVisible()
    expect(await spawns()).toEqual(hidden)
    await button('Exit Live').click()
    await expect(button('Exit Play')).toBeVisible()
    await expect.poll(spawns).toEqual(edit)
    await button('Exit Play').click()

    // A second Live session must preserve an operator's hidden Edit layer.
    await button('Game Editor menu').click()
    await button('Settings').click()
    const settings = page.getByRole('dialog', {name: 'Settings'})
    await settings.getByRole('checkbox', {name: 'Show Spawns'}).click()
    await settings.getByRole('button', {name: 'Done'}).click()
    const disabled = { ...hidden, show: false }
    await expect.poll(spawns).toEqual(disabled)
    await button('Live').click()
    await expect(page.getByText('Zone offline', {exact: true})).toBeVisible()
    await button('Edit').click()
    await expect(button('Live')).toBeVisible()
    expect(await spawns()).toEqual(disabled)
    expect(errors).toEqual([])
  })

  test('Live clears the client list, target and scene when a renewed stream stalls', async ({ page }) => {
    const player = [7, 0, 0, -81, 3.75, 256, 'Mirae', 0, 0, 1, 1, 0, 6, 3.75, 25, 102, 55]
    await mockLiveFeed(page, [player], true, {heartbeats: false})
    let actions = 0
    await page.route('**/eqemuserver/live-action?*', route => {
      actions++
      return route.fulfill({json: {status: 'ok'}})
    })
    await page.setViewportSize({width: 1440, height: 840})
    const errors = await openBefallen(page)
    await page.getByRole('button', {name: 'Live', exact: true}).click()
    const clients = page.getByRole('region', {name: 'Client list'})
    const panel = page.getByRole('complementary', {name: 'Live target'})
    await clients.getByRole('button', {name: 'Go to Mirae'}).click()
    await panel.getByRole('button', {name: 'Kick', exact: true}).click()
    await expect(panel.getByRole('button', {name: 'Cancel'})).toBeVisible()
    await page.evaluate(() => {
      const w = window as any
      w.liveActions = false
      w.liveFrame({status: 'renew'})
    })
    const connections = () => page.evaluate(() => (window as any).connections)
    await expect.poll(connections).toEqual(['start-0', 'stop-0', 'start-0'])
    await expect(panel).toContainText('Mirae')
    await expect(panel.getByRole('button', {name: 'Cancel'})).toHaveCount(0)
    await expect(panel.getByRole('button', {name: 'Heal'})).toHaveCount(0)
    let instances = [31, 42]
    let resume!: () => void
    let reads = 0
    const gate = new Promise<void>(resolve => { resume = resolve })
    await page.route('**/eqemuserver/live-positions?*', async route => {
      expect(new URL(route.request().url()).searchParams.get('action')).toBe('instances')
      reads++
      await gate
      return route.fulfill({json: {status: 'ok', instances, actions: false}})
    })
    await expect.poll(() => reads, {timeout: 20000}).toBe(1)
    await expect(page.getByText('Connecting…', {exact: true})).toBeVisible()
    await expect(clients).toHaveCount(0)
    await expect(panel).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => (window as any).gameController.ZoneController.scene.meshes
      .some((m: any) => m.name.startsWith('live-') && m.isEnabled()))).toBe(false)
    expect(await connections()).toEqual(['start-0', 'stop-0', 'start-0', 'stop-0'])
    resume()
    await expect(page.getByRole('button', {name: 'Go to Mirae'})).toBeVisible()
    const selector = page.getByLabel('Zone instance')
    await expect(selector).toHaveValue('31')
    expect((await connections()).at(-1)).toBe('start-31')
    await selector.selectOption('42')
    await expect.poll(async () => (await connections()).at(-1)).toBe('start-42')
    const end = () => page.evaluate(() => (window as any).liveFrame({status: 'offline'}))
    instances = [43, 42]
    await end()
    await expect.poll(() => reads).toBe(2)
    await expect(selector).toHaveValue('42')
    await expect(selector.locator('option').first()).toHaveText('Instance 43')
    await expect(clients).toBeVisible()
    instances = []
    await end()
    await expect.poll(() => reads, {timeout: 10000}).toBe(3)
    await expect(page.getByText('Zone offline', {exact: true})).toBeVisible()
    await expect(selector).toHaveCount(0)
    expect(await page.evaluate(() => (window as any).gameController.SpawnController.zoneSpawnsNode.isEnabled())).toBe(false)
    expect((await connections()).at(-1)).toBe('stop-42')
    await expect(panel).toHaveCount(0)
    expect(actions).toBe(0)
    expect(errors).toEqual([])
  })

  test('Live streams into the scene and leaves editable spawns alone', async ({ page }) => {
    await mockLiveFeed(page, [
      [7, 0, 10, 20, 30, 512, 'Scout', 0, 0, 1, 0, 0, 6, 3.75],
      [8, 1, 0, 1, 2, 0, '#a_rat001', 123, 4, 36, 2, 0, 3, 1, 5],
    ])
    const errors = await openBefallen(page)
    const state = () => page.evaluate(() => {
      const w = window as any
      const gc = w.gameController
      const scene = gc.ZoneController.scene
      const player = scene.getMeshByName('live-body-hum-0')
      const bodies = scene.meshes.filter((m: any) => m.isEnabled() && m.name.startsWith('live-body-'))
        .map((m: any) => m.name)
      return {
        spawns: gc.SpawnController.zoneSpawnsNode.isEnabled(),
        player: player?._thinInstanceDataStorage.matrixData && Array.from(player._thinInstanceDataStorage.matrixData.slice(12, 15)),
        bodies,
        labels: scene.meshes.filter((m: any) => m.metadata?.nameplate && m.parent?.name.startsWith('live-npc-'))
          .map((m: any) => [m.metadata.textLines[0], m.metadata.level, !!m.metadata.levelU, m.metadata.spawn]),
        npcs: scene.getMeshByName('live-ring-NPCs')?.isEnabled(),
        connections: w.connections,
      }
    })
    const live = page.getByRole('button', {name: 'Live', exact: true})
    await live.click()
    await expect.poll(state, {timeout: 15000}).toMatchObject({spawns: false, npcs: true, player: [20, 26.25, 10], connections: ['start-0']})
    await page.getByLabel('Follow entity').selectOption('8')
    await expect.poll(state).toMatchObject({labels: [['a rat', 5, true, null]]})
    await expect(page.getByRole('complementary', {name: 'Live target'}).getByRole('button')).toHaveCount(2)
    await page.evaluate(() => (window as any).liveFrame({changes: [
      [8, 1, 0, 1, 2, 0, '#a_rat001', 123, 4, 36, 2, 0, 3, 1, 7],
    ], removed: []}))
    await expect.poll(state).toMatchObject({labels: [['a rat', 7, true, null]]})
    await page.getByRole('button', {name: 'NPCs 1'}).click()
    await expect.poll(state).toMatchObject({npcs: false, labels: []})
    await page.getByLabel('Follow entity').selectOption('7')
    await page.evaluate(() => (window as any).liveFrame({changes: [[7, 12, 23, 32, 0]], removed: [8]}))
    await expect(page.getByRole('button', {name: 'NPCs 0'})).toBeVisible()
    await expect.poll(state).toMatchObject({player: [23, 28.25, 12]})
    // Same ID and coordinates. An illusion must retire the previous model.
    await page.evaluate(() => (window as any).liveFrame({changes: [
      [7, 0, 12, 23, 32, 0, 'Scout', 0, 0, 6, 0, 0, 6, 3.75],
    ], removed: []}))
    await expect.poll(async () => (await state()).bodies, {timeout: 15000}).toContain('live-body-dam-0')
    expect((await state()).bodies).not.toContain('live-body-hum-0')
    await expect(page.getByLabel('Follow entity')).toHaveValue('7')
    await page.getByLabel('Zone instance').selectOption('31')
    await expect.poll(state).toMatchObject({connections: ['start-0', 'stop-0', 'start-31']})
    await page.keyboard.press('Escape')
    await expect(live).toBeVisible()
    await expect.poll(state).toMatchObject({spawns: true, connections: ['start-0', 'stop-0', 'start-31', 'stop-31']})
    expect((await state()).player).toBeUndefined()
    expect((await state()).bodies).toEqual([])
    expect((await state()).labels).toEqual([])
    // The live human must not replace the full rig used by Edit and Play.
    const rigs = await page.evaluate(async () => {
      const spawns = (window as any).gameController.SpawnController
      const pose = await spawns.getAssetContainer('hum', false, {livePose: true})
      const full = await spawns.getAssetContainer('hum')
      const again = await spawns.getAssetContainer('hum', false, {livePose: true})
      const clips = (rig: any) => rig.animationGroups.map((g: any) => g.name.toLowerCase())
      return {pose: clips(pose), full: clips(full), reused: again === full}
    })
    expect(rigs.pose).toContain('o01')
    expect(rigs.pose).toContain('l01')
    expect(rigs.full.length).toBeGreaterThan(rigs.pose.length)
    expect(rigs.reused).toBe(true)
    const retained = await page.evaluate(async () => {
      const spawns = (window as any).gameController.SpawnController
      const cache = new spawns.constructor()
      cache.setGameController((window as any).gameController)
      cache.assetCacheScene()
      // Resolve a real alias so the request records the sources it used.
      cache.assetContainers['models/ala.glb'] = Promise.resolve(null)
      cache.assetContainers['models/hum.glb'] = spawns.getAssetContainer('hum')
      await cache.getAssetContainer('ala', false, { optional: true })
      const alias = cache.resolvedModelAssets.ala
      Object.assign(cache.assetContainers, Object.fromEntries([
        'models/hum.glb/live', 'models/hum.glb/skin/2/live',
        'model/hum/generated/live', 'model/hum/primary',
        'model/humhe01/secondary', 'model/dam/generated/live', 'objects/hum.glb',
      ].map(key => [key, Promise.resolve(null)])))
      cache.invalidateAssetFiles('models', ['hum.glb'])
      return { alias, keys: Object.keys(cache.assetContainers) }
    })
    expect(retained).toEqual({
      alias: 'hum',
      keys: ['models/ala.glb', 'model/humhe01/secondary', 'model/dam/generated/live', 'objects/hum.glb'],
    })
    await live.click()
    await expect(page.getByRole('button', {name: 'Players 1'})).toBeVisible()
    await page.evaluate(() => (window as any).liveFrame({status: 'disabled'}))
    await expect(page.getByRole('button', {name: 'Play', exact: true})).toBeVisible()
    await expect(live).toHaveCount(0)
    await expect.poll(state).toMatchObject({spawns: true})
    expect(errors).toEqual([])
  })

  test('Live combat switches rims on shared models without carrying them across an ID reuse', async ({ page }) => {
    const player = [7, 0, 0, -81, 3.75, 0, 'Mirae', 0, 0, 1, 1, 0, 6, 3.75, 25, 101, 119]
    const npc = [8, 1, 8, -81, 3.75, 0, 'Scout', 123, 4, 1, 1, 0, 6, 3.75, 15, 102, 15]
    await mockLiveFeed(page, [player, npc])
    const errors = await openBefallen(page)
    await page.getByRole('button', {name: 'Live', exact: true}).click()
    // The initial survey camera can be above the nameplate distance.
    await page.evaluate(() => (window as any).gameController.ZoneController.scene.activeCamera.position.set(-96, 6, 9))
    const state = () => page.evaluate(() => {
      const scene = (window as any).gameController.ZoneController.scene
      const body = scene.getMeshByName('live-body-huf-0')
      const rim = scene.getMeshByName('live-combat-rim-live-body-huf-0')
      const ring = scene.getMeshByName('live-combat-ring')
      return {
        actors: body?.thinInstanceCount || 0,
        rings: ring?.isEnabled() ? ring.thinInstanceCount : 0,
        rims: rim?.isEnabled() ? rim.forcedInstanceCount : 0,
        first: body?._thinInstanceDataStorage.matrixData?.[14],
        error: rim?.material.getEffect()?.getCompilationError() || '',
      }
    })
    const send = (...changes: (number | string)[][]) =>
      page.evaluate(changes => (window as any).liveFrame({changes, removed: []}), changes)
    await expect.poll(state).toMatchObject({actors: 2, rings: 0, rims: 0})
    await send([...npc, 1])
    await expect.poll(state).toMatchObject({actors: 2, rings: 1, rims: 1, first: 8, error: ''})
    await send([...player, 1], npc)
    await expect.poll(state).toMatchObject({actors: 2, rings: 1, rims: 1, first: 0})
    await send([7, 2, -81, 3.75, 0], [...npc, 1])
    await expect.poll(state).toMatchObject({actors: 2, rings: 2, rims: 2, first: 2})
    await page.getByRole('button', {name: 'Players 1'}).click()
    await expect.poll(state).toMatchObject({actors: 1, rings: 1, rims: 1, first: 8})
    await send([...npc.slice(0, 15), 245, 15], player)
    await page.getByRole('button', {name: 'Players 1'}).click()
    await expect.poll(state).toMatchObject({actors: 2, rings: 0, rims: 0, error: ''})
    await page.getByRole('button', {name: 'Exit Live'}).click()
    await expect.poll(() => page.evaluate(() => (window as any).gameController.ZoneController.scene.meshes
      .filter((m: any) => m.name.startsWith('live-combat-')).length)).toBe(0)
    expect(errors).toEqual([])
  })

  test('Live walks players and NPCs along their paths without animating stationary copies', async ({ page }) => {
    await mockLiveFeed(page, [
      [7, 0, 0, 0, 3.75, 0, 'Wylin', 0, 0, 1, 1, 0, 6, 3.75],
      [8, 0, 8, 10, 3.75, 0, 'Bryn', 0, 0, 1, 1, 0, 6, 3.75],
      [9, 1, 2, 0, 1, 0, 'a_rat001', 123, 4, 36, 2, 0, 6, 1],
    ])
    const errors = await openBefallen(page)
    await page.getByRole('button', {name: 'Live', exact: true}).click()
    await page.waitForFunction(() => {
      const scene = (window as any).gameController.ZoneController.scene
      return ['huf', 'rat'].every(model => scene.getMeshByName('live-body-' + model + '-0')?.isEnabled())
    })
    const result = await page.evaluate(async () => {
      const w = window as any, scene = w.gameController.ZoneController.scene
      const body = (name: string) => scene.getMeshByName('live-body-' + name + '-0')
      const matrix = (mesh: any) => mesh._thinInstanceDataStorage.matrixData
      const poses = [new Set<number>(), new Set<number>()]
      let step = 0
      // Leave the reported heading at zero despite the two different paths.
      const tick = () => {
        step++
        w.liveFrame({changes: [[7, step, 0, 3.75, 0], [9, 2, step, 1, 0]], removed: []})
      }
      tick()
      const timer = setInterval(tick, 180)
      try {
        const until = performance.now() + 12000
        while (performance.now() < until) {
          await new Promise(requestAnimationFrame)
          const parts = ['huf', 'rat'].map(body)
          if (!parts.every(m => m?.isEnabled() && m.bakedVertexAnimationManager &&
              m.subMeshes[0].effect?.defines?.includes('#define BAKED_VERTEX_ANIMATION_TEXTURE'))) continue
          // A body's forward axis is local -X. EQ X maps to scene Z.
          if (-matrix(parts[0])[2] < .99 || -matrix(parts[1])[0] < .99) continue
          parts.forEach((part, i) => {
            const settings = part.getVertexBuffer('bakedVertexAnimationSettingsInstanced').getData()
            if (settings[0] !== 1 || settings[1] < 4 || settings[3] !== 1) return
            if (i === 0 && (part.thinInstanceCount !== 2 || settings[4] !== 0 || settings[7] !== 0)) return
            poses[i].add(part.bakedVertexAnimationManager.time)
          })
          if (poses[0].size >= 4 && poses[1].size >= 4) break
        }
        return { poses: poses.map(p => p.size), idle: Array.from(matrix(body('huf')).slice(28, 31)) }
      } finally {
        clearInterval(timer)
      }
    })
    expect(result.poses[0]).toBeGreaterThanOrEqual(4)
    expect(result.poses[1]).toBeGreaterThanOrEqual(4)
    expect(result.idle).toEqual([10, 0, 8])
    // No stop notification. The last update must expire on its own.
    await page.waitForFunction(() => {
      const scene = (window as any).gameController.ZoneController.scene
      return ['huf', 'rat'].every(model => scene.getMeshByName('live-body-' + model + '-0')
        .getVertexBuffer('bakedVertexAnimationSettingsInstanced').getData().every((v: number) => v === 0))
    })
    await page.getByRole('button', {name: 'Edit', exact: true}).click()
    await page.waitForFunction(() => !(window as any).gameController.ZoneController.scene.meshes
      .some((mesh: any) => mesh.name.startsWith('live-body-')))
    expect(errors).toEqual([])
  })

  async function moveLivePlayerBehindCamera(page: Page, id: number) {
    await page.mouse.move(0, 0)
    await page.evaluate(id => {
      const w = window as any
      const camera = w.gameController.ZoneController.scene.activeCamera
      const view = camera.getViewMatrix().m
      const {x, y, z} = camera.position
      // Go behind the camera regardless of the wall-aware approach angle.
      w.liveFrame({changes: [[id, z - 150 * view[10], x - 150 * view[2], y - 150 * view[6], 0]], removed: []})
    }, id)
  }

  async function choosePlayPlayer(page: Page, name: string, action?: string) {
    const toggle = page.getByRole('button', { name: 'Zone players', exact: true })
    await toggle.click()
    const list = page.getByRole('region', { name: 'Zone players' })
    await list.getByRole('button', { name, exact: true }).click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    const target = page.getByRole('complementary', { name: 'Live target' })
    await expect(target).toContainText(name)
    if (action) await target.getByRole('button', { name: action, exact: true }).click()
    return target
  }

  test('Live zone players route Give Item through fresh empty slots and revalidate the target', async ({ page }) => {
    const player = [7, 0, 0, -81, 3.75, 256, 'Mirae', 0, 0, 1, 1, 0, 6, 3.75, 25, 102, 1143]
    const guard = [8, 1, 12, -81, 3.75, 256, 'Guard', 101, 0, 1, 0, 0, 6, 3, 25, 103, 15]
    await mockLiveFeed(page, [player, guard], true)
    const inspections: Record<string, string>[] = []
    const commands: unknown[] = []
    const identity = {id: 7, kind: 0, token: 102, name: 'Mirae'}
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    await page.route('**/eqemuserver/live-inspect?*', route => {
      inspections.push(Object.fromEntries(new URL(route.request().url()).searchParams))
      return route.fulfill({json: {
        ...identity, status: 'ok', editable: true,
        character: {general_slots: 10, possessions_mask: '17179869183'},
        slots: [{slot_id: 23, item_id: 100}, ...(inspections.length > 1 ? [{slot_id: 24, item_id: 12}] : [])],
      }})
    })
    await page.route('**/items?*', route => route.fulfill({json: [{id: 1005, name: 'Silver Dagger'}]}))
    await page.route('**/eqemuserver/live-inventory?*', async route => {
      commands.push(route.request().postDataJSON())
      if (commands.length === 1) await pending
      return route.fulfill({json: {status: commands.length === 1 ? 'stale' : 'ok'}})
    })
    const errors = await openBefallen(page)
    const button = (name: string) => page.getByRole('button', {name, exact: true})
    await button('Play').click()
    await expect(button('Exit Play')).toBeVisible()
    await expect(button('Zone players')).toHaveCount(0)
    await button('Live').click()
    const toggle = button('Zone players')
    await expect(toggle).toHaveText('1')
    // Live filters can force Follow entity onto a second row in Play.
    const mini = page.getByRole('complementary', {name: 'Zone minimap'})
    const initialSize = page.viewportSize()!
    for (const width of [1440, 980]) {
      await page.setViewportSize({width, height: 900})
      await expect.poll(() => mini.evaluate(node =>
        node.getBoundingClientRect().top - document.querySelector('.sage-live')!.getBoundingClientRect().bottom
      )).toBeGreaterThanOrEqual(8)
    }
    await page.setViewportSize(initialSize)
    await toggle.press('Enter')
    const roster = page.getByRole('region', {name: 'Zone players'})
    await expect(roster.getByRole('button')).toHaveCount(1)
    await toggle.press('ArrowDown')
    await expect(roster.getByRole('button', {name: 'Mirae'})).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(button('Go To')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(toggle).toBeFocused()
    await toggle.press('Enter')
    await page.keyboard.press('Escape')
    await expect(toggle).toBeFocused()
    await expect(button('Exit Play')).toBeVisible()
    const target = await choosePlayPlayer(page, 'Mirae')
    for (const name of ['Go To', 'Summon', 'Give Item', 'Kick', 'Ban account']) {
      await expect(target.getByRole('button', {name, exact: true})).toBeEnabled()
    }
    await button('Give Item').click()
    const form = target.getByRole('form', {name: 'Give Item'})
    const destination = form.getByLabel('Destination')
    const id = form.getByLabel('Item ID')
    await expect(destination).toHaveValue('24')
    await expect(destination.locator('option[value="23"]')).toHaveCount(0)
    expect(inspections).toEqual([{zone: '36', version: '0', instance: '0', id: '7', token: '102', kind: '0', name: 'Mirae'}])
    await expect(button('Give Item')).toBeDisabled()
    const search = form.getByRole('combobox', {name: 'Search items'})
    await search.fill('dagger')
    await expect(page.getByRole('option', {name: /Silver Dagger/})).toBeVisible()
    await search.press('ArrowDown')
    await search.press('Enter')
    await expect(id).toHaveValue('1005')
    await expect(form).toContainText('Give Silver Dagger (#1005) to Mirae in General 2?')
    await id.press('Enter')
    expect(commands).toEqual([])
    await button('Give Item').press('Enter')
    await expect(button('Sending…')).toBeDisabled()
    await form.evaluate(el => (el as HTMLFormElement).requestSubmit())
    await expect.poll(() => commands.length).toBe(1)
    release()
    await expect(page.getByText(/Player or slot changed/)).toBeVisible()
    const base = {...identity, op: 'set_item', expected_item_id: 0, item_id: 1005}
    expect(commands).toEqual([{...base, slot_id: 24}])
    await button('Give Item').click()
    await expect(destination).toHaveValue('25')
    await id.fill('1005')
    await button('Give Item').click()
    await expect(page.getByText(/Gave item #1005 to Mirae/)).toBeVisible()
    expect(commands).toEqual([{...base, slot_id: 24}, {...base, slot_id: 25}])

    // Mask changes and runtime ID reuse can occur with the panel already open.
    await button('Give Item').click()
    await id.fill('1006')
    const change = (row: (number | string)[]) =>
      page.evaluate(row => (window as any).liveFrame({changes: [row], removed: []}), row)
    await change([...player.slice(0, 16), 119])
    await expect(form).toHaveCount(0)
    await expect(button('Give Item')).toHaveCount(0)
    await expect(button('Go To')).toBeEnabled()
    await change(player)
    await button('Equipment & bags').click()
    await button('Edit Coin').click()
    await expect(page.locator('.eq-coin-edit-box')).toBeVisible()
    await change([...player.slice(0, 16), 119])
    await expect(page.locator('.eq-coin-edit-box')).toHaveCount(0)
    await expect(button('Edit Coin')).toHaveCount(0)
    await change(player)
    await expect(button('Edit Coin')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(button('Edit Coin')).toHaveCount(0)
    await button('Give Item').click()
    await id.fill('1006')
    await change([...player.slice(0, 15), 1190, 1143])
    await expect(target).toHaveCount(0)
    await page.evaluate(() => (window as any).liveFrame({changes: [], removed: [7]}))
    await toggle.click()
    await expect(roster).toContainText('No players in this zone')
    expect(commands).toHaveLength(2)
    expect(errors).toEqual([])
  })

  test('Live zone players keep focus when departures remove the search box or selected row', async ({ page }) => {
    const players = ['Arin', 'Bran', 'Celia', 'Dan', 'Elia', 'Fran', 'Gert', 'Han', 'Irin'].map((name, n) =>
      [10 + n, 0, 10 * n, -81, 3.75, 256, name, 0, 0, 1, 1, 0, 6, 3.75, 25, 100 + n, 119])
    await mockLiveFeed(page, players)
    const errors = await openBefallen(page)
    const button = (name: string) => page.getByRole('button', {name, exact: true})
    await button('Play').click()
    await expect(button('Exit Play')).toBeVisible()
    await button('Live').click()
    const toggle = button('Zone players')
    const remove = (...removed: number[]) => page.evaluate(removed =>
      (window as any).liveFrame({changes: [], removed}), removed)
    await toggle.click()
    await page.getByLabel('Find player').fill('Han')
    await remove(18)
    await expect(page.getByLabel('Find player')).toHaveCount(0)
    await expect(button('Arin')).toBeFocused()
    await button('Arin').press('ArrowDown')
    await expect(button('Bran')).toBeFocused()
    await remove(11)
    await expect(button('Celia')).toBeFocused()
    await remove(10, 12, 13, 14, 15, 16, 17)
    await expect(toggle).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(button('Exit Play')).toBeVisible()
    expect(errors).toEqual([])
  })

  test('Live clients navigate without a command and summon only to the current Play model', async ({ page }) => {
    const players = ['Mirae', 'Wylin', 'Delsa', 'Fenrie', 'Guard', 'Berrin', 'Tal', 'Iryn', 'Quell'].map((name, i) =>
      [20 + i, 0, i * 20, -81, 3.75, 256, name, 0, 0, 1, 1, 0, 6, 3.75, 25, 400 + i, i === 4 ? 0 : 119])
    await mockLiveFeed(page, players, true)
    const sent: any[] = []
    let complete: () => void
    const pending = new Promise<void>(resolve => { complete = resolve })
    await page.route('**/eqemuserver/live-action?*', async route => {
      sent.push(route.request().postDataJSON())
      await pending
      return route.fulfill({json: {status: 'ok'}})
    })
    await page.setViewportSize({width: 1440, height: 840})
    const errors = await openBefallen(page)
    await page.getByRole('button', {name: 'Live', exact: true}).click()
    const list = page.getByRole('region', {name: 'Client list'})
    const target = page.getByRole('complementary', {name: 'Live target'})
    const button = (name: string) => list.getByRole('button', {name, exact: true})
    const toolbar = (name: string) => page.getByRole('button', {name, exact: true})
    const feet = () => page.evaluate(() => {
      const p = (window as any).gameController.CameraController.play.player.feet
      return {x: p.z, y: p.x, z: p.y}
    })
    await expect(button('Go to Guard')).toBeVisible()
    await expect(list.getByRole('button', {name: /^Summon/})).toHaveCount(0)
    const search = list.getByLabel('Find player')
    await search.fill('iraE')
    await expect(button('Go to Wylin')).toHaveCount(0)
    await button('Go to Mirae').click()
    await expect(target).toContainText('Mirae')
    await expect(target.getByRole('button', {name: 'Return to owner'})).toHaveCount(0)
    await expect(page.getByLabel('Follow entity')).toHaveValue('0')
    await search.clear()
    await toolbar('Play').click()
    await expect(toolbar('Exit Play')).toBeVisible()
    await expect(target).toHaveCount(0)
    await expect(toolbar('Zone players')).toHaveAttribute('aria-expanded', 'false')
    await choosePlayPlayer(page, 'Guard')
    await expect(toolbar('Summon')).toHaveCount(0)
    const start = await feet()
    await choosePlayPlayer(page, 'Wylin', 'Go To')
    await expect(target).toContainText('Wylin')
    const view = page.getByLabel('Follow entity')
    await expect(view).toHaveValue('-1')
    await expect(view.locator('option:checked')).toHaveText('Viewing Wylin')
    await moveLivePlayerBehindCamera(page, 21)
    await expect(page.locator('.sage-live-target')).toHaveCSS('visibility', 'hidden')
    await view.selectOption('0')
    await expect(page.locator('.sage-live-target')).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('CANVAS')
    expect(await page.evaluate(() => (window as any).gameController.CameraController.play.paused)).toBe(false)
    await page.evaluate(() => (window as any).liveFrame({changes: [[21, 20, -81, 3.75, 256]], removed: []}))
    await choosePlayPlayer(page, 'Wylin', 'Go To')
    expect(await feet()).toEqual(start)
    await toolbar('Summon').click()
    await expect(target).toContainText('Wylin')
    await expect(target).toContainText('Summon to your character?')
    expect(await page.evaluate(() => (window as any).gameController.CameraController.play.paused)).toBe(false)
    expect(await feet()).toEqual(start)
    await target.getByRole('button', {name: 'Cancel'}).click()
    await expect(target).toHaveCount(0)
    expect(sent).toHaveLength(0)
    await toolbar('Switch camera').click()
    expect(await page.evaluate(() => (window as any).gameController.CameraController.play.distance)).toBe(0)
    await choosePlayPlayer(page, 'Wylin', 'Summon')
    await page.keyboard.down('w')
    await expect.poll(feet).not.toEqual(start)
    await page.keyboard.up('w')
    const destination = await feet()
    await target.getByRole('button', {name: 'Summon', exact: true}).click()
    await expect.poll(() => sent.length).toBe(1)
    expect(sent[0]).toEqual({id: 21, token: 401, name: 'Wylin', kind: 0, action: 'summon', play_feet: destination})
    await choosePlayPlayer(page, 'Mirae')
    await expect(toolbar('Summon')).toBeDisabled()
    await expect(toolbar('Go To')).toBeEnabled()
    complete!()
    await expect(toolbar('Summon')).toBeEnabled()
    await expect(target).toContainText('Mirae')
    await choosePlayPlayer(page, 'Wylin', 'Summon')
    await page.evaluate(() => (window as any).liveFrame({changes: [], removed: [21]}))
    await expect(target).toHaveCount(0)
    await expect(toolbar('Zone players')).toHaveText('8')
    await choosePlayPlayer(page, 'Mirae', 'Summon')
    await toolbar('Exit Play').click()
    await expect(target).toHaveCount(0)
    await expect(toolbar('Zone players')).toHaveCount(0)
    await expect(toolbar('Summon')).toHaveCount(0)
    expect(await page.evaluate(() => (window as any).connections)).toEqual(['start-0'])
    await list.getByRole('button', {name: /Clients/}).click()
    await expect(button('Go to Mirae')).toHaveCount(0)
    await page.setViewportSize({width: 412, height: 820})
    await page.getByLabel('Zone instance').selectOption('31')
    const toggle = list.getByRole('button', {name: /Clients 9/})
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await toggle.click()
    await button('Go to Delsa').click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(target).toContainText('Delsa')
    await expect(target.getByRole('button', {name: 'Teleport'})).toBeInViewport()
    expect(sent).toHaveLength(1)
    expect(errors).toEqual([])
  })

  test('Live can join Play without restarting the avatar or leaking summons across instances', async ({ page }) => {
    const player = [7, 0, 0, -81, 3.75, 256, 'Mirae', 0, 0, 1, 1, 0, 6, 3.75, 25, 102, 119]
    await mockLiveFeed(page, [player], true)
    const sent: any[] = []
    await page.route('**/eqemuserver/live-action?*', route => {
      sent.push([new URL(route.request().url()).searchParams.get('instance'), route.request().postDataJSON()])
      return route.fulfill({json: {status: 'ok'}})
    })
    const errors = await openBefallen(page)
    const button = (name: string) => page.getByRole('button', {name, exact: true})
    const panel = page.getByRole('complementary', {name: 'Live target'})
    await button('Play').click()
    await expect(button('Exit Play')).toBeVisible()
    const session = await page.evaluateHandle(() => (window as any).gameController.CameraController.play)
    const samePlay = () => page.evaluate(p => (window as any).gameController.CameraController.play === p, session)
    expect(await page.evaluate(() => (window as any).connections)).toEqual([])
    await button('Live').click()
    await choosePlayPlayer(page, 'Mirae', 'Summon')
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    expect(await samePlay()).toBe(true)
    await choosePlayPlayer(page, 'Mirae', 'Summon')
    await page.getByLabel('Zone instance').selectOption('31')
    await expect(panel).toHaveCount(0)
    await choosePlayPlayer(page, 'Mirae', 'Summon')
    await page.evaluate(row => (window as any).liveFrame({changes: [row], removed: []}), [...player.slice(0, -1), 0])
    await expect(panel).toHaveCount(0)
    await choosePlayPlayer(page, 'Mirae')
    await expect(button('Summon')).toHaveCount(0)
    expect(sent).toHaveLength(0)
    await page.evaluate(row => (window as any).liveFrame({changes: [row], removed: []}), player)
    await button('Summon').click()
    const dest = await page.evaluate(p => ({x: p.player.feet.z, y: p.player.feet.x, z: p.player.feet.y}), session)
    await button('Summon').click()
    await expect.poll(() => sent).toEqual([['31', {id: 7, token: 102, kind: 0, name: 'Mirae', action: 'summon', play_feet: dest}]])
    await button('Exit Live').click()
    await expect(button('Live')).toBeVisible()
    expect(await samePlay()).toBe(true)
    expect(await page.evaluate(() => (window as any).connections)).toEqual(['start-0', 'stop-0', 'start-31', 'stop-31'])
    await button('Live').click()
    await choosePlayPlayer(page, 'Mirae', 'Summon')
    await page.evaluate(() => (window as any).liveFrame({status: 'disabled'}))
    await expect(panel).toHaveCount(0)
    await expect(button('Live')).toHaveCount(0)
    expect(await samePlay()).toBe(true)
    expect(sent).toHaveLength(1)
    expect(errors).toEqual([])
  })

  test('Live read-only Play keeps Go to player available on a narrow screen', async ({ page }) => {
    await mockLiveFeed(page, [[7, 0, 0, -81, 3.75, 256, 'Mirae', 0, 0, 1, 1, 0, 6, 3.75, 25, 102, 119]])
    const errors = await openBefallen(page)
    const button = (name: string) => page.getByRole('button', {name, exact: true})
    await page.setViewportSize({width: 320, height: 700})
    await button('Live').click()
    await button('Play').click()
    await expect(button('Exit Play')).toBeInViewport()
    await expect(page.getByLabel('Zone instance')).toBeInViewport()
    const clients = button('Zone players')
    await expect(clients).toHaveAttribute('aria-expanded', 'false')
    await clients.click()
    await button('Mirae').click()
    await expect(clients).toHaveAttribute('aria-expanded', 'false')
    await expect(button('Summon')).toHaveCount(0)
    await expect(button('Give Item')).toHaveCount(0)
    await expect(button('Go To')).toBeInViewport()
    await button('Go To').click()
    await expect(button('Follow')).toBeInViewport()
    await expect(button('Teleport')).toHaveCount(0)
    await button('Close target').click()
    expect(await page.evaluate(() => (window as any).gameController.CameraController.play.paused)).toBe(false)
    await page.keyboard.press('Escape')
    await expect(button('Play')).toBeVisible()
    await expect(page.getByLabel('Follow entity')).toHaveValue('0')
    expect(await page.evaluate(() => (window as any).connections)).toEqual(['start-0'])
    expect(errors).toEqual([])
  })

  test('Live selects a nearer player even when a nameplate lies behind the body', async ({ page }) => {
    const player = [7, 0, 0, -81, 3.75, 256, 'Mirae', 0, 0, 1, 1, 0, 6, 3.75, 25, 102, 55]
    await mockLiveFeed(page, [player], true)
    await page.setViewportSize({width: 1440, height: 840})
    const errors = await openBefallen(page)
    await page.getByRole('button', {name: 'Live', exact: true}).click()
    await page.getByLabel('Follow entity').selectOption('7')
    const target = page.getByRole('complementary', {name: 'Live target'})
    const close = () => target.getByRole('button', {name: 'Close target'}).click()
    await page.waitForFunction(() => (window as any).gameController.ZoneController.scene.getMeshByName('live-body-huf-0')?.isEnabled())
    await close()
    await page.mouse.click(720, 420)
    await expect(target).toContainText('Mirae')
    await close()
    await page.evaluate(row => {
      const w = window as any, scene = w.gameController.ZoneController.scene
      const plane = scene.meshes.find((m: any) => m.metadata?.nameplate && m.parent?.name === 'live-player-7')
      const ray = scene.createPickingRay(720, 420, null, scene.activeCamera)
      const distance = ray.origin.subtract(plane.parent.position).length() + 2
      const pt = ray.origin.add(ray.direction.scale(distance))
      // Put Burt's text on the same ray, accounting for the fixed clearance above each head.
      const size = 6 * (pt.y - .35) / (plane.position.y - .35)
      const offset = 3.75 * size / 6
      w.liveFrame({changes: [[8, 0, pt.z, pt.x, offset, 256, 'Burt', ...row.slice(7, 12), size, offset, 25, 103, 55]], removed: []})
    }, player)
    await page.waitForFunction(() => {
      const scene = (window as any).gameController.ZoneController.scene
      const plane = scene.meshes.find((m: any) => m.metadata?.nameplate && m.parent?.name === 'live-player-8')
      return plane && scene.createPickingRay(720, 420, null, scene.activeCamera).intersectsMesh(plane).hit
    })
    await page.mouse.click(720, 420)
    await expect(target).toContainText('Mirae')
    // Removing the foreground player exposes the very same clickable text.
    await page.evaluate(() => (window as any).liveFrame({changes: [], removed: [7]}))
    await expect(target).toHaveCount(0)
    await page.mouse.click(720, 420)
    await expect(target).toContainText('Burt')
    expect(errors).toEqual([])
  })

  test('Live selects bodies and nameplates and gates actions on the current player', async ({ page }) => {
    const player = [7, 0, 0, -81, 3.75, 256, 'Mirae', 0, 0, 1, 1, 0, 6, 3.75, 25, 102, 55]
    await mockLiveFeed(page, [player], true)
    const requests: any[] = []
    await page.route('**/eqemuserver/live-action?*', route => {
      requests.push(route.request().postDataJSON())
      return route.fulfill({json: {status: 'ok'}})
    })
    await page.setViewportSize({width: 1440, height: 840})
    const errors = await openBefallen(page)
    await page.getByRole('button', {name: 'Live', exact: true}).click()
    await page.getByLabel('Follow entity').selectOption('7')
    const target = page.getByRole('complementary', {name: 'Live target'})
    const button = (name: string) => target.getByRole('button', {name, exact: true})
    await page.waitForFunction(() => (window as any).gameController.ZoneController.scene.getMeshByName('live-body-huf-0')?.isEnabled())
    await button('Close target').click()
    // Hit the skinned body mid-step, away from the overhead label.
    await page.evaluate(() => {
      const w = window as any
      let x = .08
      const step = () => w.liveFrame({changes: [[7, x = -x, -81, 3.75, 256]], removed: []})
      step()
      w.shortSteps = setInterval(step, 180)
    })
    await page.waitForFunction(() => (window as any).gameController.ZoneController.scene.getMeshByName('live-body-huf-0')
      .getVertexBuffer('bakedVertexAnimationSettingsInstanced')?.getData()[0] === 1)
    await page.mouse.click(720, 420)
    await page.evaluate(() => clearInterval((window as any).shortSteps))
    await expect(target).toContainText('Mirae')
    await expect(button('Depop')).toHaveCount(0)
    await button('Ban account').click()
    await expect(button('Ban account')).toBeDisabled()
    await target.getByLabel('Ban reason').fill('   ')
    await expect(button('Ban account')).toBeDisabled()
    await target.getByLabel('Ban reason').fill('Test reason')
    await expect(button('Ban account')).toBeEnabled()
    await moveLivePlayerBehindCamera(page, 7)
    await page.setViewportSize({width: 930, height: 580})
    await expect(target.getByLabel('Ban reason')).toBeInViewport()
    await expect(target.getByLabel('Ban reason')).toHaveValue('Test reason')
    await expect(button('Cancel')).toBeInViewport()
    await page.evaluate(row => (window as any).liveFrame({changes: [row], removed: []}), player)
    await page.setViewportSize({width: 1440, height: 840})
    await page.keyboard.press('Escape')
    await expect(button('Heal')).toBeVisible()
    await button('Heal').click()
    await expect.poll(() => requests).toEqual([{id: 7, kind: 0, token: 102, name: 'Mirae', action: 'heal'}])
    await button('Close target').click()
    const [x, y] = await page.evaluate(() => {
      const scene = (window as any).gameController.ZoneController.scene
      const plane = scene.meshes.find((m: any) => m.metadata?.nameplate && m.parent?.name === 'live-player-7')
      const rect = scene.getEngine().getRenderingCanvas().getBoundingClientRect()
      const V = plane.position.constructor
      const pt = V.Project(V.Zero(), plane.computeWorldMatrix(true), scene.getTransformMatrix(),
        {x: rect.left, y: rect.top, width: rect.width, height: rect.height})
      return [pt.x, pt.y]
    })
    await page.mouse.click(x, y)
    await button('Kick').click()
    // A replacement with an identical name and a reused ID cannot inherit confirmation.
    const replacement = [...player.slice(0, -2), 432, 55]
    await page.evaluate(row => (window as any).liveFrame({changes: [row], removed: []}), replacement)
    await expect(target).toHaveCount(0)
    await expect(page.getByLabel('Follow entity')).toHaveValue('0')
    expect(requests).toHaveLength(1)
    expect(errors).toEqual([])
  })

  test('Live shows one warning when a player leaves the camera during Ban confirmation', async ({ page }) => {
    const player = [7, 0, 0, -81, 3.75, 256, 'Mirae', 0, 0, 1, 1, 0, 6, 3.75, 25, 102, 55]
    await mockLiveFeed(page, [player], true)
    const requests: any[] = []
    await page.route('**/eqemuserver/live-action?*', route => {
      requests.push(route.request().postDataJSON())
      return route.fulfill({json: {status: requests.length === 1 ? 'unknown' : 'failed'}})
    })
    await page.setViewportSize({width: 1440, height: 840})
    const errors = await openBefallen(page)
    await page.getByRole('button', {name: 'Live', exact: true}).click()
    await page.getByRole('button', {name: 'Go to Mirae'}).click()
    await expect(page.getByLabel('Follow entity')).toHaveValue('0')
    const target = page.getByRole('complementary', {name: 'Live target'})
    const ban = target.getByRole('button', {name: 'Ban account'})
    const reason = target.getByLabel('Ban reason')
    await ban.click()
    await reason.fill('Test reason')
    await moveLivePlayerBehindCamera(page, 7)
    await page.setViewportSize({width: 930, height: 580})
    await expect(reason).toBeInViewport()
    await expect(reason).toHaveValue('Test reason')
    await expect(target.getByRole('button', {name: 'Cancel'})).toBeInViewport()
    await ban.click()
    await page.mouse.move(0, 0)
    const alert = page.getByRole('alert')
    await expect(page.locator('.sage-live-target')).toHaveCSS('visibility', 'hidden')
    await expect(alert).toContainText('No confirmation received')
    await expect(alert).toContainText('Ban account')
    await expect(alert).toContainText('Mirae')
    await expect(alert).toBeInViewport()
    await expect(page.getByText(/No confirmation received/)).toHaveCount(1)
    expect(requests).toEqual([{id: 7, token: 102, kind: 0, name: 'Mirae', action: 'ban', reason: 'Test reason'}])

    await page.evaluate(row => (window as any).liveFrame({changes: [row], removed: []}), player)
    await expect(target).toBeVisible()
    await expect(target.getByRole('alert')).toHaveCount(0)
    await expect(alert).toContainText('No confirmation received')
    await target.getByRole('button', {name: 'Heal'}).click()
    await expect(alert).toContainText('The zone could not complete this action.')
    await expect(target.getByRole('alert')).toHaveCount(0)
    await moveLivePlayerBehindCamera(page, 7)
    await expect(page.locator('.sage-live-target')).toHaveCSS('visibility', 'hidden')
    await expect(alert).toContainText('Heal')
    await expect(alert).toContainText('Mirae')
    await expect(alert).toContainText('The zone could not complete this action.')
    await expect(alert).toBeInViewport()
    await expect(page.getByText(/The zone could not complete this action/)).toHaveCount(1)
    expect(requests).toHaveLength(2)
    expect(errors).toEqual([])
  })

  for (const [event, status, message] of [
    ['the target despawns', 'unknown', 'No confirmation received. Check the target before trying again.'],
    ['the stream closes', 'unknown', 'No confirmation received. Check the target before trying again.'],
    ['the target moves offscreen', 'unknown', 'No confirmation received. Check the target before trying again.'],
    ['the target despawns', 'stale', 'Target changed. Select it again.'],
    ['the stream closes', 'failed', 'The zone could not complete this action.'],
  ]) {
    test(`Live keeps one warning when ${event} after the ${status} response`, async ({ page }) => {
      const player = [7, 0, 0, -81, 3.75, 256, 'Mirae', 0, 0, 1, 1, 0, 6, 3.75, 25, 102, 55]
      await mockLiveFeed(page, [player], true)
      let sent = 0
      await page.route('**/eqemuserver/live-action?*', route => {
        sent++
        return route.fulfill({json: {status}})
      })
      const errors = await openBefallen(page)
      await page.getByRole('button', {name: 'Live', exact: true}).click()
      await page.getByRole('button', {name: 'Go to Mirae'}).click()
      const target = page.getByRole('complementary', {name: 'Live target'})
      const alert = page.locator('[role="alert"]')
      await target.getByRole('button', {name: 'Heal'}).click()
      // The response must arrive while the target is still selected and on screen.
      await expect(alert).toContainText(message)
      await expect(target).toBeInViewport()
      if (event === 'the target moves offscreen') {
        await moveLivePlayerBehindCamera(page, 7)
        await expect(page.locator('.sage-live-target')).toHaveCSS('visibility', 'hidden')
      } else {
        const frame = event === 'the target despawns' ? {changes: [], removed: [7]} : {status: 'offline'}
        await page.evaluate(frame => (window as any).liveFrame(frame), frame)
        await expect(page.locator('.sage-live-target')).toHaveCount(0)
      }
      const notice = page.locator('.sage-live-notice[role="alert"]')
      await expect(notice).toContainText(`Heal · Mirae — ${message}`)
      await expect(notice).toBeInViewport()
      await expect(alert).toHaveCount(1)
      expect(sent).toBe(1)
      expect(errors).toEqual([])
    })
  }

  test('Live revokes GM actions only for the denied stream and keeps navigation available', async ({ page }) => {
    const player = [7, 0, 0, -81, 3.75, 256, 'Mirae', 0, 0, 1, 1, 0, 6, 3.75, 25, 102, 119]
    await mockLiveFeed(page, [player], true)
    let sent = 0
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    await page.route('**/eqemuserver/live-action?*', async route => {
      switch (++sent) {
        case 1: return route.fulfill({json: {status: 'protected'}})
        case 3: return route.fulfill({json: {status: 'disabled'}})
        case 4: await pending
      }
      return route.fulfill({status: 403, json: {error: 'Permission denied'}})
    })
    await page.setViewportSize({width: 1440, height: 840})
    const errors = await openBefallen(page)
    const button = (name: string) => page.getByRole('button', {name, exact: true})
    const target = page.getByRole('complementary', {name: 'Live target'})
    const heal = button('Heal')
    const summon = target.getByRole('button', { name: 'Summon', exact: true })
    const renew = (actions: boolean | null) => page.evaluate(actions => {
      const w = window as any
      w.liveActions = actions
      w.liveFrame({status: 'renew'})
    }, actions)
    const snapshot = () => page.evaluate(row => (window as any).liveFrame({full: true, changes: [row], removed: []}),
      [...player.slice(0, 14), 26, 102, 119])
    await button('Live').click()
    await button('Play').click()
    await choosePlayPlayer(page, 'Mirae')
    await expect(summon).toBeVisible()
    // Retain the target and its confirmation while waiting for the new
    // snapshot. No write can rely on the previous response's grant.
    await summon.click()
    await page.evaluate(() => {
      const w = window as any
      const fetch = window.fetch
      const delayed = new Promise<void>(resolve => { w.resumePositions = resolve })
      window.fetch = async (...args) => {
        if (String(args[0]).includes('action=stream')) {
          window.fetch = fetch
          w.waitingForPositions = true
          await delayed
        }
        return fetch(...args)
      }
      w.liveFrame({status: 'renew'})
    })
    try {
      await page.waitForFunction(() => (window as any).waitingForPositions)
      await expect(summon).toBeDisabled()
      expect(sent).toBe(0)
    } finally {
      await page.evaluate(() => (window as any).resumePositions())
    }
    await expect(summon).toBeEnabled()
    await target.getByRole('button', {name: 'Cancel'}).click()
    await choosePlayPlayer(page, 'Mirae')
    await heal.click()
    await expect(page.getByRole('alert')).toContainText('protected')
    await expect(summon).toBeEnabled()
    await heal.click()
    await expect(page.getByRole('alert')).toContainText('permission')
    await expect(heal).toHaveCount(0)
    await expect(summon).toHaveCount(0)
    await expect(target.getByRole('button')).toHaveCount(4)
    await expect(target.getByRole('button', {name: 'Close target', exact: true})).toBeEnabled()
    await expect(target.getByRole('button', {name: 'Equipment & bags', exact: true})).toBeEnabled()
    await target.getByRole('button', {name: 'Follow', exact: true}).click()
    await expect(page.getByLabel('Follow entity')).toHaveValue('7')
    // Another full snapshot still carries the original HTTP response header.
    await snapshot()
    await expect(target).toContainText('Lv. 26')
    await expect(heal).toHaveCount(0)
    await expect(summon).toHaveCount(0)
    await renew(null)
    await expect(target).toContainText('Lv. 25')
    await expect(heal).toHaveCount(0)
    await choosePlayPlayer(page, 'Mirae', 'Go To')
    await expect(button('Follow')).toBeVisible()
    await renew(true)
    await summon.click()
    await target.getByRole('button', {name: 'Summon', exact: true}).click()
    await expect(page.getByRole('alert')).toContainText('Summon · Mirae — Live GM actions are disabled.')
    await expect(summon).toHaveCount(0)
    await choosePlayPlayer(page, 'Mirae', 'Go To')
    await expect(button('Follow')).toBeVisible()
    await expect(heal).toHaveCount(0)
    await renew(true)
    await heal.click()
    await expect.poll(() => sent).toBe(4)
    try {
      // Renew in place with the same actor, instance, marker layer and action mask.
      await snapshot()
      await expect(target).toContainText('Lv. 26')
      await renew(true)
      await expect(target).toContainText('Lv. 25')
      await expect(heal).toBeDisabled()
    } finally {
      release()
    }
    await expect(heal).toBeEnabled()
    await expect(summon).toBeEnabled()
    expect(sent).toBe(4)
    expect(errors).toEqual([])
  })

  test('Live distinguishes rejected actions and keeps delayed results across view changes', async ({ page }) => {
    const player = [7, 0, 8, -78, 3.75, 256, 'Mirae', 0, 0, 1, 1, 0, 6, 3.75, 25, 102, 55]
    await mockLiveFeed(page, [player], true)
    let release!: (status: string) => void
    let sent = 0
    await page.route('**/eqemuserver/live-action?*', async route => {
      switch (++sent) {
        case 1: return route.fulfill({status: 400, json: {error: 'Invalid live action'}})
        case 2: return route.fulfill({status: 503, json: {error: 'Action audit unavailable'}})
        case 3: return route.abort()
        case 4: return route.fulfill({status: 429, json: {error: 'Too many requests'}})
        default: {
          const status = await new Promise<string>(resolve => { release = resolve })
          return route.fulfill({json: {status}})
        }
      }
    })
    const errors = await openBefallen(page)
    await page.getByRole('button', {name: 'Live', exact: true}).click()
    const follow = page.getByLabel('Follow entity')
    await follow.selectOption('7')
    const target = page.getByRole('complementary', {name: 'Live target'})
    const heal = target.getByRole('button', {name: 'Heal', exact: true})
    const inline = target.getByRole('alert')
    const notice = page.locator('.sage-live-notice[role="alert"]')
    for (const message of [
      'Spire rejected',
      'Action log unavailable',
      'No confirmation received',
      'Too many requests. Command was not sent.',
    ]) {
      await heal.click()
      await expect(notice).toContainText(message)
      await expect(page.locator('[role="alert"]')).toHaveCount(1)
    }
    await heal.click()
    await expect.poll(() => sent).toBe(5)
    const pending = page.locator('.sage-live-notice.sage-inline-wait')
    await expect(pending).toContainText('Heal · Mirae')
    await expect(page.getByLabel('Zone instance')).toBeEnabled()
    await page.getByLabel('Zone instance').selectOption('31')
    await follow.selectOption('7')
    await expect(heal).toBeDisabled()
    await expect(pending).toBeVisible()
    release('ok')
    await expect(page.locator('.sage-live-notice')).toContainText('Healed Mirae · Base zone')
    await expect(pending).toHaveCount(0)
    await expect(heal).toBeEnabled()
    await expect(inline).toHaveCount(0)
    await expect(notice).toHaveCount(0)
    await heal.click()
    await expect.poll(() => sent).toBe(6)
    await page.getByLabel('Zone instance').selectOption('0')
    await follow.selectOption('7')
    await expect(heal).toBeDisabled()
    release('unknown')
    await expect(notice).toContainText('Heal · Mirae — No confirmation received')
    await expect(notice).toContainText('Instance 31')
    await expect(inline).toHaveCount(0)
    await page.getByLabel('Zone instance').selectOption('31')
    await follow.selectOption('7')
    await heal.click()
    await expect.poll(() => sent).toBe(7)
    await page.waitForFunction(() => {
      const w = window as any
      w.loadedBody = w.gameController.ZoneController.scene.getMeshByName('live-body-huf-0')
      return w.loadedBody?.isEnabled()
    })
    const hide = (hidden: boolean) => page.evaluate(hidden => {
      Object.defineProperty(document, 'hidden', {configurable: true, value: hidden})
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
    await hide(true)
    await expect(target).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => (window as any).loadedBody.isEnabled())).toBe(false)
    release('ok')
    await expect(page.locator('.sage-live-notice')).toContainText('Healed Mirae · Instance 31')
    await hide(false)
    await expect(follow).toBeVisible()
    await expect.poll(() => page.evaluate(() => (window as any).loadedBody.isEnabled())).toBe(true)
    await expect(target).toHaveCount(0)
    await page.getByRole('button', {name: 'Edit', exact: true}).click()
    await expect(page.locator('.sage-live-notice')).toContainText('Healed Mirae · Instance 31')
    expect(sent).toBe(7)
    expect(errors).toEqual([])
  })

  test('Live retires a claimed XP award before the next corpse update', async ({ page }) => {
    const saved = [10, 4, -4, -74, 3.75, 128, 'Delsa', 0, 0, 1, 0, 0, 6, 3.75, 31, 105, 193]
    await mockLiveFeed(page, [saved], true)
    let sent = 0
    await page.route('**/eqemuserver/live-action?*', route => {
      sent++
      return route.fulfill({json: {status: 'unconfirmed'}})
    })
    const errors = await openBefallen(page)
    await page.getByRole('button', {name: 'Live', exact: true}).click()
    const follow = page.getByLabel('Follow entity')
    await follow.selectOption('10')
    const target = page.getByRole('complementary', {name: 'Live target'})
    const restore = target.getByRole('button', {name: 'Restore XP'})
    await restore.click()
    await restore.click()
    const warning = page.locator('.sage-live-notice[role="alert"]')
    await expect(warning).toContainText('Restore XP · Delsa — XP awarded')
    await expect(warning).toContainText('save is unconfirmed')
    await expect(target.locator('[role="alert"]')).toHaveCount(0)
    await expect(restore).toHaveCount(0)
    await target.getByRole('button', {name: 'Close target'}).click()
    await follow.selectOption('0')
    await follow.selectOption('10')
    await expect(target).toContainText('Delsa')
    await expect(restore).toHaveCount(0)
    await page.evaluate(row => (window as any).liveFrame({changes: [row], removed: []}),
      [...saved.slice(0, -2), 106, 193])
    await expect(target).toHaveCount(0)
    await expect(warning).toBeInViewport()
    await expect(page.locator('[role="alert"]')).toHaveCount(1)
    await follow.selectOption('10')
    await expect(restore).toBeVisible()
    expect(sent).toBe(1)
    expect(errors).toEqual([])
  })

  test('Live places a destination, swaps NPCs for corpses, and respects locks', async ({ page }) => {
    const npc = [8, 1, 8, -78, 3.75, 256, 'a_necromancer001', 916, 99999, 1, 0, 0, 6, 3.75, 17, 103, 15]
    const saved = [10, 4, -4, -74, 3.75, 128, 'Delsa', 0, 0, 1, 0, 0, 6, 3.75, 31, 105, 193]
    await mockLiveFeed(page, [npc, saved], true)
    const requests: any[] = []
    let finishMove: () => void
    await page.route('**/eqemuserver/live-action?*', async route => {
      requests.push(route.request().postDataJSON())
      await new Promise<void>(resolve => { finishMove = resolve })
      return route.fulfill({json: {status: 'ok'}})
    })
    await page.setViewportSize({width: 1440, height: 840})
    const errors = await openBefallen(page)
    await page.getByRole('button', {name: 'Live', exact: true}).click()
    const follow = page.getByLabel('Follow entity')
    const target = page.getByRole('complementary', {name: 'Live target'})
    const button = (name: string) => target.getByRole('button', {name, exact: true})
    await follow.selectOption('8')
    await expect(button('Depop')).toBeVisible()
    await expect(button('Ban account')).toHaveCount(0)
    await button('Teleport').click()
    await expect(target).toContainText('Pick a destination')
    const look = (pitch: number) => page.evaluate(async pitch => {
      const camera = (window as any).gameController.CameraController.camera
      const old = camera.rotation.x
      camera.rotation.x = pitch
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      return old
    }, pitch)
    const pitch = await look(-1.45)
    await page.mouse.click(720, 420)
    await expect(target.getByRole('alert')).toContainText('Select a floor')
    await expect(button('Teleport')).toHaveCount(0)
    await look(pitch)
    const floor = await page.evaluate(() => {
      const hit = (window as any).gameController.ZoneController.pickZoneSurface(
        {clientX: 461, clientY: 571}, {objects: true})
      const p = hit.pickedPoint
      return {x: p.z, y: p.x, z: p.y}
    })
    const ring = () => page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      return (window as any).gameController.ZoneController.scene.getMeshByName('live-selection').position.asArray()
    })
    const change = (row: (number | string)[]) => page.evaluate(row =>
      (window as any).liveFrame({changes: [row], removed: []}), row)
    await page.mouse.move(461, 571)
    await expect(page.locator('canvas[data-live-pick=floor]')).toHaveCSS('cursor', 'crosshair')
    const hover = await ring()
    expect(hover[0]).toBeCloseTo(floor.y, 3)
    expect(hover[2]).toBeCloseTo(floor.x, 3)
    // With no pointer event the same screen coordinate now hits the
    // ceiling. Looking back must restore the preview before we click.
    await look(-1.45)
    await expect(page.locator('canvas[data-live-pick=invalid]')).toBeVisible()
    await look(pitch)
    await expect(page.locator('canvas[data-live-pick=floor]')).toBeVisible()
    expect(await ring()).toEqual(hover)
    expect(requests).toHaveLength(0)
    await page.mouse.click(461, 571)
    await expect(page.locator('canvas[data-live-pick]')).toHaveCount(0)
    await expect(target).toContainText(floor.x.toFixed(1))
    const previewZ = target.locator('.live-coords b').last()
    await expect(previewZ).toHaveText((floor.z + 3.75).toFixed(1))
    const submitted = await ring()
    expect(submitted[0]).toBeCloseTo(floor.y, 3)
    expect(submitted[1]).toBeCloseTo(floor.z + .12, 3)
    expect(submitted[2]).toBeCloseTo(floor.x, 3)
    // A troll illusion keeps the target and picked floor, but changes the EQ Z offset.
    const illusion = [...npc]
    illusion[9] = 9
    illusion[12] = 9
    illusion[13] = 5.625
    await change(illusion)
    const point = {...floor, z: floor.z + 5.625}
    await expect(previewZ).toHaveText(point.z.toFixed(1))
    expect(await ring()).toEqual(submitted)
    expect(requests).toHaveLength(0)
    await button('Teleport').click()
    await expect.poll(() => requests.length).toBe(1)
    expect(requests[0]).toMatchObject({id: 8, token: 103, kind: 1, name: npc[6], action: 'move'})
    for (const [axis, value] of Object.entries(point)) expect(requests[0].position[axis]).toBeCloseTo(value, 3)
    await page.mouse.click(431, 595)
    expect(await ring()).toEqual(submitted)
    await look(-1.45)
    await page.mouse.click(720, 420)
    expect(await ring()).toEqual(submitted)
    await look(pitch)
    finishMove!()
    await button('Kill').click()
    const corpse = [...npc]
    corpse[1] = 3
    corpse[15] = 104
    corpse[16] = 257
    await change(corpse)
    await expect(target).toHaveCount(0)
    await expect(page.getByRole('button', {name: 'Corpses 2'})).toBeVisible()
    await follow.selectOption('8')
    await expect(button('Remove corpse')).toBeVisible()
    await expect(button('Restore XP')).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => {
      const scene = (window as any).gameController.ZoneController.scene
      const m = scene.getMeshByName('live-corpse-hum-0')
      return m?.isEnabled() && m.thinInstanceCount === 2 && !scene.getMeshByName('live-body-hum-0') &&
        !scene.getMeshByName('live-body-trm-0')
    }), {timeout: 20000}).toBe(true)
    await follow.selectOption('10')
    await expect(button('Move corpse')).toBeVisible()
    await expect(button('Return to owner')).toBeVisible()
    await expect(button('Remove corpse')).toHaveCount(0)
    await button('Restore XP').click()
    await change([...saved.slice(0, -1), 0])
    await expect(button('Restore XP')).toHaveCount(0)
    await expect(button('Stop following')).toBeVisible()
    await page.getByRole('button', {name: 'Corpses 2'}).click()
    await expect(target).toHaveCount(0)
    await expect(follow).toHaveValue('0')
    expect(requests).toHaveLength(1)
    expect(errors).toEqual([])
  })

  test('Play Mode keeps the compass, target and toolbar separate on narrow windows', async ({ page }) => {
    const { errors, btn } = await openSceneTools(page)
    const ribbon = page.locator('header.sage-ribbon')
    const zone = await ribbon.locator('.sage-zone').textContent()
    const add = await btn('Add to scene').boundingBox()
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    await expect(ribbon.locator('.sage-active-mode')).toHaveText('Play')
    await expect(ribbon.locator('.sage-zone')).toHaveText(zone!)
    expect(await btn('Add to scene').boundingBox()).toEqual(add)
    const speed = page.getByRole('slider', { name: 'Run speed' })
    const multiplier = () => page.evaluate(() => (window as any).gameController.CameraController.play.player.runSpeed)
    await btn('Run speed').click()
    await expect(speed).toHaveValue('1')
    await expect(btn('Switch camera')).toBeVisible()
    await expect(btn('Scene tools')).toBeVisible()
    await speed.fill('1.5')
    await expect.poll(multiplier).toBe(1.5)
    await page.keyboard.press('Escape')
    await expect(speed).toHaveCount(0)
    await expect(btn('Run speed')).toHaveText('1.5×')
    await page.keyboard.press('F8')
    await expect(page.locator('.sage-target.sage-leather')).toBeVisible()
    const name = page.getByRole('button', { name: 'Target actions' }).locator('span')
    await expect(name).toHaveText('a necro acolyte')
    for (const width of [320, 390, 440, 460, 480, 680]) {
      await page.setViewportSize({ width, height: 568 })
      if (width === 320) {
        await btn('Run speed').click()
        expect(await page.locator('.sage-play-controls').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
        await btn('Reset run speed').click()
        await expect.poll(multiplier).toBe(1)
        await btn('Run speed').click()
      }
      const compass = (await page.locator('.sage-compass').boundingBox())!
      expect(compass.y + compass.height).toBeLessThanOrEqual(568)
      await expect(page.getByRole('slider', { name: 'NPC Size' })).toBeVisible()
      expect(await page.locator('.npc-adjust').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
      for (const selector of ['.sage-play-controls', '.sage-target']) {
        expect(await page.locator(selector).evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
        const rect = (await page.locator(selector).boundingBox())!
        expect(rect.x + rect.width).toBeLessThanOrEqual(width)
        expect(rect.x + rect.width <= compass.x || rect.y + rect.height <= compass.y, selector).toBe(true)
      }
      expect(await name.evaluate(n => n.scrollWidth <= n.clientWidth), String(width)).toBe(true)
    }
    await btn('Clear target').click()
    await btn('Exit Play').click()
    await expect(ribbon.locator('.sage-active-mode')).toHaveText('Edit')
    expect(errors).toEqual([])
  })

  test('scene tools target in Play Mode and prefill drafts from a terrain click', async ({ page }) => {
    const { errors, source, target, btn, action } = await openSceneTools(page)
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    const state = () => page.evaluate(() => {
      const { CameraController: camera, SpawnController: actors } = (window as any).gameController
      return { paused: camera.play?.paused, ring: actors.targetRing?.metadata.spawnId ?? null }
    })
    await target('left')
    await expect.poll(state).toEqual({ paused: false, ring: source.id })
    await btn('Close spawn editor').click()
    await page.keyboard.press('F8')
    await expect.poll(state).toEqual({ paused: false, ring: source.id })
    const ring = () => page.evaluate(() => (window as any).gameController.SpawnController.targetRing?.isEnabled())
    await target()
    await action('Move & turn')
    await expect.poll(ring).toBe(false)
    await btn('Cancel').click()
    await expect.poll(ring).toBe(true)
    await target()
    await expect.poll(state).toEqual({ paused: true, ring: source.id })
    await action('Edit NPC')
    await expect(page.getByRole('dialog', { name: /NPC #/ })).toBeVisible()
    await btn('Cancel').click()
    await expect.poll(state).toEqual({ paused: false, ring: source.id })
    await page.mouse.click(835, 520, { button: 'right' })
    await action('Ground item')
    const panel = page.getByRole('complementary', { name: 'Ground Items' })
    await expect(panel.getByRole('button', { name: 'Move Item' })).toBeVisible()
    await expect(btn('Play')).toHaveCount(0)
    await btn('Close Ground Items').click()
    await btn('Discard').click()
    await expect.poll(state).toEqual({ paused: false, ring: source.id })
    await page.keyboard.press('Escape')
    await expect(btn('Play')).toHaveCount(1)
    expect((await state()).ring).toBeNull()
    expect(errors).toEqual([])
  })

  test('scene tools replace a clean Locations draft and respect a canceled switch', async ({ page }) => {
    const { btn, action, errors } = await openSceneTools(page)
    const panel = page.getByRole('complementary', { name: 'Locations' })
    await chooseGameEditorMenuItem(page, 'Locations')
    await expect(btn('New Zone Point')).toBeEnabled()
    const place = async (name: string, x: number) => {
      await page.mouse.click(x, 538, { button: 'right' })
      await action(name)
    }
    await place('Trap', 475)
    await expect(btn('Traps')).toHaveAttribute('aria-pressed', 'true')
    const x = panel.getByRole('spinbutton', { name: 'X', exact: true })
    await expect(x).toBeVisible()
    const first = await x.inputValue()
    await place('Object', 690)
    await btn('Keep editing').click()
    await expect(btn('Traps')).toHaveAttribute('aria-pressed', 'true')
    await expect(x).toHaveValue(first)
    await place('Object', 690)
    await btn('Discard').click()
    await expect(btn('Objects')).toHaveAttribute('aria-pressed', 'true')
    await expect(x).not.toHaveValue(first)
    await btn('Close Locations').click()
    await btn('Discard').click()
    expect(errors).toEqual([])
  })

  test('scene tools keep a panned close-up when a spawn save finishes', async ({ page }) => {
    const { spawns, spawngroups } = preview.state
    const base = spawns.find((s: any) => s.zone === 'befallen')
    const source = { ...base, id: 94001, spawngroup_id: 93001, pathgrid: 0, x: -117, y: -840, z: -66 }
    spawns.push(source)
    spawngroups.push({ id: source.spawngroup_id, name: 'Empty' })
    const { btn, action, errors } = await openSceneTools(page)
    const endpoint = '**/api/v1/sage-edit/spawn_2/' + source.id
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    await page.route(endpoint, async route => {
      const response = await route.fetch()
      await held
      await route.fulfill({ response })
    }, { times: 1 })
    const view = () => page.evaluate(() => {
      const { camera } = (window as any).gameController.CameraController
      return [camera.position.asArray(), camera.rotation.asArray()]
    })
    await chooseGameEditorMenuItem(page, 'Spawns')
    const list = page.getByRole('dialog')
    await list.getByLabel('Spawn Filter', { exact: true }).fill(String(source.id))
    await list.getByRole('button', { name: 'Edit', exact: true }).click()
    // An empty group opens the properties directly, without an encounter.
    const timer = page.getByLabel('Respawn (s)')
    try {
      const write = page.waitForRequest(endpoint)
      await timer.fill(String(source.respawntime + 30))
      await timer.blur()
      await write
      await btn('Spawn actions').click()
      await action('Assign NPC')
      await page.getByRole('complementary', { name: 'Assign NPC' }).waitFor()
      const framed = await view()
      await page.mouse.move(350, 390)
      await page.mouse.down({ button: 'middle' })
      await page.mouse.move(456, 362, { steps: 4 })
      await page.mouse.up({ button: 'middle' })
      const panned = await view()
      expect(panned).not.toEqual(framed)
      const finished = page.waitForResponse(endpoint)
      release()
      const saved = await finished
      expect(saved.ok()).toBe(true)
      await saved.finished()
      await page.evaluate(async () => {
        const scene = (window as any).gameController.currentScene
        const frame = () => new Promise(resolve => scene.onAfterRenderObservable.addOnce(resolve))
        await frame()
        await frame()
      })
      expect(await view()).toEqual(panned)
      await btn('Cancel').click()
      expect(errors).toEqual([])
    } finally {
      release()
    }
  })

  test('scene tools restore the overview, framed selections and Back after a compact close-up', async ({ page }) => {
    const { source, btn, action, errors } = await openSceneTools(page)
    const pose = () => page.evaluate(() => {
      const { CameraController: c } = (window as any).gameController
      return [c.camera.position.asArray(), c.camera.rotation.asArray(),
        c.previousView?.position.asArray(), c.previousView?.rotation.asArray()]
    })
    const open = async (name: string) => {
      await page.evaluate(id => (window as any).gameController.canvas.dispatchEvent(
        new CustomEvent('sage-spawn-tools', { detail: { id, left: 280, top: 160 } })), source.id)
      await action(name)
      await expect(page.getByRole('complementary', { name, exact: true })).toBeVisible()
    }
    await page.evaluate(() => (window as any).gameController.ZoneController.showOverview())
    const overview = await pose()
    await open('Appearance')
    await expect.poll(pose).not.toEqual(overview)
    await btn('Cancel').click()
    await expect.poll(pose).toEqual(overview)
    await page.setViewportSize({ width: 568, height: 320 })
    await page.evaluate(async id => {
      const { SpawnController: actors, currentScene: scene } = (window as any).gameController
      await new Promise(resolve => scene.onAfterRenderObservable.addOnce(resolve))
      actors.focusSpawn(actors.spawns[id].spawnEntry, false)
    }, source.id)
    const framed = await pose()
    for (const name of ['Loot', 'Appearance']) {
      await open(name)
      await expect.poll(() => page.locator('#renderCanvas').evaluate(el => el.clientWidth)).toBeLessThan(568)
      await btn(name === 'Loot' ? 'Close' : 'Cancel').click()
      await expect.poll(pose).toEqual(framed)
    }
    await open('Loot')
    await page.evaluate(() => { (window as any).gameController.CameraController.camera.rotation.y += 0.75 })
    const turned = await pose()
    await btn('Close').click()
    await expect.poll(pose).toEqual(turned)
    expect(errors).toEqual([])
  })

  test('scene tools follow the water line while focusing away from a paused player', async ({ page }) => {
    const { btn, errors } = await openSceneTools(page)
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    const feet = await page.evaluate(() => {
      const { CameraController: c, ZoneController: zone } = (window as any).gameController
      const { x, y, z } = c.camera.position
      zone.metadata.regions = [{ regionType: 1, minVertex: [x - 1, y - 1, z - 1], maxVertex: [x + 1, y + 1, z + 1] }]
      return c.play.player.feet.asArray()
    })
    const view = () => page.evaluate(() => {
      const session = (window as any).gameController.CameraController.play
      return { feet: session.player.feet.asArray(), paused: session.paused, underwater: !!session.fog }
    })
    await expect.poll(view).toEqual({ feet, paused: false, underwater: true })
    await btn('Find in zone').click()
    await page.getByRole('searchbox').fill('acolyte')
    await btn('Focus a necro acolyte').first().click()
    await expect.poll(view).toEqual({ feet, paused: true, underwater: false })
    await btn('Close').click()
    await expect.poll(view).toEqual({ feet, paused: false, underwater: true })
    expect(errors).toEqual([])
  })

  test('scene tools project a growing range onto raised ground beyond the initial radius', async ({ page }) => {
    const { source, target, action, btn, errors } = await openSceneTools(page)
    const ground = await page.evaluate(row => {
      const { SpawnController: actors, ZoneController: zone, currentScene: scene } = (window as any).gameController
      // A low platform under the north edge of a 300-unit ring.
      const x = row.y, z = row.x + 300, y = actors.getSpawnGroundY(actors.spawns[row.id]) + 3
      const Mesh = zone.terrainMeshes.values().next().value.constructor
      const platform = new Mesh('raised-ground', scene)
      platform.setVerticesData('position', [x-5,y,z-5, x+5,y,z-5, x+5,y,z+5, x-5,y,z+5])
      platform.setIndices([0, 1, 2, 0, 2, 3])
      platform.computeWorldMatrix(true)
      zone.terrainMeshes.add(platform)
      return { y, z }
    }, source)
    await target()
    await action('Aggro & assist')
    await expect(page.getByRole('spinbutton', { name: 'Aggro' })).toHaveValue('15')
    await page.getByRole('spinbutton', { name: 'Aggro' }).fill('300')
    await expect.poll(() => page.evaluate(({ y, z }) => {
      const { meshes } = (window as any).gameController.currentScene
      return meshes.some((mesh: any) => mesh.name === 'spawn-footprint' &&
        mesh.getVerticesData('position').some((v: number, i: number, a: Float32Array) =>
          i % 3 === 2 && Math.abs(v - z) < 0.2 && a[i - 1] > y))
    }, ground)).toBe(true)
    await btn('Cancel').click()
    expect(errors).toEqual([])
  })

  test('scene tools keep the replacement and its ring hidden while a Play appearance save finishes', async ({ page }) => {
    const { source, btn, target, action, errors } = await openSceneTools(page)
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    await target('left')
    await target()
    await action('Appearance')
    await btn('Next Face').click()
    const visibility = () => page.evaluate(id => {
      const actors = (window as any).gameController.SpawnController
      return {
        source: actors.spawns[id].rootNode.isEnabled(false),
        ring: actors.targetRing?.isEnabled(false),
        preview: !!actors.spawns[Number.MAX_SAFE_INTEGER]?.rootNode.isEnabled(false),
      }
    }, source.id)
    const previewOnly = { source: false, ring: false, preview: true }
    await expect.poll(visibility).toEqual(previewOnly)
    // Pause publishing after the real swap. A scene redraw or LOD refresh
    // must not bring either the saved actor or its new ring back too soon.
    await page.evaluate(id => {
      const w = window as any
      const actors = w.gameController.SpawnController
      const update = actors.updateSpawn
      actors.updateSpawn = async function (row: any, ...args: any[]) {
        const previous = this.spawns[id]
        const result = await update.call(this, row, ...args)
        if (row.id === id && previous !== this.spawns[id]) {
          actors.updateSpawn = update
          this.setSpawnLOD(50000)
          await new Promise<void>(resolve => { w.releaseAppearance = resolve })
        }
        return result
      }
    }, source.id)
    await btn('Save').click()
    try {
      await page.waitForFunction(() => !!(window as any).releaseAppearance)
      expect(await visibility()).toEqual(previewOnly)
    } finally {
      await page.evaluate(() => (window as any).releaseAppearance?.())
    }
    await expect.poll(visibility).toEqual({ source: true, ring: true, preview: false })
    await btn('Exit Play').click()
    expect(errors).toEqual([])
  })

  test('scene tools restore a model preview, save appearance and draw ranges and roam boxes', async ({ page }) => {
    const { source, npc, target, btn, action, errors } = await openSceneTools(page)
    // The panel accepts upward-facing ground only. Canvas size changes as
    // tools dock, so fixed viewport coordinates can land on a wall.
    const pickFloor = (corner?: { x: number, y: number }) => page.evaluate(({ spawn, corner }) => {
      const { ZoneController: zone, canvas } = (window as any).gameController
      const rect = canvas.getBoundingClientRect()
      for (const ry of [0.7, 0.84, 0.61, 0.91]) {
        for (const rx of [0.44, 0.26, 0.54, 0.33, 0.19, 0.65]) {
          const clientX = Math.round(rect.left + rect.width * rx)
          const clientY = Math.round(rect.top + rect.height * ry)
          if (document.elementFromPoint(clientX, clientY) !== canvas) continue
          const hit = zone.pickZoneSurface({ clientX, clientY }, { objects: true })
          if (!(hit?.getNormal(true, false)?.y >= 0.5)) continue
          const { z: x, x: y } = hit.pickedPoint
          const radius = Math.round(Math.hypot(x - spawn.x, y - spawn.y))
          if (!radius || radius === 15) continue
          if (corner && (Math.abs(corner.x - x) < 1 || Math.abs(corner.y - y) < 1)) continue
          return { clientX, clientY, x, y, radius }
        }
      }
      throw new Error('No distinct visible floor for scene tools')
    }, { spawn: { x: source.x, y: source.y }, corner })
    const number = (name: string) => page.getByRole('spinbutton', { name, exact: true })
    const camera = () => page.evaluate(() => {
      const controller = (window as any).gameController.CameraController
      return [...controller.camera.position.asArray(), ...controller.camera.rotation.asArray()]
    })
    const visual = () => page.evaluate(id => {
      const { SpawnController: actors, currentScene: scene } = (window as any).gameController
      return {
        active: actors.spawns[id].rootNode.isEnabled(),
        face: actors.spawns[id].spawnEntry.face ?? 0,
        draft: actors.spawns[Number.MAX_SAFE_INTEGER]?.spawnEntry.face ?? null,
        paths: scene.meshes.filter((m: any) => m.name === 'spawn-footprint').length,
      }
    }, source.id)
    const initial = await camera()
    const face = npc.face || 0
    await target()
    await action('Appearance')
    await btn('Copy look').click()
    await btn('Hair').click()
    await btn('Hair color 4').click()
    await expect(btn('Hair color 4')).toHaveAttribute('aria-pressed', 'true')
    await btn('Undo change').click()
    await btn('Face').click()
    await expect(page.locator('.sage-portrait img').first()).toBeVisible({ timeout: 12000 })
    await page.getByRole('combobox', { name: 'Race' }).fill('Skeleton')
    await page.getByRole('option', { name: 'Skeleton #60', exact: true }).click()
    await expect(btn('Male')).toBeDisabled()
    await expect(btn('Male')).toHaveCSS('cursor', 'not-allowed')
    await expect(btn('Female')).toBeDisabled()
    await expect(btn('Neutral')).toHaveAttribute('aria-pressed', 'true')
    await btn('Undo change').click()
    await btn('Next Face').click()
    await expect.poll(visual).toMatchObject({ active: false, draft: face + 1 })
    await btn('Undo change').click()
    await expect.poll(visual).toMatchObject({ active: true, draft: null })
    await page.keyboard.press('Control+Shift+z')
    await expect.poll(visual).toMatchObject({ active: false, draft: face + 1 })
    await btn('Show original').click()
    await expect.poll(visual).toMatchObject({ active: true, draft: null })
    const viewport = page.viewportSize()!
    await page.setViewportSize({ width: 390, height: 800 })
    const appearance = page.getByRole('complementary', { name: 'Appearance' })
    await expect.poll(() => appearance.evaluate(panel => {
      const canvas = document.querySelector('#renderCanvas')!
      return canvas.getBoundingClientRect().bottom <= panel.getBoundingClientRect().top &&
        panel.scrollWidth === panel.clientWidth && panel.scrollHeight === panel.clientHeight
    })).toBe(true)
    await page.setViewportSize({ width: 568, height: 320 })
    await expect.poll(() => appearance.locator('header > span').evaluate(title =>
      title.scrollWidth <= title.clientWidth)).toBe(true)
    await page.setViewportSize(viewport)
    await btn('Cancel').click()
    await expect.poll(camera).toEqual(initial)
    expect(npc.face || 0).toBe(face)
    await target()
    await action('Appearance')
    await btn('Next Face').click()
    await btn('Save').click()
    await expect.poll(visual).toMatchObject({ active: true, face: face + 1, draft: null })
    await expect.poll(camera).toEqual(initial)
    await target()
    await action('Aggro & assist')
    await expect.poll(visual).toMatchObject({ paths: 2 })
    const floor = await pickFloor()
    await page.mouse.click(floor.clientX, floor.clientY)
    await expect(number('Aggro')).toHaveValue(String(floor.radius))
    await number('Assist').fill('17')
    await btn('Save').click()
    await expect.poll(visual).toMatchObject({ paths: 0 })
    expect(preview.state.npcTypes.find((n: any) => n.id === npc.id).assistradius).toBe(17)
    await target()
    await action('Spawn settings')
    await action('Roam area')
    await btn('Draw on ground').click()
    const first = await pickFloor()
    await page.mouse.click(first.clientX, first.clientY)
    await expect(btn('Pick opposite corner')).toBeVisible()
    const second = await pickFloor(first)
    await page.mouse.click(second.clientX, second.clientY)
    await expect.poll(visual).toMatchObject({ paths: 1 })
    const border = await page.evaluate(() => {
      const mesh = (window as any).gameController.currentScene.getMeshByName('spawn-footprint')
      const uv = mesh.getVerticesData('uv')
      // Each side has 24 samples with a U/V pair per sample.
      const corners = [0, 1, 2, 3, 4].map(i => uv[i * 24 * 2])
      return { texture: mesh.material.diffuseTexture?.name, pickable: mesh.isPickable, corners }
    })
    expect(border).toMatchObject({ texture: 'roam-band', pickable: false })
    for (let i = 1; i <= 4; i++) {
      const repeats = border.corners[i] - border.corners[i - 1]
      expect(repeats).toBeGreaterThanOrEqual(1)
      expect(repeats).toBeCloseTo(Math.round(repeats))
    }
    const bounds = {
      min_x: Number(await number('Min X').inputValue()),
      max_x: Number(await number('Max X').inputValue()),
      min_y: Number(await number('Min Y').inputValue()),
      max_y: Number(await number('Max Y').inputValue()),
    }
    expect(bounds.min_x).toBeLessThan(bounds.max_x)
    expect(bounds.min_y).toBeLessThan(bounds.max_y)
    await btn('Save').click()
    await expect.poll(visual).toMatchObject({ paths: 0 })
    expect(preview.state.spawngroups.find((g: any) => g.id === source.spawngroup_id)).toMatchObject(bounds)
    expect(errors).toEqual([])
  })

  test('scene tools walk a patrol in Play Mode and return to the unmodified spawn', async ({ page }) => {
    const { source, target, action, btn, errors } = await openSceneTools(page)
    const original = [source.x, source.y, source.z, source.heading]
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    await target()
    await action('Patrol')
    const panel = page.getByRole('complementary', { name: 'Patrol' })
    if (source.pathgrid) {
      await btn('Detach grid').click()
      await page.getByRole('dialog').getByRole('button').last().click()
    }
    for (const [x, y] of [[350, 520], [750, 535]]) {
      await btn('Place waypoint').click()
      await expect(page.getByText('Pick a point on the ground')).toBeVisible()
      await page.mouse.click(x, y)
      await expect(btn('Place waypoint')).toBeEnabled()
    }
    await btn('Walk waypoints').click()
    const state = () => page.evaluate(id => {
      const { SpawnController: actors, CameraController: camera } = (window as any).gameController
      const draft = actors.spawns[Number.MAX_SAFE_INTEGER]
      return { paused: camera.play?.paused, body: actors.spawns[id].rootNode.isEnabled(),
        draft: draft?.rootNode.position.asArray() ?? null, markers: actors.dynamicPlanes.length }
    }, source.id)
    await expect.poll(state).toMatchObject({ paused: true, body: false, markers: 2 })
    await expect.poll(() => page.evaluate(() => {
      const actor = (window as any).gameController.SpawnController.spawns[Number.MAX_SAFE_INTEGER]
      const feet = actor.rootNode.metadata.spawnGroundY
      return actor.rootNode.position.y - feet > 1 &&
        actor.animationGroups.some((g: any) => g.isPlaying && actor.getAnimationBaseName(g) === 'l01')
    })).toBe(true)
    await btn('Pause route').click()
    const start = (await state()).draft
    await page.getByRole('slider', { name: 'Route position' }).press('End')
    await expect.poll(async () => (await state()).draft).not.toEqual(start)
    await btn('Restart route').click()
    await btn('Back').click()
    await expect(panel).toBeVisible()
    await btn('Draw route').click()
    await expect(btn('Move waypoint 1')).toBeVisible()
    await btn('Insert after waypoint 1').click()
    await expect(btn('Select waypoint 3')).toBeVisible()
    await page.getByRole('slider', { name: 'Waypoint pause' }).press('ArrowRight')
    await btn('Preview').click()
    await expect(btn('Pause route')).toBeVisible()
    await btn('Back').click()
    await btn('Undo change').click()
    await btn('Undo change').click()
    await expect(btn('Select waypoint 3')).toHaveCount(0)
    await btn('Back').click()
    await btn('Close').click()
    await expect.poll(state).toEqual({ paused: false, body: true, draft: null, markers: 0 })
    const row = preview.state.spawns.find((s: any) => s.id === source.id)
    expect([row.x, row.y, row.z, row.heading]).toEqual(original)
    expect(row.pathgrid).toBeGreaterThan(0)
    expect(errors).toEqual([])
  })

  async function expectItemTooltip(page: Page, anchor: Locator, name: string, hover = true) {
    if (hover) await anchor.hover()
    const tip = page.locator('#sage-item-tooltip')
    await expect(tip).toBeVisible()
    await expect(tip).toContainText(name)
    await expect(tip.locator('.eq-window-simple')).toBeVisible()
    await expect(tip).toHaveCSS('pointer-events', 'none')
    const viewport = page.viewportSize()!
    const trigger = (await anchor.boundingBox())!
    const box = (await tip.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1)
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1)
    expect(box.x + box.width <= trigger.x || trigger.x + trigger.width <= box.x ||
      box.y + box.height <= trigger.y || trigger.y + trigger.height <= box.y).toBe(true)
    return tip
  }

  async function expectKeyboardPreview(page: Page, name: string, action: Locator) {
    const item = page.getByRole('group', { name, exact: true })
    await action.focus()
    await page.keyboard.press('Shift+Tab')
    await expect(item).toBeFocused()
    const row = page.locator('[data-sage-item-row]').filter({ has: item })
    const tip = await expectItemTooltip(page, row, name, false)
    await expect(item).toHaveAttribute('aria-describedby', 'sage-item-tooltip')
    await page.keyboard.press('Tab')
    await expect(action).toBeFocused()
    await expect(tip).toBeHidden()
    await expect(item).not.toHaveAttribute('aria-describedby')
  }

  test('item tooltips ignore late loot responses, survive failures and keep Play stock editable', async ({ page }) => {
    const row = preview.state.spawns.find((s: any) => s.zone === 'befallen')
    const entry = preview.state.spawnentries.find((e: any) => e.spawngroup_id === row.spawngroup_id)
    const owner = preview.state.npcTypes.find((n: any) => n.id === entry.npc_id)
    Object.assign(owner, { loottable_id: 11, class: 41, merchant_id: 16 })
    preview.state.inventories['loot:11'] = {
      links: [{ lootdrop_id: 9, probability: 100, multiplier: 1 }], drops: [{ id: 9, name: 'Gems' }], stock: [],
      loot: [8001, 8002].map(item_id => ({ item_id, lootdrop_id: 9, chance: 25, item_charges: 1, equip_item: 0, multiplier: 1 })),
    }
    preview.state.inventories['merchant:16'] = {
      stock: [{ slot: 1, item: 8002, probability: 75, level_required: 1 }], links: [], drops: [], loot: [],
    }
    const { btn, target, action, errors } = await openSceneTools(page)
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    await target()
    await action('Loot')
    const ruby = page.getByRole('button', { name: /Preview Ruby/ })
    const emerald = page.getByRole('button', { name: /Preview Emerald/ })
    let release!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    let rubyLookups = 0
    let emeraldLookups = 0
    await page.route('**/api/v1/items?*', async route => {
      if (route.request().url().includes('8001')) {
        rubyLookups++
        if (rubyLookups === 1) await blocked
        else if (rubyLookups === 2) return route.fulfill({ status: 503 })
      } else {
        emeraldLookups++
      }
      await route.continue()
    })
    // Capture the first lookup in the card itself. A network event can fire
    // before the card has had a chance to accept or discard the late result.
    const firstLookup = await page.locator('#sage-item-tooltip').evaluateHandle(el => {
      const card = (el as any).__vue__
      const details = card.details
      const pending: { result?: Promise<{ id: number }> } = {}
      card.details = (...args: unknown[]) => {
        card.details = details
        pending.result = details(...args)
        return pending.result
      }
      return pending
    })
    await ruby.hover()
    await expect.poll(() => rubyLookups).toBe(1)
    const tip = await expectItemTooltip(page, emerald, 'Preview Emerald')
    release()
    const lateId = await firstLookup.evaluate(async ({ result }) => {
      const item = await result
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      return item?.id
    })
    await firstLookup.dispose()
    expect(lateId).toBe(8001)
    await expect(tip).toBeVisible()
    await expect(tip).toContainText('Preview Emerald')
    await ruby.hover()
    await expect.poll(() => rubyLookups).toBe(2)
    await expect(tip).toBeHidden()
    await expectItemTooltip(page, emerald, 'Preview Emerald')
    expect(emeraldLookups).toBe(1)
    await emerald.click()
    await expect(tip).toBeHidden()
    await expect(btn('Replace item')).toBeVisible()
    await btn('Cancel').click()
    await page.getByRole('complementary', { name: 'Loot' }).getByRole('button', { name: 'Close' }).click()
    await target()
    await action('Merchant stock')
    await expectItemTooltip(page, emerald, 'Preview Emerald')
    await emerald.click()
    await expectItemTooltip(page, page.locator('.scene-item').filter({ hasText: 'Preview Emerald' }), 'Preview Emerald')
    await expectKeyboardPreview(page, 'Preview Emerald', btn('Replace item'))
    await btn('Replace item').click()
    await expect(tip).toBeHidden()
    const find = page.getByRole('combobox', { name: 'Find item by name or ID' })
    preview.state.items.push(...Array.from({ length: 20 }, (_, i) => ({
      id: 8100 + i, name: 'Sample Ring ' + (i + 10), idfile: 'IT63',
    })))
    await find.fill('Sample Ring')
    const options = page.getByRole('option')
    await expect(options).toHaveCount(20)
    // Keep the pointer over the list while keyboard navigation scrolls it.
    await options.nth(2).hover()
    await find.press('End')
    await expectItemTooltip(page, options.last(), 'Sample Ring 29', false)
    await find.press('Home')
    await expectItemTooltip(page, options.first(), 'Sample Ring 10', false)
    await find.press('Escape')
    await expect(tip).toBeHidden()
    await find.fill('Preview Ruby')
    const option = page.getByRole('option', { name: /Preview Ruby/ })
    await expect(option).toBeVisible()
    await find.press('ArrowDown')
    await expectItemTooltip(page, option, 'Preview Ruby', false)
    await find.press('Enter')
    await expect(tip).toBeHidden()
    await expect(btn('Undo replacement')).toBeVisible()
    await btn('Cancel').click()
    await page.getByRole('complementary', { name: 'Merchant stock' }).getByRole('button', { name: 'Close' }).click()
    await expect(btn('Exit Play')).toBeVisible()
    expect(errors).toEqual([])
  })

  // Include the columns Spire uses to distinguish full records from list summaries.
  function itemStatDefaults() {
    const zeros = 'ac hp mana light reclevel reqlevel endur haste purity damage backstabdmg delay range ' +
      'astr asta aint awis aagi adex acha heroic_str heroic_sta heroic_int heroic_wis heroic_agi heroic_dex heroic_cha ' +
      'mr fr cr dr pr svcorruption heroic_mr heroic_fr heroic_cr heroic_dr heroic_pr heroic_svcorrup ' +
      'accuracy attack avoidance clairvoyance combateffects dsmitigation damageshield dotshielding enduranceregen healamt ' +
      'regen manaregen shielding spelldmg spellshield strikethrough stunresist'
    return Object.fromEntries(zeros.split(' ').map(field => [field, 0]))
  }

  test('item tooltips follow ground-item results and selected records without interrupting edits', async ({ page }) => {
    Object.assign(preview.state.items.find((item: any) => item.id === 8002),
      itemStatDefaults(), {
        ac: 17, mana: 60, hp: 120, heroic_str: 3, astr: 15, weight: 12, size: 1, magic: 1, classes: 65535, races: 65535,
        aagi: 15, adex: 15, asta: 21, acha: 12, aint: 12, awis: 12, mr: 25, fr: 20, pr: 20, dr: 20, cr: 20,
        attack: 22, avoidance: 5, accuracy: 5, shielding: 3, spellshield: 4, strikethrough: 3, stunresist: 3,
        healamt: 5, dsmitigation: 5, damageshield: 5, dotshielding: 5, regen: 2, manaregen: 2, spelldmg: 1,
        worneffect: 346, proceffect: 22, itemtype: 10, icon: 675, idfile: 'IT64',
      })
    await page.route('**/api/v1/spells_new/346', route => route.fulfill({
      json: { id: 346, name: 'Ward of the Emerald', new_icon: 12, targettype: 5 },
    }))
    await page.route('**/api/v1/spells_new/22', route => route.fulfill({ status: 404 }))
    const zone = preview.state.zoneData.find((z: any) => z.short_name === 'befallen')
    preview.state.groundSpawns.push({
      id: 6701, zoneid: zone.zoneidnumber, item: 8002, name: 'IT64_ACTORDEF', version: -1,
      min_x: -126, max_x: -126, min_y: -840, max_y: -840, max_z: -70, max_allowed: 1,
      respawn_timer: 100, heading: 0, min_expansion: -1, max_expansion: -1, fix_z: 0,
    })
    const errors = await openBefallen(page)
    await page.keyboard.press('Control+k')
    const finder = page.getByRole('complementary', { name: 'Find in zone' })
    await finder.getByRole('searchbox').fill('emerald')
    const result = finder.getByRole('button', { name: /^Preview Emerald/ })
    const tip = await expectItemTooltip(page, result, 'Preview Emerald')
    await expect(tip.locator('.item-bg')).toContainText('Ward of the Emerald')
    await expect(tip).toContainText('Strength')
    await expect(tip).toContainText('+3')
    await expect(tip).not.toContainText('NaN')
    const desktop = page.viewportSize()!
    // The finder is a native aside. In a stacked layout the result can
    // clear the card while the search field and filters are still covered.
    await page.setViewportSize({ width: 820, height: 1024 })
    await result.hover()
    await expectItemTooltip(page, finder, 'Preview Emerald', false)
    // A long list of bonuses used to force a mostly empty three-column
    // card down to half size, even with room to rebalance the columns.
    for (const [width, height, minimum] of [[320, 568, 0.8], [568, 320, 0.62]]) {
      await page.setViewportSize({ width, height })
      await expectItemTooltip(page, result, 'Preview Emerald')
      await expect(tip.locator('.item-bg')).toContainText('Ward of the Emerald')
      await expect(tip.getByText('Damage Shield Mitigation', { exact: true })).toBeVisible()
      await expect.poll(() => tip.evaluate(el => el.getBoundingClientRect().width / (el as HTMLElement).offsetWidth))
        .toBeGreaterThan(minimum)
    }
    await page.setViewportSize(desktop)
    await result.click()
    const panel = page.getByRole('complementary', { name: 'Ground Items' })
    const list = panel.getByRole('combobox', { name: /Ground Items/ })
    await expect(list).toHaveValue(/Preview Emerald/)
    await expect(tip).toBeHidden()
    await list.click()
    const option = page.getByRole('option', { name: /Preview Emerald/ })
    await expectItemTooltip(page, option, 'Preview Emerald')
    await option.click()
    const item = panel.getByRole('combobox', { name: 'Item', exact: true })
    await item.focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(item).toBeFocused()
    await expectItemTooltip(page, item, 'Preview Emerald', false)
    await expect(item).toHaveAttribute('aria-describedby', 'sage-item-tooltip')
    await page.keyboard.press('Tab')
    await expect(tip).toBeHidden()
    await expectItemTooltip(page, item, 'Preview Emerald')
    await item.fill('ruby')
    const ruby = page.getByRole('option', { name: /Preview Ruby/ })
    await expectItemTooltip(page, ruby, 'Preview Ruby')
    await ruby.click()
    await expect(item).toHaveValue(/Preview Ruby/)
    await expectItemTooltip(page, item, 'Preview Ruby')
    expect(preview.state.groundSpawns.find((row: any) => row.id === 6701).item).toBe(8002)
    await page.mouse.move(10, 30)
    await expect(tip).toBeHidden()
    expect(errors).toEqual([])
  })

  test('scene tools identify missing loot drops and keep new items out of broken links', async ({ page }) => {
    const row = preview.state.spawns.find((s: any) => s.zone === 'befallen')
    const entry = preview.state.spawnentries.find((e: any) => e.spawngroup_id === row.spawngroup_id)
    const owner = preview.state.npcTypes.find((n: any) => n.id === entry.npc_id)
    owner.loottable_id = 11
    const links = [2885, 2886].map(lootdrop_id => ({ lootdrop_id, probability: 100, multiplier: 1 }))
    preview.state.inventories['loot:11'] = { links, drops: [{ id: 2885, name: 'Gems' }], stock: [], loot: [] }
    const { btn, target, action, errors } = await openSceneTools(page)
    await target()
    await action('Loot')
    const drop = page.getByRole('combobox', { name: /^Loot drop/ })
    await drop.click()
    await expect(page.getByRole('option', { name: /2886/ })).toBeDisabled()
    await page.getByRole('option', { name: /Gems/ }).click()
    await btn('Add item').click()
    await page.getByRole('combobox', { name: 'Find item by name or ID' }).fill('8001')
    await page.getByRole('option', { name: /Preview Ruby/ }).click()
    await expect(drop).toContainText('Gems')
    await drop.click()
    await expect(page.getByRole('option', { name: /2886/ })).toHaveCount(0)
    await page.getByRole('option', { name: 'New loot drop' }).click()
    await btn('Add').click()
    await expect(page.getByRole('button', { name: /Preview Ruby/ })).toBeVisible()
    const saved = preview.state.inventories['loot:' + owner.loottable_id]
    expect(saved.links.filter((link: any) => link.lootdrop_id === 2886)).toHaveLength(1)
    expect(saved.loot[0].lootdrop_id).toBeGreaterThan(2886)
    expect(saved.drops.map((d: any) => d.id)).toContain(saved.loot[0].lootdrop_id)
    await drop.click()
    await page.getByRole('option', { name: /Gems/ }).click()
    // The exiting listbox must not swallow Escape after selection.
    await page.keyboard.press('Escape')
    await expect(btn('Add item')).toBeHidden()
    expect(errors).toEqual([])
  })

  test('scene tools preserve unusual loot rolls when only charges change', async ({ page }) => {
    const row = preview.state.spawns.find((s: any) => s.zone === 'befallen')
    const entry = preview.state.spawnentries.find((e: any) => e.spawngroup_id === row.spawngroup_id)
    const owner = preview.state.npcTypes.find((n: any) => n.id === entry.npc_id)
    owner.loottable_id = 11
    preview.state.inventories['loot:11'] = {
      links: [{ lootdrop_id: 9, probability: 100, multiplier: 1 }], drops: [{ id: 9, name: 'Gems' }], stock: [],
      loot: [{ item_id: 8001, lootdrop_id: 9, chance: 112.5, item_charges: 1, equip_item: 0, multiplier: 0 }],
    }
    const { btn, target, action, errors } = await openSceneTools(page)
    const number = (name: RegExp) => page.getByRole('spinbutton', { name })
    const ruby = page.getByRole('button', { name: /Preview Ruby/ })
    await target()
    await action('Loot')
    await ruby.click()
    await number(/Charges/).fill('7')
    await expect(btn('Save')).toBeEnabled()
    await number(/Chance/).fill('105')
    await expect(btn('Save')).toBeDisabled()
    await number(/Chance/).fill('112.5')
    await btn('Save').click()
    await ruby.click()
    await expect(number(/Chance/)).toHaveValue('112.5')
    await expect(number(/Multiplier/)).toHaveValue('0')
    await expect(number(/Charges/)).toHaveValue('7')
    expect(errors).toEqual([])
  })

  test('scene tools keep loot private, handle concurrent edits and manage merchant stock', async ({ page }) => {
    const row = preview.state.spawns.find((s: any) => s.zone === 'befallen')
    const entry = preview.state.spawnentries.find((e: any) => e.spawngroup_id === row.spawngroup_id)
    const owner = preview.state.npcTypes.find((n: any) => n.id === entry.npc_id)
    const other = preview.state.npcTypes.find((n: any) => n.id !== owner.id)
    Object.assign(owner, { loottable_id: 11, class: 41 })
    other.loottable_id = 11
    const original = preview.state.inventories['loot:11'] = {
      revision: 'initial', links: [{ lootdrop_id: 9, probability: 50, multiplier: 1 }],
      drops: [{ id: 9, name: 'Gems' }], stock: [],
      loot: [{ item_id: 8001, lootdrop_id: 9, chance: 25, item_charges: 1, equip_item: 0, multiplier: 1 }],
    }
    const { btn, target, action, errors } = await openSceneTools(page)
    const number = (name: string) => page.getByRole('spinbutton', { name, exact: true })
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    await target()
    await action('Loot')
    const ruby = page.getByRole('button', { name: /Preview Ruby/ })
    const findItem = page.getByRole('combobox', { name: 'Find item by name or ID' })
    await btn('Add item').click()
    await findItem.fill('8001')
    await page.getByRole('option', { name: /Preview Ruby/ }).click()
    await number('Chance (%)').fill('33')
    await expect(page.getByRole('button', { name: 'Exit Play', includeHidden: true })).toHaveCount(0)
    const drop = page.getByRole('combobox', { name: /^Loot drop/ })
    await drop.click()
    await page.getByRole('option', { name: /Gems/ }).click()
    await expect(btn('Add')).toBeDisabled()
    await expect(page.getByRole('alert')).toContainText('Item already in this drop')
    await drop.click()
    await page.getByRole('option', { name: 'New loot drop' }).click()
    await expect(btn('Add')).toBeEnabled()
    await expect(number('Chance (%)')).toHaveValue('33')
    await btn('Cancel').click()
    await ruby.click()
    await expect(btn('This NPC')).toHaveAttribute('aria-pressed', 'true')
    await number('Chance (%)').fill('16.25')
    original.revision = 'outside-change'
    await btn('Save').click()
    await expect(page.getByRole('alert')).toContainText('Record changed')
    await btn('Reload').click()
    await ruby.click()
    await number('Chance (%)').fill('16.25')
    await btn('Save').click()
    await expect(ruby).toContainText('16.25%')
    expect(owner.loottable_id).not.toBe(other.loottable_id)
    expect(original.loot[0].chance).toBe(25)
    await ruby.click()
    const emerald = page.getByRole('button', { name: /Preview Emerald/ })
    await btn('Replace item').click()
    await findItem.fill('8002')
    await page.getByRole('option', { name: /Preview Emerald/ }).click()
    await btn('Undo replacement').click()
    await expect(btn('Save')).toBeDisabled()
    await btn('Replace item').click()
    await findItem.fill('8002')
    await page.getByRole('option', { name: /Preview Emerald/ }).click()
    await btn('Replace').click()
    await expect(emerald).toContainText('16.25%')
    expect(original.loot[0].item_id).toBe(8001)
    await emerald.click()
    await btn('Remove item').click()
    await btn('Cancel').click()
    await btn('Remove item').click()
    await btn('Remove').click()
    await expect(btn('Add first drop')).toBeVisible()
    await page.getByRole('complementary', { name: 'Loot' }).getByRole('button', { name: 'Close' }).click()
    await target()
    await action('Merchant stock')
    await btn('Add item').click()
    await page.getByRole('combobox', { name: 'Find item by name or ID' }).fill('8002')
    await page.getByRole('option', { name: /Preview Emerald/ }).click()
    await number('Min level').fill('15')
    await btn('Add').click()
    await page.getByRole('button', { name: /Preview Emerald/ }).click()
    await expect(number('Min level')).toHaveValue('15')
    await number('Stock chance (%)').fill('110')
    await expect(btn('Save')).toBeDisabled()
    await number('Stock chance (%)').fill('75')
    await btn('Save').click()
    await emerald.click()
    await btn('Replace item').click()
    await findItem.fill('8001')
    await page.getByRole('option', { name: /Preview Ruby/ }).click()
    await btn('Replace').click()
    await expect(ruby).toContainText('Slot 1')
    await btn('Add item').click()
    await findItem.fill('Preview')
    await expect(page.getByRole('option', { name: /Preview Emerald/ })).toBeVisible()
    await expect(page.getByRole('option', { name: /Preview Ruby/ })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await btn('Cancel').click()
    await page.getByRole('complementary', { name: 'Merchant stock' }).getByRole('button', { name: 'Close' }).click()
    expect(preview.state.inventories['merchant:' + owner.merchant_id].stock).toMatchObject([
      { item: 8001, slot: 1, level_required: 15, probability: 75 },
    ])
    await expect.poll(() => page.evaluate(() => (window as any).gameController.CameraController.play.paused)).toBe(false)
    expect(errors).toEqual([])
  })

  test('scene tools find placed content, frame remote targets and create from the Play toolbar', async ({ page }) => {
    const { source, btn, action, errors } = await openSceneTools(page)
    const zone = preview.state.zoneData.find((z: any) => z.short_name === 'befallen')
    preview.state.groundSpawns.push({
      id: 6701, zoneid: zone.zoneidnumber, item: 8002, name: 'IT64_ACTORDEF', version: -1,
      min_x: -126, max_x: -126, min_y: -840, max_y: -840, max_z: -70, max_allowed: 1,
      respawn_timer: 100, heading: 0, min_expansion: -1, max_expansion: -1, fix_z: 0,
    })
    const panel = page.getByRole('complementary', { name: 'Find in zone' })
    const find = panel.getByRole('searchbox')
    await btn('Find in zone').click()
    await find.fill('emerald')
    const pin = page.locator('.scene-pins button:visible')
    await expect(pin).toHaveCount(1)
    await pin.click()
    const drawer = page.getByRole('complementary', { name: 'Ground Items' })
    await expect(drawer.getByRole('combobox', { name: /Ground Items/ })).toHaveValue(/6701/)
    await btn('Close Ground Items').click()
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    const state = () => page.evaluate(() => {
      const c = (window as any).gameController.CameraController
      return { facing: c.camera.rotation.y, feet: c.play?.player.feet.asArray(), paused: c.play?.paused }
    })
    const initial = await state()
    await page.keyboard.press('Control+k')
    await find.fill('acolyte')
    await btn('Focus a necro acolyte').first().click()
    expect((await state()).paused).toBe(true)
    await panel.getByRole('button', { name: /^a necro acolyte/ }).first().click()
    await expect(page.getByRole('menuitem', { name: 'Appearance' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect.poll(state).toEqual(initial)
    await expect(page.getByRole('group', { name: 'Target', exact: true })).toContainText('a necro acolyte')
    await page.keyboard.press('Control+d')
    await expect(page.getByRole('complementary', { name: 'Duplicate spawn' })).toBeVisible()
    await btn('Cancel').click()
    await btn('Place content').click()
    await action('Door')
    await expect.poll(() => page.evaluate(() => (window as any).gameController.ZoneController.pickingRaycast)).toBe(true)
    await page.mouse.click(735, 585)
    await expect(btn('Add door here')).toBeVisible()
    const doorCount = preview.state.doors.length
    const ghost = () => page.evaluate(() => {
      const mesh = (window as any).gameController.currentScene.getMeshByName('door-preview')
      return mesh && { rotation: mesh.rotation.y, pickable: mesh.isPickable, solid: mesh.checkCollisions }
    })
    await page.getByRole('combobox', { name: 'Select Door' }).fill('door1')
    await page.getByRole('option', { name: /\bdoor1$/i }).first().click()
    await expect.poll(ghost).toMatchObject({ pickable: false, solid: false })
    const initialDoor = await ghost()
    const heading = page.getByRole('spinbutton', { name: 'Heading', exact: true })
    await heading.fill('48')
    await heading.press('Enter')
    await expect.poll(ghost).not.toEqual(initialDoor)
    expect(preview.state.doors).toHaveLength(doorCount)
    await btn('Add door here').click()
    await expect.poll(() => preview.state.doors.length).toBe(doorCount + 1)
    const door = preview.state.doors.at(-1)
    expect(door.heading).toBe(48)
    await expect.poll(ghost).toBeNull()
    await btn('Close Doors').click()
    await expect.poll(state).toEqual(initial)
    await expect.poll(() => page.evaluate(id => {
      const { CameraController, ZoneController } = (window as any).gameController
      const mesh = ZoneController.doorNode.getChildren().find((m: any) => m.dataReference?.id === id)
      return CameraController.play.player.world.doors.leaves.has(mesh)
    }, door.id)).toBe(true)
    expect(preview.state.spawns.find((s: any) => s.id === source.id).heading).toBe(53)
    expect(errors).toEqual([])
  })

  test('scene tools find unassigned points and preview a shared group before assigning its first NPC', async ({ page }) => {
    const { spawns, spawngroups, spawnentries } = preview.state
    const base = spawns.find((s: any) => s.zone === 'befallen')
    const group = 93001
    spawngroups.push({ id: group, name: 'Empty' }, { id: group + 1, name: 'Broken' })
    spawnentries.push({ ...spawnentries[0], spawngroup_id: group + 1, npc_id: 98877 })
    for (const [index, id] of [group, group, group + 1, group + 2].entries()) {
      spawns.push({ ...base, id: 94001 + index, spawngroup_id: id, pathgrid: 0,
        x: -117, y: -840 + index * 5, z: -66, heading: 0 })
    }
    // The real API omits empty relationships.
    await page.route('**/api/v1/spawn_2s?*', async route => {
      const response = await route.fetch()
      const rows = await response.json()
      for (const row of rows) if (!row.spawnentries?.length) delete row.spawnentries
      await route.fulfill({ response, json: rows })
    })
    const { errors, npc, btn, action } = await openSceneTools(page)
    const finder = page.getByRole('complementary', { name: 'Find in zone' })
    const select = async (id: number) => {
      await page.keyboard.press('Control+k')
      await btn('Unassigned spawns').click()
      await finder.getByRole('searchbox').fill(String(id))
      await finder.locator('.scene-found button:first-child').click()
    }
    await select(94004)
    await expect(page.getByRole('menu', { name: 'Missing group #93003' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Assign NPC' })).toHaveCount(0)
    await action('Move & turn')
    await page.getByRole('spinbutton', { name: 'Facing' }).fill('93')
    await expect(btn('Save')).toBeEnabled()
    await btn('Cancel').click()
    expect(spawns.find((s: any) => s.id === 94004).heading).toBe(0)
    await select(98877)
    await action('Repair entries')
    await expect(page.getByRole('dialog')).toContainText('NPC #98877')
    await page.keyboard.press('Escape')
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    const models = () => page.evaluate(() => {
      const gc = (window as any).gameController
      const rows = gc.SpawnController.spawns
      return { paused: gc.CameraController.play?.paused, draft: rows[Number.MAX_SAFE_INTEGER]?.spawnEntry.npcTypeId,
        assigned: [94001, 94002].map(id => rows[id]?.spawnEntry.npcTypeId ?? null) }
    })
    await select(94001)
    await action('Assign NPC')
    const pick = async () => {
      await page.getByRole('combobox', { name: 'NPC name or ID' }).fill(String(npc.id))
      await page.getByRole('option', { name: /a necro acolyte/ }).click()
      await expect.poll(models).toMatchObject({ paused: true, draft: npc.id, assigned: [null, null] })
      await expect(page.getByRole('complementary', { name: 'Assign NPC' })).toContainText('2 spawns')
      await expect(btn('Assign to entire group')).toBeEnabled()
      const placement = await page.evaluate(() => {
        const { SpawnController: actors, currentScene: scene } = (window as any).gameController
        const actor = actors.spawns[Number.MAX_SAFE_INTEGER]
        const floor = actors.getSpawnGroundY(actor)
        const ring = scene.getMeshByName('placement-guide').position
        const screen = ring.constructor.TransformCoordinates(ring, scene.getTransformMatrix())
        return { floor, height: ring.y - floor, visible: Math.abs(screen.y) < 1, target: actors.targetRing?.isEnabled() }
      })
      expect(placement.floor).toBeLessThan(-68)
      expect(placement.height).toBeCloseTo(0.12, 2)
      expect(placement.visible).toBe(true)
      expect(placement.target).toBeFalsy()
    }
    await pick()
    await btn('Cancel').click()
    await expect.poll(models).toEqual({ paused: false, assigned: [null, null] })
    expect(preview.state.spawnentries.some((e: any) => e.spawngroup_id === group)).toBe(false)
    await btn('Target actions').click()
    await action('Assign NPC')
    await pick()
    await btn('Assign to entire group').click()
    await expect.poll(models).toEqual({ paused: false, assigned: [npc.id, npc.id] })
    expect(preview.state.spawnentries.filter((e: any) => e.spawngroup_id === group))
      .toMatchObject([{ chance: 100, npc_id: npc.id }])
    expect(preview.state.spawns.find((s: any) => s.id === 94001).z).toBe(-66)
    await expect(page.getByRole('group', { name: 'Target', exact: true })).toContainText('a necro acolyte')
    expect(errors).toEqual([])
  })

  test('scene tools search by displayed name and repeat placement with independent groups in Play Mode', async ({ page }) => {
    const { errors, npc, btn, action } = await openSceneTools(page)
    const before = preview.state.spawns.length
    const groups = preview.state.spawngroups.length
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    await page.mouse.click(815, 540, { button: 'right' })
    await action('Place NPC')
    const search = page.getByRole('combobox', { name: 'NPC name or ID' })
    await search.fill('a necro acolyte')
    const slow = await delayGroupPreview(page)
    await page.getByRole('option', { name: new RegExp('a necro acolyte.*#' + npc.id) }).click()
    await expect(search).toHaveValue('a necro acolyte #' + npc.id)
    await slow.started()
    const loading = page.getByRole('progressbar', { name: 'Loading model' })
    await expect(btn('Place')).toBeDisabled()
    const size = page.viewportSize()!
    for (const [width, height] of [[390, 800], [480, 401], [480, 400], [568, 320], [812, 375]]) {
      await page.setViewportSize({ width, height })
      await expect(page.getByLabel('Compass', { exact: true })).toBeHidden()
      await expect(loading).toBeInViewport()
      await expect.poll(() => page.evaluate(() => {
        const canvas = document.querySelector('#renderCanvas')!.getBoundingClientRect()
        const panel = document.querySelector('.sage-tool')!.getBoundingClientRect()
        const actions = document.querySelector('.sage-tool .scene-actions')!.getBoundingClientRect()
        return canvas.height > 0 && canvas.width > 0 && actions.bottom <= innerHeight &&
          (innerWidth >= 480 && innerWidth / innerHeight >= 1.2
            ? canvas.right <= panel.left + 1 : canvas.bottom <= panel.top + 1)
      })).toBe(true)
    }
    await page.setViewportSize(size)
    await slow.release()
    await expect(loading).toHaveCount(0)
    await page.getByRole('checkbox', { name: 'Repeat' }).check()
    await btn('Place').click()
    await expect.poll(() => preview.state.spawns.length).toBe(before + 1)
    await expect(page.getByRole('checkbox', { name: 'Repeat' })).toBeEnabled()
    await expect(loading).toHaveCount(0)
    await expect(btn('Place')).toBeDisabled()
    await page.mouse.click(385, 540)
    await btn('Face me').click()
    await btn('Place').click()
    await expect.poll(() => preview.state.spawns.length).toBe(before + 2)
    await btn('Cancel').click()
    const copies = preview.state.spawns.slice(before)
    await expect(page.getByLabel('Compass', { exact: true })).toBeVisible()
    expect(copies[0].spawngroup_id).not.toBe(copies[1].spawngroup_id)
    expect(preview.state.spawngroups).toHaveLength(groups + 2)
    for (const copy of copies) {
      const entries = preview.state.spawnentries.filter((e: any) => e.spawngroup_id === copy.spawngroup_id)
      expect(entries).toMatchObject([{ npc_id: npc.id, chance: 100 }])
    }
    await expect.poll(() => page.evaluate(() => {
      const { CameraController: camera, SpawnController: actors } = (window as any).gameController
      return { paused: camera.play.paused, preview: !!actors.spawns[Number.MAX_SAFE_INTEGER] }
    })).toEqual({ paused: false, preview: false })
    expect(errors).toEqual([])
  })

  test('scene tools name a new NPC from a template and repeat only its placement', async ({ page }) => {
    const { errors, npc, btn, action } = await openSceneTools(page)
    const count = preview.state.npcTypes.length
    const before = preview.state.spawns.length
    const source = { ...npc }
    await page.mouse.click(815, 540, { button: 'right' })
    await action('Place NPC')
    await btn('New from template').click()
    await page.getByRole('combobox', { name: 'NPC template' }).fill(String(npc.id))
    await page.getByRole('option', { name: new RegExp('#' + npc.id) }).click()
    const name = page.getByRole('textbox', { name: 'New NPC name' })
    await name.fill('    ')
    await expect(btn('Create & place')).toBeDisabled()
    await name.fill('Temple   Warden')
    await expect.poll(() => page.evaluate(() =>
      (window as any).gameController.SpawnController.spawns[Number.MAX_SAFE_INTEGER]?.nameplateMesh?.metadata.textLines[0]
    )).toBe('Temple Warden')
    expect(preview.state.npcTypes).toHaveLength(count)
    await page.getByRole('checkbox', { name: 'Repeat' }).check()
    await btn('Create & place').click()
    await expect(btn('Existing NPC')).toHaveAttribute('aria-pressed', 'true')
    const created = preview.state.npcTypes[count]
    expect(created).toMatchObject({ name: 'Temple_Warden', level: npc.level, race: npc.race })
    expect(created.id).not.toBe(npc.id)
    await expect(page.getByRole('combobox', { name: 'NPC name or ID' })).toHaveValue('Temple Warden #' + created.id)
    await page.mouse.click(385, 540)
    await btn('Place').click()
    await expect.poll(() => preview.state.spawns.length).toBe(before + 2)
    await btn('Cancel').click()
    for (const row of preview.state.spawns.slice(before)) {
      expect(preview.state.spawnentries.find((e: any) => e.spawngroup_id === row.spawngroup_id)?.npc_id).toBe(created.id)
    }
    expect(preview.state.npcTypes).toHaveLength(count + 1)
    expect(preview.state.npcTypes.find((n: any) => n.id === npc.id)).toEqual(source)
    expect(errors).toEqual([])
  })

  test('Play Mode walks, collides, jumps, switches cameras and restores the editor', async ({ page }) => {
    const errors = await openBefallen(page)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await page.evaluate(() => {
      const { camera } = (window as any).gameController.CameraController
      camera.position.set(-77, 5.1, -45)
      camera.rotation.set(0, 0, 0)
    })
    const state = () => page.evaluate(() => {
      const { CameraController: c, currentScene, SpawnController } = (window as any).gameController
      const p = c.play?.player
      return {
        position: c.camera.position.asArray(), rotation: c.camera.rotation.asArray(), near: c.camera.minZ,
        x: p?.feet.x, z: p?.feet.z, grounded: p?.grounded, running: p?.running,
        human: c.play?.avatar?.ready && c.play.avatar.root.getChildMeshes()
          .some((mesh: any) => mesh.skeleton && !mesh.isPickable),
        spawns: Object.keys(SpawnController.spawns).length, skeletons: currentScene.skeletons.length,
        groups: currentScene.animationGroups.length, meshes: currentScene.meshes.length,
      }
    })
    const before = await state()
    await button('Play').click()
    await expect(button('Exit Play')).toBeVisible()
    await expect.poll(state).toMatchObject({ x: -77, z: -45, grounded: true })
    await page.keyboard.down('Shift')
    await page.keyboard.down('d')
    await expect.poll(async () => (await state()).x).toBeGreaterThan(-72)
    await expect.poll(state).toMatchObject({ running: true })
    await page.keyboard.up('d')
    await page.keyboard.up('Shift')
    expect((await state()).x).toBeLessThan(-70)
    await page.keyboard.press('r')
    await page.keyboard.press('Space')
    await expect.poll(state, { intervals: [30] }).toMatchObject({ grounded: false })
    await expect.poll(state).toMatchObject({ grounded: true, x: -77 })
    await page.keyboard.down('w')
    await expect.poll(async () => (await state()).z).toBeGreaterThan(-40)
    await page.keyboard.up('w')
    if (fs.existsSync(path.join(clientFixture, 'eqsage', 'models', 'hum.glb'))) {
      await expect.poll(state, { timeout: 65000 }).toMatchObject({ human: true, spawns: before.spawns })
      const player = await page.evaluate(() => {
        const { avatar, player } = (window as any).gameController.CameraController.play
        return {
          heading: avatar.root.rotation.y,
          height: avatar.root.getChildren()[0].position.y,
          grounded: player.grounded,
        }
      })
      expect(player.heading).toBeCloseTo(Math.PI / 2)
      expect(player.height).toBeGreaterThan(2)
      expect(player.grounded).toBe(true)
      await page.mouse.move(450, 330)
      await page.mouse.wheel(0, -500)
      await expect.poll(async () => (await state()).position[1]).toBeCloseTo(5.1, 1)
      await button('Switch camera').click()
      await expect.poll(async () => (await state()).position[1]).toBeGreaterThan(6)
    }
    await page.keyboard.press('Escape')
    await expect(button('Play')).toBeVisible()
    await expect.poll(state).toEqual(before)
    expect(errors).toEqual([])
  })

  test('keeps a door without a client model editable from the Play Mode finder', async ({ page }) => {
    const door = preview.state.doors.find((row: any) => row.zone === 'befallen')
    Object.assign(door, { name: 'NOASSET503', opentype: 58, keyitem: 8001, lockpick: 25 })
    Object.assign(preview.state.items[0], { name: 'Charred Bone Key' })
    const original = { ...door }
    const errors = await openBefallen(page)
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    await expect.poll(() => page.evaluate(() => (window as any).__spireSageDoorStats.missingModels))
      .toContain('noasset503')
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    const player = () => page.evaluate(() => {
      const { play } = (window as any).gameController.CameraController
      return { feet: play?.player.feet.asArray(), paused: play?.paused }
    })
    const initial = await player()
    await page.keyboard.press('Control+k')
    const finder = page.getByRole('complementary', { name: 'Find in zone' })
    await finder.getByRole('searchbox').fill(String(door.id))
    await btn('Focus NOASSET503').click()
    await finder.getByRole('button', { name: /^NOASSET503/ }).click()
    const panel = page.getByRole('complementary', { name: 'Doors' })
    await expect(panel.getByRole('combobox', { name: /Placed Doors/ })).toHaveValue(/NOASSET503/)
    await expect(btn('Move [R]')).toBeEnabled()
    const sizes = await page.evaluate(() => {
      const { currentScene: scene, canvas } = (window as any).gameController
      const marker = scene.getMeshByName('location-door')
      const camera = scene.activeCamera
      const V = marker.position.constructor
      return [4, 32].map(distance => {
        camera.position.copyFrom(marker.position).z -= distance
        camera.setTarget(marker.position)
        scene.render()
        const viewport = camera.viewport.toGlobal(canvas.clientWidth, canvas.clientHeight)
        const ys = marker.getBoundingInfo().boundingBox.vectors.map((p: any) =>
          V.Project(p, marker.getWorldMatrix(), scene.getTransformMatrix(), viewport).y)
        return Math.max(...ys) - Math.min(...ys)
      })
    })
    for (const height of sizes) {
      expect(height).toBeLessThanOrEqual(44)
      expect(height).toBeGreaterThanOrEqual(24)
    }
    await btn('Door key').click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('Charred Bone Key')
    await btn('Remove key').click()
    await expect(dialog).toContainText('No key required')
    await btn('Cancel').click()
    await expect(panel).toBeVisible()
    expect((await player()).paused).toBe(true)
    await btn('Close Doors').click()
    await expect.poll(player).toEqual(initial)
    await expect.poll(() => page.evaluate(() => {
      const scene = (window as any).gameController.currentScene
      return [...scene.meshes, ...scene.materials, ...scene.textures].filter(m => m.name === 'location-door').length
    })).toBe(0)
    expect(preview.state.doors.find((row: any) => row.id === original.id)).toEqual(original)
    expect(errors).toEqual([])
  })

  test('right-click edits door keys in the editor and Play Mode without moving the door', async ({ page }) => {
    test.slow()
    const door = preview.state.doors.find((row: any) => row.zone === 'befallen')
    Object.assign(door, {
      name: 'DOOR1', opentype: 0, pos_x: -180.835, pos_y: -851.728, pos_z: -69.971,
      heading: 127.54, size: 100, disable_timer: 1, keyitem: 8001, nokeyring: 0, lockpick: 25,
    })
    Object.assign(preview.state.items[0], itemStatDefaults(), {
      name: 'Charred Bone Key', lore: 'Charred Bone Key', itemtype: 33, icon: 1078, idfile: 'IT63',
      weight: 1, size: 0, classes: 65535, races: 65535,
    })
    Object.assign(preview.state.items[1], { name: 'Splintered Wooden Key' })
    const errors = await openBefallen(page)
    await page.evaluate(() => {
      const { camera } = (window as any).gameController.CameraController
      camera.position.set(-846.7, -64.9, -169)
      camera.rotation.set(0.1, Math.PI, 0)
    })
    const clickDoor = async (button: 'left' | 'right') => {
      const point = await page.evaluate(async id => {
        const { ZoneController: zone, currentScene: scene, canvas } = (window as any).gameController
        await new Promise(resolve => scene.onAfterRenderObservable.addOnce(resolve))
        const mesh = zone.doorNode.getChildMeshes(true).find((m: any) => m.dataReference?.id === id)
        const center = mesh.getBoundingInfo().boundingBox.centerWorld
        const rect = canvas.getBoundingClientRect()
        const point = center.constructor.Project(center, mesh.getWorldMatrix().constructor.Identity(),
          scene.getTransformMatrix(), scene.activeCamera.viewport.toGlobal(rect.width, rect.height))
        return { x: rect.left + point.x, y: rect.top + point.y }
      }, door.id)
      await page.mouse.click(point.x, point.y, { button })
    }
    const dialog = page.getByRole('dialog', { name: /Door #/ })
    const save = dialog.getByRole('button', { name: 'Save door' })
    const read = () => preview.state.doors.find((row: any) => row.id === door.id)
    await clickDoor('right')
    await dialog.getByRole('button', { name: 'Door behavior' }).click()
    const behavior = page.getByRole('complementary', { name: 'Door behavior' })
    await behavior.getByRole('slider', { name: 'Preview swing' }).press('End')
    await expect(behavior.getByRole('button', { name: '90°' })).toBeVisible()
    await behavior.getByRole('button', { name: 'Portal', exact: true }).click()
    await behavior.getByRole('combobox', { name: 'Destination zone' }).fill('befallen')
    await page.getByRole('option', { name: 'befallen', exact: true }).click()
    await behavior.getByRole('button', { name: 'Pick on map' }).click()
    const landing = page.getByRole('button', { name: 'Use landing' })
    await expect(landing).toBeEnabled({ timeout: 18000 })
    await page.getByRole('slider', { name: 'Landing heading' }).press('End')
    const map = page.locator('canvas[aria-label="Destination terrain"]')
    const bounds = (await map.boundingBox())!
    const coords = page.locator('.landing-controls output')
    const start = await coords.textContent()
    await map.click({ position: { x: bounds.width * 0.63, y: bounds.height * 0.48 } })
    await expect(coords).not.toHaveText(start!)
    await landing.click()
    await behavior.getByRole('button', { name: 'Cancel' }).click()
    expect(read().opentype).toBe(0)
    await clickDoor('right')
    await expect(dialog).toContainText('Charred Bone Key')
    const current = dialog.locator('.sage-key-current')
    await current.hover()
    // On desktop the card should clear the entire picker, including search.
    const tip = await expectItemTooltip(page, dialog, 'Charred Bone Key', false)
    await expect(tip.locator('.item-bg')).toContainText('Key v1')
    await expectKeyboardPreview(page, 'Charred Bone Key', dialog.getByRole('button', { name: 'Remove key' }))
    const viewport = page.viewportSize()!
    await page.setViewportSize({ width: 320, height: 568 })
    await expectItemTooltip(page, current, 'Charred Bone Key')
    expect(await tip.evaluate(el => el.getBoundingClientRect().width / (el as HTMLElement).offsetWidth)).toBeGreaterThan(0.9)
    const lockpick = dialog.locator('label').filter({ hasText: 'Lockpick skill' })
    await expect.poll(() => lockpick.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy()
    await dialog.getByRole('combobox').fill('Wooden')
    const wooden = page.getByRole('option', { name: /Splintered Wooden Key/ })
    await expectItemTooltip(page, wooden, 'Splintered Wooden Key')
    await wooden.click()
    await expect(tip).toBeHidden()
    await expect(dialog).toContainText('Splintered Wooden Key')
    const keyRing = dialog.getByText('No Key Ring', { exact: true })
    expect(await keyRing.evaluate(el => {
      const text = document.createRange()
      text.selectNodeContents(el)
      return text.getClientRects().length
    })).toBe(1)
    expect(await dialog.locator('.MuiDialogContent-root').evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy()
    await page.setViewportSize(viewport)
    await dialog.getByRole('spinbutton').fill('32768')
    await expect(save).toBeDisabled()
    await dialog.getByRole('spinbutton').fill('75')
    await dialog.getByRole('checkbox', { name: 'No Key Ring' }).check()
    // The server commits the patch, but the client loses the acknowledgement.
    // A second Save must reconcile the record without patching it twice.
    let writes = 0
    await page.route(`**/api/v1/sage-edit/door/${door.id}`, async route => {
      if (++writes === 1) {
        await route.fetch()
        return route.abort('failed')
      }
      return route.continue()
    })
    await save.click()
    await expect(dialog).toContainText('Could not save door key.')
    expect(read()).toMatchObject({ keyitem: 8002, lockpick: 75, nokeyring: 1 })
    await save.click()
    await expect(dialog).toHaveCount(0)
    expect(writes).toBe(1)
    expect(read()).toMatchObject({ keyitem: 8002, lockpick: 75, nokeyring: 1, heading: 127.54 })
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Exit Play' })).toBeVisible()
    await page.getByRole('button', { name: 'Scene tools' }).click()
    await page.getByRole('menuitem', { name: 'Play tests' }).click()
    await page.getByRole('button', { name: 'Start preview' }).click()
    const simulation = page.getByRole('group', { name: 'Simulation' })
    await clickDoor('left')
    await expect(simulation).toContainText('Locked')
    await page.getByRole('button', { name: 'Preview settings' }).click()
    await page.getByRole('button', { name: 'Take all' }).click()
    await page.getByRole('button', { name: 'Apply', exact: true }).click()
    await clickDoor('left')
    await expect(simulation).toContainText('Key #8002')
    await page.getByRole('button', { name: 'Stop simulation' }).click()
    expect(writes).toBe(1)
    await clickDoor('right')
    await expect(dialog).toContainText('Splintered Wooden Key')
    await expectKeyboardPreview(page, 'Splintered Wooden Key', dialog.getByRole('button', { name: 'Remove key' }))
    await dialog.getByRole('combobox').fill('8001')
    await page.getByRole('option', { name: /Charred Bone Key/ }).click()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(read().keyitem).toBe(8002)
    await expect(page.getByRole('button', { name: 'Exit Play' })).toBeVisible()
    await clickDoor('right')
    await dialog.getByRole('button', { name: 'Remove key' }).click()
    await expect(dialog).toContainText('No key required')
    await expect(dialog.locator('[data-sage-item-row] [tabindex="0"]')).toHaveCount(0)
    await expect(tip).toBeHidden()
    await save.click()
    await expect(dialog).toHaveCount(0)
    expect(read()).toMatchObject({ keyitem: 0, nokeyring: 0, lockpick: 75, heading: 127.54 })
    expect(writes).toBe(2)
    await clickDoor('left')
    await expect.poll(() => page.evaluate(() => {
      const { doors } = (window as any).gameController.CameraController.play.player.world
      return Math.abs(doors.leaves.values().next().value.angle)
    })).toBeCloseTo(Math.PI / 2)
    await page.keyboard.press('Escape')
    expect(errors).toEqual([])
  })

  test('a terrain menu opened during door retry only offers Play once the hinges are ready', async ({ page }) => {
    const door = preview.state.doors.find((row: any) => row.zone === 'befallen')
    Object.assign(door, { name: 'DOOR1', opentype: 0 })
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    // The loader requests the selected version and shared doors separately.
    let retrying = false
    let waiting = false
    await page.route('**/api/v1/doors?*', async route => {
      if (!retrying) return route.fulfill({ status: 503, json: { error: 'Try again' } })
      waiting = true
      await hold
      return route.continue()
    })
    const errors = await openBefallen(page)
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    const here = page.getByRole('menuitem', { name: 'Play here' })
    try {
      retrying = true
      await btn('Retry').click()
      await expect.poll(() => waiting).toBe(true)
      await expect(page.getByText('Loading doors', { exact: true })).toBeVisible()
      await expect(btn('Play')).toHaveCount(0)
      const point = await page.evaluate(async () => {
        const { CameraController: c, ZoneController: z, canvas } = (window as any).gameController
        c.camera.position.set(-77, 7, -45)
        c.camera.rotation.set(0.7, 0, 0)
        await new Promise(resolve => z.scene.onAfterRenderObservable.addOnce(resolve))
        const box = canvas.getBoundingClientRect()
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
      })
      await page.mouse.click(point.x, point.y, { button: 'right' })
      await expect(page.getByRole('menuitem', { name: 'Copy coordinates' })).toBeVisible()
      await expect(here).toHaveCount(0)
    } finally {
      release()
    }
    await here.click()
    await expect(page.getByText('Loading doors', { exact: true })).toHaveCount(0)
    await expect(btn('Exit Play')).toBeVisible()
    expect(await page.evaluate(id => {
      const { CameraController: c, ZoneController: z } = (window as any).gameController
      const door = z.doorNode.getChildren().find((m: any) => m.dataReference?.id === id)
      return c.play.player.world.doors.leaves.has(door)
    }, door.id)).toBe(true)
    await btn('Exit Play').click()
    expect(errors).toEqual([])
  })

  test('Play Mode waits for a rejected door heading before caching its hinges and collision', async ({ page }) => {
    const door = preview.state.doors.find((row: any) => row.zone === 'befallen')
    Object.assign(door, { name: 'DOOR1', opentype: 0, heading: 128 })
    const errors = await openBefallen(page)
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    const yaw = () => page.evaluate(id => {
      const { CameraController: c, ZoneController: zone } = (window as any).gameController
      const mesh = zone.doorNode.getChildMeshes(true).find((m: any) => m.dataReference?.id === id)
      return { visible: mesh.rotation.y, play: c.play?.player.world.doors.leaves.get(mesh)?.yaw }
    }, door.id)
    const initial = (await yaw()).visible
    await chooseGameEditorMenuItem(page, 'Doors')
    await page.getByRole('combobox', { name: /Placed Doors/ }).click()
    await page.getByRole('option', { name: new RegExp('\\(' + door.id + '\\)') }).click()
    const url = `**/api/v1/sage-edit/door/${door.id}`
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    await page.route(url, async route => {
      await hold
      await route.fulfill({ status: 409, json: { message: 'Conflicting update' } })
    }, { times: 1 })
    try {
      const saving = page.waitForRequest(url)
      const heading = page.getByRole('spinbutton', { name: 'Door Heading' })
      await heading.fill('256')
      await heading.press('Tab')
      await saving
      await btn('Close Doors').click()
      expect((await yaw()).visible).not.toBeCloseTo(initial)
      await btn('Play').click()
      await expect(page.getByRole('dialog', { name: 'Starting Play' })).toBeVisible()
      expect((await yaw()).play).toBeUndefined()
    } finally {
      release()
    }
    await expect(btn('Exit Play')).toBeVisible()
    expect(await yaw()).toEqual({ visible: initial, play: initial })
    await btn('Exit Play').click()
    expect((await yaw()).visible).toBe(initial)
    expect(preview.state.doors.find((row: any) => row.id === door.id).heading).toBe(128)
    expect(errors).toEqual([])
  })

  test('Play Mode joins a pending region read, cancels a drop and starts afloat in region-only water', async ({ page }) => {
    const errors = await openBefallen(page)
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    const waiting = page.getByRole('dialog', { name: 'Starting Play' })
    await page.evaluate(async () => {
      const gc = (window as any).gameController
      const zone = gc.ZoneController
      await zone.ensureRegions()
      const root = gc.rootFileSystemHandle
      const get = root.getFileHandle.bind(root)
      const hold = new Promise<void>(resolve => { gc.releaseRegions = resolve })
      root.getFileHandle = async (name: string, ...args: any[]) => {
        if (name !== 'delayed.s3d') return get(name, ...args)
        await hold
        throw new Error('Missing test archive')
      }
      // Simulate opening the Regions overlay on a cache predating water boxes.
      zone.regionNode.metadata = { archive: 'delayed' }
      zone.metadata.regions = []
      zone.waterMeshes.clear()
      Promise.resolve(zone.ensureRegions()).then(() => {
        zone.metadata.regions = [{ regionType: 1, minVertex: [-854, -78, -105], maxVertex: [-830, -63, -85] }]
      })
      gc.CameraController.camera.position.set(-77, 7, -45)
      gc.CameraController.camera.rotation.set(0.7, 0, 0)
      await new Promise(resolve => zone.scene.onAfterRenderObservable.addOnce(resolve))
    })
    await btn('Drop player').click()
    await page.locator('#renderCanvas').click()
    await expect(waiting).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(waiting).toHaveCount(0)
    expect(await page.evaluate(() =>
      (window as any).gameController.currentScene.getTransformNodeByName('play-player'))).toBeNull()
    await page.evaluate(() => {
      (window as any).gameController.CameraController.camera.position.set(-841.6, -60, -97.2)
    })
    await btn('Play').click()
    await expect(waiting).toBeVisible()
    await page.evaluate(() => (window as any).gameController.releaseRegions())
    await expect(btn('Exit Play')).toBeVisible()
    await expect.poll(() => page.evaluate(() => {
      const player = (window as any).gameController.CameraController.play.player
      return { start: +player.start.y.toFixed(2), swimming: player.swimming }
    })).toEqual({ start: -67.35, swimming: true })
    await btn('Exit Play').click()
    await expect(btn('Play')).toBeVisible()
    expect(errors).toEqual([])
  })

  test('Play Mode opens a hinged door, walks through it and restores the editor door', async ({ page }) => {
    const door = preview.state.doors.find((row: any) => row.zone === 'befallen')
    Object.assign(door, {
      name: 'DOOR1', opentype: 0, pos_x: -180.835, pos_y: -851.728, pos_z: -69.971,
      heading: 127.54, size: 100, disable_timer: 1,
    })
    const saved = { ...door }
    const errors = await openBefallen(page)
    await page.evaluate(() => {
      const { camera } = (window as any).gameController.CameraController
      camera.position.set(-846.7, -64.9, -169)
      camera.rotation.set(0.1, Math.PI, 0)
    })
    const yaw = () => page.evaluate(id => {
      const meshes = (window as any).gameController.ZoneController.doorNode.getChildMeshes(true)
      return meshes.find((mesh: any) => mesh.dataReference?.id === id).rotation.y
    }, door.id)
    const closed = await yaw()
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Exit Play' })).toBeVisible()
    await page.keyboard.press('f')
    await expect.poll(async () => Math.abs(await yaw() - closed)).toBeCloseTo(Math.PI / 2)
    await page.keyboard.down('w')
    await expect.poll(() => page.evaluate(() =>
      (window as any).gameController.CameraController.play.player.feet.z)).toBeLessThan(-183)
    await page.keyboard.up('w')
    await page.keyboard.press('Escape')
    await expect.poll(yaw).toBe(closed)
    expect(preview.state.doors.find((row: any) => row.id === saved.id)).toEqual(saved)
    expect(errors).toEqual([])
  })

  test('Play Mode swims, dives and resurfaces off the Butcherblock docks', async ({ page }) => {
    test.setTimeout(150000)
    const cached = fs.existsSync(path.join(clientFixture, 'eqsage', 'zones', 'butcher.glb'))
    test.skip(!cached && !fs.existsSync(path.join(clientFixture, 'butcher.s3d')),
      'requires a cached Butcherblock zone or the original zone archive')
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(clientFixture))
    await zoneSearch(page).fill('butcher')
    await page.getByRole('option', { name: 'Butcherblock Mountains - butcher', exact: true }).click()
    await open3DButton(page).click()
    const drop = page.getByRole('button', { name: 'Drop player' })
    await expect(drop).toBeVisible({ timeout: 90000 })
    await page.evaluate(async () => {
      const { CameraController: c, currentScene: scene } = (window as any).gameController
      c.camera.position.set(1254, 37, 3350)
      c.camera.rotation.set(0.6, -Math.PI, 0)
      await new Promise(resolve => scene.onAfterRenderObservable.addOnce(resolve))
    })
    await drop.click()
    await page.locator('#renderCanvas').click()
    await expect(page.getByRole('button', { name: 'Exit Play' })).toBeVisible()
    const read = () => page.evaluate(() => {
      const { player, fog } = (window as any).gameController.CameraController.play
      return {
        swimming: player.swimming, underwater: !!fog,
        depth: player.world.waterLevel(player.feet) - player.feet.y,
        distance: player.feet.subtract(player.start).length(),
      }
    })
    const start = await read()
    expect(start).toMatchObject({ swimming: true, underwater: false, distance: 0 })
    expect(start.depth).toBeCloseTo(4.35)
    await page.keyboard.down('w')
    await expect.poll(async () => (await read()).distance).toBeGreaterThan(3)
    await page.keyboard.up('w')
    await page.keyboard.down('q')
    await expect.poll(async () => (await read()).underwater).toBe(true)
    await page.keyboard.up('q')
    expect((await read()).depth).toBeGreaterThan(start.depth)
    await page.keyboard.down('Space')
    await expect.poll(async () => (await read()).depth).toBeCloseTo(start.depth)
    await page.keyboard.up('Space')
    expect(await read()).toMatchObject({ underwater: false, swimming: true })
    await page.getByRole('button', { name: 'Restart' }).click()
    expect(await read()).toEqual(start)
    await page.keyboard.press('Escape')
    await expect(drop).toBeVisible()
    expect(errors).toEqual([])
  })

  test('double-click enters Play on distant visible ground from above the dungeon', async ({ page }) => {
    const errors = await openBefallen(page)
    const exit = page.getByRole('button', { name: 'Exit Play' })
    for (const height of [1200, 5000]) {
      const target = await page.evaluate(async height => {
        const { CameraController: { camera }, ZoneController: zone, canvas } = (window as any).gameController
        camera.position.set(-77, height, -45)
        camera.rotation.set(Math.PI / 2, 0, 0)
        await new Promise(resolve => zone.scene.onAfterRenderObservable.addOnce(resolve))
        const rect = canvas.getBoundingClientRect()
        const x = rect.left + Math.floor(rect.width / 2)
        const y = rect.top + Math.floor(rect.height / 2) + (height === 1200 ? 8 : 0)
        const ray = zone.scene.createPickingRay(x - rect.left, y - rect.top, null, camera)
        const [ceiling] = zone.surfaceIntersections(ray)
        const floor = zone.pickZoneSurface({ clientX: x, clientY: y }, { objects: true, water: true })
        return { x, y, ceiling: ceiling.pickedPoint.y, feet: floor.pickedPoint.asArray() }
      }, height)
      // The ceiling still blocks physical movement, but its back is invisible from above.
      expect(target.ceiling).toBeGreaterThan(target.feet[1] + 5)
      await page.mouse.dblclick(target.x, target.y)
      await expect(exit).toBeVisible()
      const feet = await page.evaluate(() =>
        (window as any).gameController.CameraController.play.player.feet.asArray())
      for (const index of [0, 1, 2]) expect(feet[index]).toBeCloseTo(target.feet[index], 2)
      await exit.click()
      await expect(exit).toHaveCount(0)
    }
    expect(errors).toEqual([])
  })

  test('Play Mode places the human by drag, click, double-click or terrain menu and cancels without editing', async ({ page }) => {
    const errors = await openBefallen(page)
    const drop = page.getByRole('button', { name: 'Drop player' })
    const exit = page.getByRole('button', { name: 'Exit Play' })
    const target = await page.evaluate(async () => {
      const { CameraController: c, ZoneController: zone, canvas } = (window as any).gameController
      c.camera.position.set(-77, 7, -45)
      c.camera.rotation.set(0.7, 0, 0)
      await new Promise(resolve => zone.scene.onAfterRenderObservable.addOnce(resolve))
      const rect = canvas.getBoundingClientRect()
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
      const point = zone.pickZonePoint({ clientX: x, clientY: y }, { objects: true })
      return { x, y, feet: point.asArray() }
    })
    await drop.click()
    await expect(drop).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Escape')
    await expect(drop).toHaveAttribute('aria-pressed', 'false')
    await drop.hover()
    await page.mouse.down()
    await page.mouse.move(target.x, target.y)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(exit).toHaveCount(0)
    await expect(drop).toHaveAttribute('aria-pressed', 'false')
    await page.mouse.click(target.x, target.y)
    await expect(exit).toHaveCount(0)
    for (const gesture of ['double-click', 'drag', 'click', 'menu']) {
      if (gesture === 'double-click') {
        await page.mouse.dblclick(target.x, target.y)
      } else if (gesture === 'menu') {
        await page.mouse.click(target.x, target.y, { button: 'right' })
        await page.getByRole('menuitem', { name: 'Play here' }).click()
      } else {
        if (gesture === 'drag') {
          await drop.hover()
          await page.mouse.down()
        } else await drop.click()
        await page.mouse.move(target.x, target.y, { steps: 4 })
        await expect(page.locator('.sage-drop-marker:not(.invalid)')).toBeVisible()
        if (gesture === 'drag') await page.mouse.up()
        else await page.mouse.click(target.x, target.y)
      }
      await expect(exit).toBeVisible()
      const feet = await page.evaluate(() =>
        (window as any).gameController.CameraController.play.player.feet.asArray())
      for (const index of [0, 1, 2]) expect(feet[index]).toBeCloseTo(target.feet[index], 2)
      await exit.click()
      await expect(drop).toHaveAttribute('aria-pressed', 'false')
      await expect(page.getByRole('dialog')).toHaveCount(0)
      expect(await page.evaluate(() => {
        const gc = (window as any).gameController
        return [gc.CameraController.camera.position.asArray(), gc.currentScene.getTransformNodeByName('play-player') === null]
      })).toEqual([[-77, 7, -45], true])
    }
    expect(errors).toEqual([])
  })

  test('turns smoothly without pointer lock, releases mouse look and pans without turning', async ({ page }) => {
    const errors = await openBefallen(page)
    const camera = () => page.evaluate(() => {
      const { CameraController: c, canvas } = (window as any).gameController
      return {
        yaw: c.camera.rotation.y, pitch: c.camera.rotation.x, position: c.camera.position.asArray(),
        looking: c.mouseLookActive, locked: document.pointerLockElement === canvas,
      }
    })
    const { mouse, keyboard } = page
    const x = page.viewportSize()!.width - 20
    const before = await camera()
    await mouse.move(x, 360)
    await mouse.down({ button: 'right' })
    await expect.poll(camera).toMatchObject({ looking: true, locked: false })
    await mouse.move(x + 2800, 360, { steps: 8 })
    expect((await camera()).yaw - before.yaw).toBeCloseTo(7, 3)
    await mouse.up({ button: 'right' })
    await expect.poll(camera).toMatchObject({ looking: false, locked: false })

    await mouse.move(500, 360)
    await mouse.down({ button: 'right' })
    await expect.poll(camera).toMatchObject({ looking: true, locked: false })
    await keyboard.press('Escape')
    await expect.poll(camera).toMatchObject({ looking: false, locked: false })
    await mouse.up({ button: 'right' })
    for (let i = 0; i < 6; i++) await mouse.click(500, 360, { button: 'right' })
    await expect.poll(camera).toMatchObject({ looking: false, locked: false })
    const turned = await camera()
    await mouse.down({ button: 'middle' })
    await mouse.move(580, 400, { steps: 4 })
    await mouse.up({ button: 'middle' })
    const panned = await camera()
    expect(panned.position).not.toEqual(turned.position)
    expect(panned).toMatchObject({ yaw: turned.yaw, pitch: turned.pitch, locked: false })
    await keyboard.press('e')
    const raised = await camera()
    expect(raised.position[1]).toBeGreaterThan(panned.position[1])
    await keyboard.press('q')
    expect((await camera()).position[1]).toBeLessThan(raised.position[1])

    await chooseGameEditorMenuItem(page, 'Settings')
    await page.getByRole('slider', { name: 'Mouse Sensitivity' }).press('Home')
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await mouse.move(500, 360)
    await mouse.down({ button: 'right' })
    await mouse.move(580, 360, { steps: 4 })
    expect((await camera()).yaw - turned.yaw).toBeCloseTo(80 * 0.0025 * 0.25, 3)
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    await mouse.move(620, 360)
    expect((await camera()).yaw - turned.yaw).toBeCloseTo(0.05, 3)
    await mouse.up({ button: 'right' })
    expect(errors).toEqual([])
  })

  test('targets a close skeleton by its body and level coin in Edit mode', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const row = preview.state.spawns.find((s: any) => s.zone === 'befallen')
    const entry = preview.state.spawnentries.find((e: any) => e.spawngroup_id === row.spawngroup_id)
    const npc = preview.state.npcTypes.find((n: any) => n.id === entry.npc_id)
    Object.assign(npc, { name: 'The_Imperator', level: 14, race: 60, gender: 2, size: 6 })
    Object.assign(row, { x: -127, y: -837, z: -68, heading: 384 })
    const errors = await openBefallen(page)
    const frame = (distance: number) => page.evaluate(async ({ id, distance }) => {
      const { SpawnController: actors, currentScene: scene, canvas } = (window as any).gameController
      const actor = actors.spawns[id]
      const p = actor.rootNode.position
      const camera = scene.activeCamera
      camera.position.set(p.x, actors.getSpawnGroundY(actor) + 3.5, p.z + distance)
      camera.rotation.set(0, Math.PI, 0)
      for (let i = 0; i < 3; ++i) await new Promise(resolve => scene.onAfterRenderObservable.addOnce(resolve))
      const plane = actor.nameplateMesh
      const rect = canvas.getBoundingClientRect()
      const V = plane.position.constructor
      const project = (point: any) => V.Project(point, plane.computeWorldMatrix(true), scene.getTransformMatrix(),
        camera.viewport.toGlobal(rect.width, rect.height))
      const coin = project(new V((plane.metadata.levelU - 0.5) * plane.getBoundingInfo().boundingBox.extendSize.x * 2, 0, 0))
      return { x: rect.left + coin.x, y: rect.top + coin.y, midX: rect.left + rect.width / 2,
        midY: rect.top + rect.height / 2, height: Math.abs(project(V.Zero()).y - project(new V(0, plane.metadata.planeHeight, 0)).y) }
    }, { id: row.id, distance })
    const far = await frame(30)
    const near = await frame(12)
    expect(near.height).toBeGreaterThan(far.height * 1.15)
    const heading = page.getByRole('heading', { name: 'Spawn #' + row.id })
    // At close range the gap between the femurs exceeds a fixed 32px pick.
    await page.mouse.click(near.midX, near.midY + 76)
    await expect(heading).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(heading).toHaveCount(0)
    await page.mouse.click(near.midX, near.midY)
    await expect(heading).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(heading).toHaveCount(0)
    await page.mouse.click(near.x, near.y)
    await expect(heading).toBeVisible()
    expect(errors).toEqual([])
  })

  test('selects visible actors by silhouette or nameplate, ignoring camera drags and walls', async ({ page }) => {
    const errors = await openBefallen(page)
    const ring = () => page.evaluate(() =>
      (window as any).gameController.SpawnController.targetRing?.metadata.spawnId ?? null)
    const frame = () => page.evaluate(async () => {
      const { SpawnController: actors, currentScene: scene, canvas } = (window as any).gameController
      const actor: any = Object.values(actors.spawns)[0]
      const id = actor.spawnEntry.id
      actors.focusSpawn(actor.spawnEntry, false)
      const draw = () => new Promise<void>(resolve => scene.onAfterRenderObservable.addOnce(() => resolve()))
      await draw()
      await draw()
      const label = actor.nameplateMesh.getAbsolutePosition()
      const rect = canvas.getBoundingClientRect()
      const matrix = scene.getTransformMatrix()
      const projected = label.constructor.Project(label, matrix.constructor.Identity(), matrix,
        { x: 0, y: 0, width: rect.width, height: rect.height })
      const x = Math.round(projected.x)
      const pick = (y: number) => scene.pick(x, y)?.pickedMesh?.metadata?.spawn?.id === id
      // Use the real silhouette. The row immediately above the head misses
      // Babylon's exact triangle pick and should still select this actor.
      for (let y = Math.ceil(projected.y); y < rect.height; y++) {
        if (pick(y) && !pick(y - 2)) {
          return { id, x: x + rect.left, head: y + rect.top, label: projected.y + rect.top }
        }
      }
      throw new Error('No visible actor beneath the label')
    })
    const { mouse } = page
    const first = await frame()
    await mouse.move(first.x, first.head + 4)
    await mouse.down()
    await mouse.move(first.x + 80, first.head + 4, { steps: 4 })
    await mouse.up()
    expect(await ring()).toBeNull()
    const target = await frame()
    // The host can leave an inactive dialog in the DOM between tools.
    await page.evaluate(() => {
      const dialog = document.createElement('div')
      dialog.setAttribute('role', 'dialog')
      dialog.hidden = true
      document.body.append(dialog)
    })
    await mouse.click(target.x, target.head - 2)
    await expect.poll(ring).toBe(target.id)
    await page.keyboard.press('Escape')
    await expect.poll(ring).toBeNull()
    const name = await frame()
    // Non-pickable labels still work if Babylon skips its pointer pick.
    await page.evaluate(() => {
      const { currentScene: scene } = (window as any).gameController
      scene.onPrePointerObservable.addOnce((info: any) => { info.skipOnPointerObservable = true }, 1)
    })
    await mouse.click(name.x, name.label)
    await expect.poll(ring).toBe(name.id)
    await page.keyboard.press('Escape')
    await expect.poll(ring).toBeNull()
    const blocked = await frame()
    await page.evaluate(async () => {
      const { SpawnController: actors, ZoneController: zone } = (window as any).gameController
      const actor: any = Object.values(actors.spawns)[0]
      const camera = zone.scene.activeCamera
      const wall = actor.nameplateMesh.clone('test-occluder')
      wall.parent = null
      wall.metadata = null
      wall.position.copyFrom(camera.getForwardRay(2).direction.scale(2).add(camera.position))
      wall.scaling.setAll(20)
      wall.isPickable = false
      zone.terrainMeshes.add(wall)
      await new Promise<void>(resolve => zone.scene.onAfterRenderObservable.addOnce(() => resolve()))
    })
    await mouse.click(blocked.x, blocked.head + 4)
    expect(await ring()).toBeNull()
    expect(errors).toEqual([])
  })

  test('places a spawn on rendered terrain by mouse, cancels a second move and releases camera input', async ({ page }) => {
    const errors = await openBefallen(page)
    const [spawn] = await (await page.request.get(`${previewBaseUrl}/api/v1/spawn_2s?where=zone__befallen`)).json()
    await selectAdvancedSpawn(page, spawn.id)
    const canvas = page.locator('canvas#renderCanvas')
    const editor = page.getByRole('complementary', { name: 'Spawn editor' })
    await editor.getByRole('button', { name: 'Move [R]' }).click()
    const tip = page.locator('.raycast-tooltip')
    await expect(tip).toBeVisible()
    await page.keyboard.press('t')
    await expect(tip).toHaveCount(1)
    const hit = await visibleTerrain(page)
    const { clientX, clientY, ...position } = hit
    await page.mouse.move(clientX, clientY)
    await expect(tip).toContainText('X ' + hit.x.toFixed(2))
    const box = await tip.boundingBox()
    expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    const patch = page.waitForRequest(req => req.method() === 'PATCH' && req.url().endsWith('/spawn_2/' + spawn.id))
    await page.mouse.click(clientX, clientY)
    await expect(tip).toHaveCount(0)
    const payload = (await patch).postDataJSON().changes
    for (const k of ['x', 'y', 'z'] as const) {
      expect(payload[k]).toBeCloseTo(position[k], 3)
    }
    await expect(editor).toBeVisible()
    await page.keyboard.press('r')
    await expect(tip).toHaveCount(1)
    await page.mouse.move(clientX + 30, clientY + 10)
    await page.keyboard.press('Escape')
    await expect(tip).toHaveCount(0)
    await expect(editor).toBeVisible()
    // The server persists EQ coordinates as float32. Check both the intended
    // destination and the exact values the editor should restore on cancel.
    const persisted = await (await page.request.get(previewBaseUrl + '/api/v1/spawn_2/' + spawn.id)).json()
    for (const k of ['x', 'y', 'z'] as const) {
      expect(persisted[k]).toBeCloseTo(position[k], 3)
      await expectPickedCoordinate(editor.getByLabel('Spawn ' + k.toUpperCase(), { exact: true }), persisted[k])
    }
    const afterFocus = await (await page.request.get(previewBaseUrl + '/api/v1/spawn_2/' + spawn.id)).json()
    expect(afterFocus).toMatchObject({ x: persisted.x, y: persisted.y, z: persisted.z })
    expect(await page.evaluate(() => {
      const { ZoneController: zone } = (window as any).gameController
      return [zone.pickingRaycast, zone.scene.getMeshByName('raycast-sphere'), zone.scene.getMaterialByName('raycast-sphere')]
    })).toEqual([false, null, null])
    await page.keyboard.press('Escape')
    await canvas.focus()
    const camera = () => page.evaluate(() => {
      const { CameraController: c } = (window as any).gameController
      return { speed: c.camera.speed, keys: c.movementKeys.size, look: c.mouseLookActive, yaw: c.camera.rotation.y }
    })
    const original = await camera()
    await page.mouse.move(clientX, clientY)
    await page.mouse.down({ button: 'right' })
    await page.mouse.move(clientX + 60, clientY, { steps: 3 })
    await page.mouse.up({ button: 'right' })
    expect((await camera()).yaw - original.yaw).toBeCloseTo(60 * 0.0025, 3)
    await page.keyboard.down('Shift')
    await page.keyboard.down('w')
    expect((await camera()).keys).toBe(1)
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    expect(await camera()).toMatchObject({ speed: original.speed, look: false, keys: 0 })
    await page.keyboard.up('w')
    await page.keyboard.up('Shift')
    expect(errors).toEqual([])
  })

  test('drags a rendered waypoint, rolls back Escape and saves the drop without rotating the camera', async ({ page }) => {
    const errors = await openBefallen(page)
    const gridSpawn = await page.evaluate(() => Object.values((window as any).gameController.SpawnController.spawns)
      .map((visual: any) => visual.spawnEntry).find((spawn: any) => spawn.pathgrid))
    await selectAdvancedSpawn(page, gridSpawn.id)
    await page.waitForFunction(() => (window as any).gameController.SpawnController.dynamicPlanes.length === 2)
    const pick = await page.evaluate(async () => {
      const { ZoneController: zone, SpawnController: spawns, CameraController: { camera }, canvas } =
        (window as any).gameController
      // The path array is populated before the billboard and its parent
      // have drawn at their world positions. Pick from completed frames.
      const nextFrame = () => new Promise<void>(resolve => zone.scene.onAfterRenderObservable.addOnce(() => resolve()))
      await nextFrame()
      const label = spawns.dynamicPlanes[1]
      const pos = label.getAbsolutePosition().clone()
      const rect = canvas.getBoundingClientRect()
      const x = Math.round(rect.width / 2)
      const y = Math.round(rect.height / 2)
      for (const [dx, dz] of [[0, -5], [5, 0], [-5, 0], [0, 5]]) {
        camera.position.set(pos.x + dx, pos.y + 4, pos.z + dz)
        camera.setTarget(pos)
        await nextFrame()
        if (zone.scene.pick(x, y)?.pickedMesh !== label) continue
        for (const [ox, oy] of [[-60, 70], [-100, 90], [30, 100], [-80, -30]]) {
          const endX = Math.round(rect.left + x + ox)
          const endY = Math.round(rect.top + y + oy)
          const point = zone.pickZonePoint({ clientX: endX, clientY: endY })
          if (point) return {
            x: Math.round(rect.left + x), y: Math.round(rect.top + y), endX, endY,
            expected: { x: point.z, y: point.x, z: point.y }, yaw: camera.rotation.y,
          }
        }
      }
      throw new Error('Unable to frame a visible waypoint above the zone')
    })
    const drag = async () => {
      await page.mouse.move(pick.x, pick.y)
      await page.mouse.down()
      await expect.poll(() => page.evaluate(() => !!(window as any).gameController.SpawnController.planeDragTarget)).toBe(true)
      await page.mouse.move(pick.endX, pick.endY, { steps: 4 })
    }
    const current = () => page.evaluate(() => {
      const { SpawnController: spawns, CameraController: { camera } } = (window as any).gameController
      const pos = spawns.dynamicPlanes[1]?.parent.position
      return { x: pos?.z, y: pos?.x, z: pos?.y, yaw: camera.rotation.y, dragging: !!spawns.planeDragTarget }
    })
    const original = await current()
    await drag()
    expect((await current()).x).toBeCloseTo(pick.expected.x, 3)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect.poll(current).toEqual(original)
    const request = page.waitForRequest(req => req.method() === 'PATCH' && req.url().includes('/grid_entry/'))
    await drag()
    await page.mouse.up()
    const drop = await request
    const { expected, changes: body } = drop.postDataJSON()
    expect(expected.number).toBe(2)
    for (const k of ['x', 'y', 'z'] as const) expect(body[k]).toBeCloseTo(pick.expected[k], 3)
    expect((await drop.response())?.ok()).toBe(true)
    const stored = await (await page.request.get(previewBaseUrl + '/api/v1/grid_entry/' + gridSpawn.pathgrid +
      '?where=gridid__' + gridSpawn.pathgrid + '.zoneid__' + expected.zoneid + '.number__2')).json()
    for (const k of ['x', 'y', 'z'] as const) {
      expect(stored[k]).toBeCloseTo(pick.expected[k], 3)
      await expectPickedCoordinate(page.getByLabel('Waypoint ' + k.toUpperCase(), { exact: true }), stored[k])
    }
    const afterFocus = await (await page.request.get(previewBaseUrl + '/api/v1/grid_entry/' + gridSpawn.pathgrid +
      '?where=gridid__' + gridSpawn.pathgrid + '.zoneid__' + expected.zoneid + '.number__2')).json()
    expect(afterFocus).toMatchObject({ x: stored.x, y: stored.y, z: stored.z })
    expect(await current()).toMatchObject({ yaw: original.yaw, dragging: false })
    expect(errors).toEqual([])
  })

  for (const door of [
    { zone: 'freporte', id: 5883, doorid: 33, name: 'DOOR1', width: 1280, height: 800,
      pos_x: -420.332, pos_y: 161.85, pos_z: -55.9767, heading: 384, opentype: 5 },
    { zone: 'freporte', id: 5835, doorid: 62, name: 'DOOR1', width: 1366, height: 560,
      pos_x: -910.348, pos_y: -187.985, pos_z: -67.9718, heading: 384, opentype: 0 },
    { zone: 'crushbone', id: 305, doorid: 7, name: 'DOOR620X20', width: 1280, height: 800,
      pos_x: 7.83763, pos_y: 54.364, pos_z: 15.9946, heading: 0, opentype: 0 },
    { zone: 'iceclad', id: 8050, doorid: 61, name: 'ICROCK203C', width: 1280, height: 800,
      pos_x: 2438.35, pos_y: 4028.09, pos_z: -73.3973, heading: 405.2, opentype: 0 },
    { zone: 'iceclad', id: 8058, doorid: 51, name: 'ICROCK203C', width: 1366, height: 560,
      pos_x: -8436.59, pos_y: -802.009, pos_z: -41.3134, heading: 40.4002, opentype: 58 },
  ]) {
    test(`frames the selected door in ${door.zone} at ${door.width} × ${door.height}`, async ({ page }) => {
      test.setTimeout(180000)
      test.skip(!fs.existsSync(path.join(clientFixture, door.zone + '.s3d')), 'requires local EQ archives')
      const errors: string[] = []
      trackGpuErrors(page, errors)
      if (webgpuChannel) await page.addInitScript(() => {
        localStorage.setItem('eqsage-embed-options', JSON.stringify({ webgpu: true }))
      })
      const { width, height, ...record } = door
      await page.setViewportSize({ width, height })
      // The adjacent rocks obstruct the wide view of #8058. In isolation
      // it fits at the first angle and never exercises the closer view.
      const neighbors = door.id === 8058 ? [
        { id: 8059, doorid: 50, pos_x: -8399.37, pos_y: -760.563, pos_z: -36.074, heading: 340.98 },
        { id: 8057, doorid: 52, pos_x: -8442.87, pos_y: -832.443, pos_z: -42.2095, heading: 33.3401 },
        { id: 8052, doorid: 59, pos_x: -8368.96, pos_y: -765.575, pos_z: -40.6666, heading: 288.1 },
      ].map(rock => ({ ...record, ...rock, name: 'ICROCK205C' })) : []
      await page.route('**/api/v1/doors?*', route => route.fulfill({
        json: [record, ...neighbors].map(row => ({ ...row, version: 0, size: 100, incline: 0 })),
      }))
      await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(clientFixture)}`)
      await zoneSearch(page).fill(door.zone)
      await page.getByRole('option', { name: new RegExp(' - ' + door.zone + '$', 'i') }).click()
      await open3DButton(page).click()
      await waitForRealZoneReadiness(page)
      expect(await page.evaluate(() => (window as any).gameController.engine.isWebGPU)).toBe(Boolean(webgpuChannel))
      await chooseGameEditorMenuItem(page, 'Doors')
      await page.getByRole('combobox', { name: /Placed Doors/ }).click()
      await page.getByRole('option', { name: new RegExp(door.name) }).click()
      await page.getByRole('button', { name: 'Teleport' }).click()

      // These include tight alleys and a submerged rock. A clear ray to
      // the center alone cannot establish a good view.
      const view = await page.evaluate(async id => {
        const { currentScene: scene, ZoneController: zone, canvas } = (window as any).gameController
        const mesh = zone.doorNode.getChildren().find((m: any) => m.dataReference?.id === id)
        const camera = scene.activeCamera
        const V = camera.position.constructor
        const rect = canvas.getBoundingClientRect()
        await new Promise<void>(resolve => scene.onAfterRenderObservable.addOnce(() => resolve()))
        const positions = mesh.getVerticesData('position')
        const matrix = mesh.getWorldMatrix().multiply(scene.getTransformMatrix())
        let clipped = 0
        for (let i = 0; i < positions.length; i += 3) {
          const p = V.TransformCoordinates(V.FromArray(positions, i), matrix)
          if (document.elementFromPoint(rect.left + (1 + p.x) * rect.width / 2,
            rect.top + (1 - p.y) * rect.height / 2) !== canvas) clipped++
        }
        const ray = camera.getForwardRay()
        const { boundingBox, boundingSphere } = mesh.getBoundingInfo()
        const visible = [0, 0.5].every(offset => {
          boundingBox.centerWorld.subtractToRef(camera.position, ray.direction)
          ray.direction.y += offset * boundingBox.extendSizeWorld.y
          // The surface of a large model can be beyond the default 100-unit ray.
          ray.length = ray.direction.length() + boundingSphere.radiusWorld
          ray.direction.normalize()
          const hit = scene.pickWithRay(ray, (m: any) => m.isEnabled() && (m.isDescendantOf(zone.doorNode) ||
            zone.terrainMeshes.has(m) || zone.effectMeshes.has(m)))
          return hit?.pickedMesh === mesh
        })
        return { clipped, visible }
      }, door.id)
      expect(view).toEqual({ clipped: 0, visible: true })
      if (door.id === 8058) {
        // Only this rock should be gold against the blue ice. The NPC
        // glow used to make it solid white or leave it unmarked.
        const clip = { x: 440, y: 115, width: 240, height: 140 }
        const marked = () => page.evaluate(() => (window as any).gameController.ZoneController.doorNode
          .getChildren().filter((m: any) => m.renderOverlay).map((m: any) => m.dataReference.id))
        await expectWarmPixels(page, clip)
        await expect.poll(marked).toEqual([door.id])
        await page.getByRole('button', { name: 'Close Doors' }).click()
        await expect.poll(marked).toEqual([])
        await chooseGameEditorMenuItem(page, 'Settings')
        await page.getByRole('checkbox', { name: 'NPC Glow' }).check()
        await page.getByRole('button', { name: 'Done' }).click()
        await chooseGameEditorMenuItem(page, 'Doors')
        await expect.poll(marked).toEqual([door.id])
        await expectWarmPixels(page, clip)
      }
      expect(errors).toEqual([])
    })
  }

  test('selects doors in the scene, edits invisible doors, restores rejected saves and releases models', async ({ page }) => {
    const errors = await openBefallen(page)
    const panel = page.getByRole('complementary', { name: 'Doors' })
    const field = (label: string) => panel.getByRole('spinbutton', { name: 'Door ' + label, exact: true })
    const resources = () => page.evaluate(() => {
      const scene = (window as any).gameController.currentScene
      return Object.fromEntries(['meshes', 'materials', 'multiMaterials', 'textures', 'skeletons', 'animationGroups', 'lights']
        .map(k => [k, scene[k].length]))
    })
    const target = await page.evaluate(() => {
      const { ZoneController: zone, CameraController: { camera }, canvas } = (window as any).gameController
      const mesh = zone.doorNode.getChildren().find((row: any) => row.dataReference)
      mesh.computeWorldMatrix(true)
      const center = mesh.getBoundingInfo().boundingBox.centerWorld.clone()
      const rect = canvas.getBoundingClientRect()
      const x = Math.round(rect.width / 2)
      const y = Math.round(rect.height / 2)
      for (const [dx, dz] of [[5, 0], [-5, 0], [0, 5], [0, -5]]) {
        camera.position.set(center.x + dx, center.y, center.z + dz)
        camera.setTarget(center)
        zone.scene.render()
        if (zone.scene.pick(x, y)?.pickedMesh === mesh) {
          return { x: x + rect.left, y: y + rect.top, door: mesh.dataReference }
        }
      }
      throw new Error('No pickable door at the visible door location')
    })
    await page.mouse.click(target.x, target.y)
    await expect(field('X')).toHaveValue(String(target.door.pos_x))
    const url = `${previewBaseUrl}/api/v1/sage-edit/door/${target.door.id}`
    await page.route(url, route => route.request().method() === 'PATCH'
      ? route.fulfill({ status: 500, json: { error: 'rejected' } }) : route.continue())
    await field('X').fill('81.2')
    await field('X').press('Enter')
    await expect(page.getByText('Error saving door edits')).toBeVisible()
    await page.unroute(url)
    await expect(field('X')).toHaveValue(String(target.door.pos_x))
    await field('X').fill('-44')
    await field('X').press('Escape')
    await expect(field('X')).toHaveValue(String(target.door.pos_x))
    await panel.getByText('Behavior', { exact: true }).click()
    const change = async (label: string, value: number) => {
      const response = page.waitForResponse(res => res.url() === url && res.request().method() === 'PATCH')
      await field(label).fill(String(value))
      await field(label).press('Enter')
      const result = await response
      expect(result.ok()).toBeTruthy()
      await expect(field(label)).toBeEnabled()
      await expect(field(label)).toHaveValue(String(value))
      return result.json()
    }
    const before = await resources()
    const move = panel.getByRole('button', { name: /Move\/Rotate\/Scale/ })
    for (let i = 0; i < 2; i++) {
      await change('Open Type', 50)
      await expect(move).toHaveCount(0)
      await expect(panel.getByRole('button', { name: 'Move [R]' })).toBeEnabled()
      await expect.poll(() => readDoorSceneState(page, target.door.id)).toMatchObject({ exists: false })
      const hidden = await change('Key Item ID', 320 + i)
      expect(hidden).toMatchObject({ keyitem: 320 + i, pos_x: target.door.pos_x, opentype: 50 })
      await change('Open Type', target.door.opentype)
      await expect(move).toBeEnabled()
      await expect.poll(() => readDoorSceneState(page, target.door.id)).toMatchObject({ exists: true })
    }
    await expect.poll(resources).toEqual(before)
    await panel.getByRole('button', { name: 'Close Doors' }).click()
    await chooseGameEditorMenuItem(page, 'Doors')
    const placed = panel.getByRole('combobox', { name: /Placed Doors/ })
    await placed.click()
    await page.getByRole('option', { name: /#1 · DOOR1/ }).click()
    await panel.getByRole('button', { name: 'Teleport' }).click()
    const view = await placementView(page, target.door.id)
    expect(view.blocked).toBe(false)
    expect(Math.abs(view.x - (view.width - 350 + 84) / 2)).toBeLessThan(25)
    expect(Math.abs(view.y)).toBeLessThan(0.1)
    await change('Size', 180)
    await panel.getByRole('button', { name: 'Teleport' }).click()
    const scaled = await placementView(page, target.door.id)
    expect(scaled.distance).toBeGreaterThan(view.distance)
    expect(scaled.height).toBeCloseTo(view.height * 1.8)
    await panel.getByRole('combobox', { name: 'Select Door' }).click()
    await page.getByRole('option').first().click()
    await panel.getByRole('button', { name: /Add Door/ }).click()
    await expect(page.locator('.raycast-tooltip')).toBeVisible()
    await panel.getByRole('button', { name: 'Close Doors' }).click()
    await expect(page.locator('.raycast-tooltip')).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('edits the selected zone version, rejects incomplete values, and copies only checked records', async ({ page }) => {
    const base = `${previewBaseUrl}/api/v1`
    const [source] = await (await page.request.get(`${base}/zones?where=short_name__befallen`)).json()
    // Place a different version first in the same cache used by the map.
    await page.route(/\/api\/v1\/zones(\?|$)/, async route => {
      const response = await route.fetch()
      const rows = await response.json()
      if (!new URL(route.request().url()).searchParams.has('where')) {
        rows.unshift({ ...source, id: 98765, version: 2, safe_x: 456, long_name: 'Other Befallen' })
      }
      await route.fulfill({ response, json: rows })
    })
    const errors = await openBefallen(page)
    const lookup = page.waitForRequest(req => req.url().includes('/zones?') && req.url().includes('zoneidnumber'))
    await chooseGameEditorMenuItem(page, 'Zone')
    const where = new URL((await lookup).url()).searchParams.get('where')
    expect(where).toContain('version__0')
    const zone = page.getByRole('dialog', { name: 'Zone · befallen v0' })
    const safeX = zone.getByRole('spinbutton', { name: 'Safe X' })
    await expect(safeX).toHaveValue(String(source.safe_x))
    const save = zone.getByRole('button', { name: 'Update Zone' })
    const filter = zone.getByRole('textbox', { name: 'Filter properties' })
    await zone.getByRole('button', { name: 'Set Safe Point' }).click()
    await expect(page.locator('.raycast-tooltip')).toBeVisible()
    const picked = await visibleTerrain(page)
    await page.mouse.click(picked.clientX, picked.clientY)
    for (const axis of ['x', 'y', 'z'] as const) {
      await expectPickedCoordinate(zone.getByRole('spinbutton', { name: 'Safe ' + axis.toUpperCase() }), picked[axis])
    }
    await zone.getByRole('button', { name: 'Reset' }).click()
    await expect(safeX).toHaveValue(String(source.safe_x))
    await filter.fill('safe')
    await safeX.fill('')
    await expect(save).toBeDisabled()
    await safeX.fill('-19.25')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Keep editing' }).click()
    await expect(safeX).toHaveValue('-19.25')
    await filter.fill('long name')
    await zone.getByRole('textbox', { name: 'Long Name' }).fill('New Befallen')
    const editZone = `${base}/sage-edit/zone/${source.id}`
    await page.route(editZone, route => route.request().method() === 'PATCH'
      ? route.fulfill({ status: 500, json: { error: 'rejected' } }) : route.continue())
    await save.click()
    await expect(page.getByText('Could not save zone')).toBeVisible()
    await page.unroute(editZone)
    await filter.fill('safe')
    await expect(safeX).toHaveValue('-19.25')
    await zone.getByRole('button', { name: 'Set Safe Point' }).click()
    await expect(page.locator('.raycast-tooltip')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(safeX).toHaveValue('-19.25')
    // Another client changes an unrelated field after the editor's preflight.
    await page.route(editZone, async route => {
      const other = await page.request.patch(`${base}/zone/${source.id}`, { data: { ...source, safe_y: 185 } })
      expect(other.ok()).toBe(true)
      await route.continue()
    }, { times: 1 })
    const updated = page.waitForResponse(res => res.url() === editZone)
    await save.click()
    const response = await updated
    expect(response.request().postDataJSON().changes).toEqual({ safe_x: -19.25, long_name: 'New Befallen' })
    expect(await response.json()).toMatchObject({ safe_x: -19.25, safe_y: 185, long_name: 'New Befallen' })
    await expect(page.getByTitle('New Befallen - befallen', { exact: true })).toBeVisible()
    await zone.getByRole('button', { name: 'Duplicate Zone' }).click()
    const duplicate = page.getByRole('dialog', { name: /Duplicate Zone/ })
    const copy = duplicate.getByRole('button', { name: 'Start Duplication' })
    await expect(copy).toBeDisabled()
    await duplicate.getByLabel('Zone ID').fill('61001')
    await duplicate.getByLabel('Short Name').fill('befallen')
    await expect(copy).toBeDisabled()
    await duplicate.getByLabel('Short Name').fill('copyzone')
    await duplicate.getByLabel('Zone ID').fill(String(source.zoneidnumber))
    await expect(copy).toBeDisabled()
    await duplicate.getByLabel('Zone ID').fill('61001')
    await duplicate.getByLabel('Doors', { exact: true }).uncheck()
    await duplicate.getByLabel('Grids', { exact: true }).uncheck()
    await expect(duplicate.getByLabel('Waypoints', { exact: true })).toBeDisabled()
    await page.route('**/zone-editor/duplicate', route => route.fulfill({ status: 409, json: { error: 'Copy rejected' } }), { times: 1 })
    await copy.click()
    await expect(duplicate.getByText('Copy rejected')).toBeVisible()
    await duplicate.getByLabel('Short Name').fill('copyzone2')
    await expect(duplicate.getByText('Copy rejected')).toHaveCount(0)
    await duplicate.getByLabel('Short Name').fill('copyzone')
    await expect(duplicate.getByLabel('Doors', { exact: true })).not.toBeChecked()
    const request = page.waitForRequest(req => req.url() === base + '/zone-editor/duplicate')
    await copy.click()
    const body = (await request).postDataJSON()
    expect(body).toMatchObject({ source_id: source.id, zoneidnumber: 61001, short_name: 'copyzone' })
    expect(body.tables).toContain('spawn2')
    expect(body.tables).toContain('spawngroup')
    for (const table of ['doors', 'grid', 'grid_entries', 'quest_globals', 'zone_flags']) {
      expect(body.tables).not.toContain(table)
    }
    await expect(duplicate.getByText('Created copyzone (#61001)')).toBeVisible()
    await expect(duplicate.getByLabel('Copy Spawn Groups (3)')).toBeChecked()
    const spawnsIn = async (name: string) => (await page.request.get(base +
      '/spawn_2s?where=zone__' + name + '&includes=Spawnentries.NpcType')).json()
    const originals = await spawnsIn('befallen')
    const copies = await spawnsIn('copyzone')
    const originalGroups = new Set(originals.map((row: any) => row.spawngroup_id))
    expect(copies.every((row: any) => !originalGroups.has(row.spawngroup_id))).toBe(true)
    const npcIds = (rows: any[]) => rows.flatMap(row => row.spawnentries.map((entry: any) => entry.npc_id)).sort()
    expect(npcIds(copies)).toEqual(npcIds(originals))
    await duplicate.getByRole('button', { name: 'Done' }).click()
    await zone.getByRole('button', { name: 'Done' }).click()
    await page.getByRole('banner').getByRole('button', { name: /^New Befallen\b/ }).click()
    await expect(gameEditor(page).getByRole('region', { name: 'New Befallen map', exact: true })).toBeVisible()
    await zoneSearch(page).fill('copyzone')
    await page.getByRole('option', { name: 'New Befallen - copyzone', exact: true }).click()
    await open3DButton(page).click()
    await expect.poll(() => page.evaluate(() => (window as any).__spireSageLastZoneValidation?.zone),
      { timeout: 35000 }).toBe('copyzone')
    const scene = await page.evaluate(() => {
      const { ZoneController: zone, SpawnController: spawns } = (window as any).gameController
      return {
        hasGeometry: zone.scene.getMeshByName('zone').getTotalVertices() > 0,
        doors: zone.doorNode.getChildren().length,
        spawns: Object.values(spawns.spawns).map((row: any) => [row.spawnEntry.zone, row.spawnEntry.pathgrid]),
      }
    })
    expect(scene).toEqual({ hasGeometry: true, doors: 0, spawns: Array(3).fill(['copyzone', 0]) })
    expect(errors).toEqual([])
  })

  test('rescans client archives on Retry after a missing map is restored', async ({ page }) => {
    test.setTimeout(150000)
    const map = path.join(clientFixture, 'tox.s3d')
    test.skip(!fs.existsSync(map), 'requires the Toxxulia Forest archive')
    await withArchiveFixture(page, ['tox_chr.s3d'], async root => {
      await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(root))
      await zoneSearch(page).fill('tox')
      await page.getByRole('option', { name: / - tox$/ }).click()
      await open3DButton(page).click()
      await expect(page.getByText(/missing.*tox/i)).toBeVisible({ timeout: 60000 })
      await fs.promises.copyFile(map, path.join(root, 'tox.s3d'))
      await page.getByRole('button', { name: 'Retry', exact: true }).click()
      await openGameEditorMenu(page)
      await expect(page.getByRole('button', { name: 'Export GLB', exact: true })).toBeEnabled({ timeout: 30000 })
      await waitForRealZoneReadiness(page)
      expect(await visibleTerrain(page)).toBeTruthy()
    })
  })

  for (const archive of ['tox.s3d', 'convorteum.eqg']) {
    test(`reports a truncated ${archive} and reads the repaired map on Retry`, async ({ page }) => {
      test.setTimeout(150000)
      const zone = archive.split('.')[0]
      const layout = zone + '.zon'
      const needsLayout = archive.endsWith('.eqg')
      test.skip(needsLayout && !fs.existsSync(path.join(clientFixture, layout)), 'requires the external ZON file')
      await withArchiveFixture(page, [archive], async root => {
        const map = path.join(root, archive)
        // The PFS header remains intact, but its directory is missing.
        await fs.promises.truncate(map, 12)
        await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(root))
        await zoneSearch(page).fill(zone)
        await page.getByRole('option', { name: new RegExp(' - ' + zone + '$') }).click()
        await open3DButton(page).click()
        const repair = async (message: string, file: string, truncate = false) => {
          const error = page.getByText(message, { exact: true })
          await expect(error).toBeVisible({ timeout: 45000 })
          expect(await previewCacheFile(page, root, 'zones', zone + '.json')).toBeNull()
          const target = path.join(root, file)
          await fs.promises.copyFile(path.join(clientFixture, file), target)
          if (truncate) await fs.promises.truncate(target, (await fs.promises.stat(target)).size - 1)
          await page.getByRole('button', { name: 'Retry', exact: true }).click()
          await expect(error).toHaveCount(0)
        }
        await repair('Invalid or incomplete archive ' + archive, archive)
        if (needsLayout) {
          await repair('Missing zone file ' + layout, layout, true)
          await repair('Invalid or incomplete zone file ' + layout, layout)
        }
        await waitForRealZoneReadiness(page)
        expect(await visibleTerrain(page)).toBeTruthy()
      })
    })
  }

  test('frames markers below and beyond the Arena against nearby terrain without moving the target', async ({ page }) => {
    test.setTimeout(150000)
    await withArchiveFixture(page, ['arena.s3d', 'arena_obj.s3d'], async root => {
      await page.route('**/api/v1/doors?*', route => route.fulfill({ json: [] }))
      await enterDoorArchive(page, root, 'arena', 0)
      const views = await page.evaluate(() => {
        const { CameraController: view, ZoneController: zone } = (window as any).gameController
        // The original Arena has no floor below these two database placements.
        return [{ x: -506.56, y: -11.36, z: -9.83159 }, { x: 509.458, y: 46.6803, z: -929.454 }].map(point => {
          view.focusPlacement(point)
          const target = view.selectionView.selection.target
          const ray = view.camera.getForwardRay()
          ray.origin.copyFrom(target)
          target.subtractToRef(view.camera.position, ray.direction)
          ray.direction.normalize()
          ray.length = view.camera.maxZ
          return {
            centered: target.x === point.x && target.y === point.y + 1 && target.z === point.z,
            backdrop: zone.surfaceIntersections(ray, zone.getSurfaceMeshes()).some((hit: any) => hit.hit),
          }
        })
      })
      expect(views).toEqual(Array(2).fill({ centered: true, backdrop: true }))
    })
  })

  test('loads the static Butcherblock ship from the character archive alongside normal doors', async ({ page }) => {
    test.setTimeout(180000)
    await withArchiveFixture(page, ['butcher.s3d', 'butcher_obj.s3d', 'butcher_2_obj.s3d', 'butcher_chr.s3d'], async root => {
      await page.route('**/api/v1/doors?*', route => route.fulfill({
        json: [
          { id: 12878, doorid: 1, zone: 'butcher', name: 'SHIP', opentype: 55, size: 100,
            pos_x: 3146.31, pos_y: 2122.04, pos_z: -13.7109, version: 0, heading: 89, incline: 0 },
          { id: 12891, doorid: 2, zone: 'butcher', name: 'KALHSEDR', opentype: 0, size: 100,
            pos_x: 1200, pos_y: 1800, pos_z: 10, version: 0, heading: 0, incline: 0 },
        ],
      }))
      await enterDoorArchive(page, root, 'butcher', 2)
      expect(await previewCacheFile(page, root, 'objects', 'ship.glb')).toBeTruthy()
      expect(await page.evaluate(() => (window as any).gameController.ZoneController.doorNode.getChildren()
        .map((mesh: any) => mesh.metadata.doorModelName).sort())).toEqual(['kalhsedr', 'ship'])
    })
  })

  test('restores shared dungeon gates and exits without importing the donor zone', async ({ page }) => {
    test.setTimeout(150000)
    await withArchiveFixture(page, ['rujd.s3d', 'rujd_obj.s3d', 'rujb_obj.s3d', 'obequip_lexit.s3d'], async root => {
      const models = ['RUJPORTAL701E', 'RUJGATELEFT', 'RUJGATERIGHT']
      await page.route('**/api/v1/doors?*', route => route.fulfill({
        json: models.map((name, i) => ({
          id: 25128 + i, doorid: i + 1, name, zone: 'rujd', version: 0, opentype: [58, 0, 5][i],
          pos_x: -588, pos_y: 380 + i * 12, pos_z: -27, size: 100, heading: 0, incline: 0,
        })),
      }))
      await enterDoorArchive(page, root, 'rujd', models.length)
      for (const model of models) {
        expect(await previewCacheFile(page, root, 'objects', model.toLowerCase() + '.glb')).toBeTruthy()
      }
      expect(await previewCacheFile(page, root, 'objects', 'gkportal701e.glb')).toBeNull()
      expect(await previewCacheFile(page, root, 'zones', 'rujb.glb')).toBeNull()
    })
  })

  test('keeps both collision materials on saved doors and neither on a cancelled Play draft', async ({ page }) => {
    const { btn, action, errors } = await openSceneTools(page)
    // One solid panel and two separate collision triangles under different transforms.
    const data = Buffer.from(new Float32Array([0, 0, 0, 0, 2, 0, 0, 0, 1]).buffer)
    const glb = jsonGlb({
      asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1, 2] }],
      buffers: [{ uri: 'data:application/octet-stream;base64,' + data.toString('base64'), byteLength: data.length }],
      bufferViews: [{ buffer: 0, byteLength: data.length }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [0, 2, 1] }],
      nodes: [0, -2, 2].map((x, mesh) => ({ mesh, translation: [x, 0, 0] })),
      meshes: [0, 1, 2].map(material => ({ primitives: [{ attributes: { POSITION: 0 }, material }] })),
      materials: ['oak', 'left', 'right'].map((name, i) => ({ name, extras: { boundary: i > 0 } })),
    })
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    const count = () => page.evaluate(() => (window as any).gameController.ZoneController.boundaryMeshes.size)
    const initial = await count()
    const saved = await page.evaluate(async bytes => {
      const gc = (window as any).gameController
      const zone = gc.ZoneController
      const load = gc.loadEQGltfFile.bind(gc)
      gc.loadEQGltfFile = (folder: string, name: string) => folder === 'objects' && name === 'door1.glb'
        ? new Uint8Array(bytes).buffer : load(folder, name)
      const [mesh] = await zone.instantiateObjects('door1', [
        { x: 12, y: 1, z: 6, rotateX: 0, rotateY: 0, rotateZ: 0, scale: 1 },
      ], { editable: true })
      const hulls = mesh.getChildMeshes().filter((m: any) => zone.boundaryMeshes.has(m))
      const x = hulls.flatMap((h: any) => {
        const v = h.getVerticesData('position')
        const matrix = h.computeWorldMatrix(true)
        const V = mesh.position.constructor
        return Array.from({ length: v.length / 3 }, (_, i) =>
          V.TransformCoordinates(V.FromArray(v, i * 3), matrix).x)
      })
      mesh.dispose()
      return x.map(Math.round).sort((a: number, b: number) => a - b)
    }, [...glb])
    expect(saved).toEqual([10, 10, 10, 14, 14, 14])
    expect(await count()).toBe(initial)
    await btn('Place content').click()
    await action('Door')
    await expect.poll(() => page.evaluate(() => (window as any).gameController.ZoneController.pickingRaycast)).toBe(true)
    await page.mouse.click(735, 585)
    await page.getByRole('combobox', { name: 'Select Door' }).fill('door1')
    await page.getByRole('option', { name: /\bdoor1$/i }).first().click()
    await expect.poll(() => page.evaluate(() => (window as any).gameController.currentScene
      .getMeshByName('door-preview')?.getTotalVertices())).toBe(3)
    expect(await count()).toBe(initial)
    await btn('Close Doors').click()
    await expect(btn('Exit Play')).toBeVisible()
    expect(await count()).toBe(initial)
    expect(await page.evaluate(() => {
      const play = (window as any).gameController.CameraController.play
      return play.player.world.meshes.some((m: any) => m.isDisposed() || m.name === 'door-preview')
    })).toBe(false)
    expect(errors).toEqual([])
  })

  test('keeps collision-only faces separate from visible switches and releases them with the door', async ({ page }) => {
    test.setTimeout(180000)
    const files = ['potranquility.s3d', 'potranquility_obj.s3d', 'poknowledge_obj.s3d', 'povalor_obj.s3d']
    await withArchiveFixture(page, files, async root => {
      const models = ['INVISWITCH10', 'POVDOOR500', 'POKDOOR500']
      await page.route('**/api/v1/doors?*', route => route.fulfill({
        json: models.map((name, i) => ({
          id: 1 + i, doorid: i + 1, name, zone: 'potranquility', version: 0, opentype: [58, 2, 0][i],
          pos_x: 100, pos_y: 90 + i * 45, pos_z: 0, size: 100, heading: 64, incline: 0,
        })),
      }))
      await enterDoorArchive(page, root, 'potranquility', models.length)
      const result = await page.evaluate(() => {
        const zone = (window as any).gameController.ZoneController
        const actor = zone.doorNode.getChildren().find((m: any) => m.metadata.doorModelName === 'inviswitch10')
        const materials = actor.material.subMaterials ?? [actor.material]
        const overlay = actor.getChildMeshes().find((m: any) => zone.boundaryMeshes.has(m))
        const hidden = overlay && !overlay.isEnabled()
        zone.showBoundaries(true)
        const shown = overlay?.isEnabled() && overlay.material.wireframe &&
          !overlay.isPickable && !overlay.checkCollisions && !zone.getSurfaceMeshes().includes(overlay)
        zone.showBoundaries(false)
        // An oversized hidden collision surface must not pull focus off the visible switch.
        overlay.position.x += 1000
        const view = (window as any).gameController.CameraController
        view.focusPlacement(actor.position, { mesh: actor })
        const target = view.selectionView.selection.target
        const focused = target.equalsWithEpsilon(actor.getBoundingInfo().boundingBox.centerWorld, 0.001)
        const visible = actor.isEnabled() && actor.getTotalIndices() > 0 &&
          materials.every((m: any) => !m?.metadata?.gltf?.extras?.boundary)
        actor.dispose()
        return { hidden, shown, focused, visible, released: overlay?.isDisposed() && !zone.boundaryMeshes.has(overlay) }
      })
      expect(result).toEqual({ hidden: true, shown: true, focused: true, visible: true, released: true })
    })
  })

  test('retries only failed door writes and keeps later actors from the same archive', async ({ page }) => {
    test.setTimeout(180000)
    await withArchiveFixture(page, ['iceclad.s3d', 'iceclad_obj.s3d', 'iceclad_2_obj.s3d'], async root => {
      const names = ['ICROCK202A', 'ICROCK202C', 'ICROCK203C', 'ICROCK205C']
      await page.route('**/api/v1/doors?*', route => route.fulfill({
        json: names.map((name, i) => ({
          id: i + 1, doorid: i + 1, name, zone: 'iceclad', version: 0, opentype: 58, size: 100,
          pos_x: i * 50, pos_y: 100, pos_z: 10, heading: 0, incline: 0,
        })),
      }))
      await enterDoorArchive(page, root, 'iceclad', names.length)
      await page.goto('about:blank')
      // Restore four missing actors with a second archive available for retries.
      await fs.promises.copyFile(path.join(root, 'iceclad_2_obj.s3d'), path.join(root, 'iceclad_3_obj.s3d'))
      for (const name of names) {
        const params = new URLSearchParams({ root, path: path.join(root, 'eqsage', 'objects', name.toLowerCase() + '.glb') })
        expect((await page.request.delete(`${previewBaseUrl}/api/v1/app/sage-fs/delete-file?${params}`)).ok()).toBeTruthy()
      }
      await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(root))
      await page.waitForFunction(() => (window as any).__spireSageRootFileSystemHandle)
      await page.evaluate(() => {
        const dir = Object.getPrototypeOf((window as any).__spireSageRootFileSystemHandle)
        const get = dir.getFileHandle
        const writes: string[] = []
        ;(window as any).actorWrites = writes
        dir.getFileHandle = async function (name: string, options: any) {
          const handle = await get.call(this, name, options)
          if (options?.create && /^icrock.*\.glb$/.test(name)) {
            writes.push(name)
            if (writes.length === 1) throw new DOMException('Unavailable destination', 'NotFoundError')
            if (writes.length === 3) handle.createWritable = async () => { throw new Error('Write failed') }
          }
          return handle
        }
      })
      await zoneSearch(page).fill('iceclad')
      await page.getByRole('option', { name: / - iceclad$/ }).click()
      await open3DButton(page).click()
      await waitForRealZoneReadiness(page)
      const writes: string[] = await page.evaluate(() => (window as any).actorWrites)
      expect(writes.slice(0, 4).sort()).toEqual(names.map(n => n.toLowerCase() + '.glb'))
      expect(writes.slice(4)).toEqual([writes[0], writes[2]])
      expect(await page.evaluate(() => (window as any).__spireSageDoorStats)).toMatchObject({
        pass: true, sceneDoorCount: names.length, missingModels: [],
      })
    })
  })

  test('repairs only missing door actors from a secondary archive and reuses them on return', async ({ page }) => {
    test.setTimeout(180000)
    await withArchiveFixture(page, ['iceclad.s3d', 'iceclad_obj.s3d', 'iceclad_2_obj.s3d'], async root => {
      const actors = ['ICROCK202A', 'ICROCK202C', 'ICROCK205C']
      await page.route('**/api/v1/doors?*', route => route.fulfill({
        json: actors.map((name, i) => ({
          id: i + 1, doorid: i + 1, name, zone: 'iceclad', version: 0, opentype: 58, size: 100,
          pos_x: i * 50, pos_y: 100, pos_z: 10, heading: 0, incline: 0,
        })),
      }))
      const enter = () => enterDoorArchive(page, root, 'iceclad', actors.length)
      await enter()
      await page.goto('about:blank')
      const missing = [['objects', 'icrock202a.glb'], ['objects', 'icrock202c.glb']]
      if (process.env.SAGE_PREVIEW_PLACEHOLDER_TEXTURES !== '1' && process.env.SAGE_PREVIEW_FULL_TEXTURES !== '0') {
        missing.push(['textures', 'icsnow1.png'])
      }
      for (const parts of missing) {
        expect(await previewCacheFile(page, root, ...parts)).toBeTruthy()
        const params = new URLSearchParams({ root, path: path.join(root, 'eqsage', ...parts) })
        expect((await page.request.delete(`${previewBaseUrl}/api/v1/app/sage-fs/delete-file?${params}`)).ok()).toBeTruthy()
        expect(await previewCacheFile(page, root, ...parts)).toBeNull()
      }

      const archives: string[] = []
      const saved: string[] = []
      page.on('request', request => {
        const url = new URL(request.url())
        const name = path.basename((url.searchParams.get('path') ?? '').replaceAll('\\', '/'))
        if (url.pathname.endsWith('/read-file') && /^iceclad.*\.s3d$/.test(name)) archives.push(name)
        if (url.pathname.endsWith('/write-file') && name.endsWith('.glb')) saved.push(name)
      })
      await enter()
      expect(saved.sort()).toEqual(['icrock202a.glb', 'icrock202c.glb'])
      expect(archives).not.toContain('iceclad.s3d')
      expect(archives.filter(name => name === 'iceclad_2_obj.s3d')).toHaveLength(1)
      for (const parts of missing) expect(await previewCacheFile(page, root, ...parts)).toBeTruthy()
      saved.length = archives.length = 0
      await enter()
      expect(saved).toEqual([])
      expect(archives).toEqual([])
    })
  })

  test('rebuilds incomplete cached terrain and reads a healthy zone GLB only once', async ({ page }) => {
    test.setTimeout(150000)
    await withArchiveFixture(page, ['tox.s3d'], async root => {
      let archiveReads = 0
      let geometryReads = 0
      page.on('request', request => {
        const url = new URL(request.url())
        if (!url.pathname.endsWith('/read-file')) return
        const name = url.searchParams.get('path') ?? ''
        if (name.endsWith('tox.s3d')) archiveReads++
        if (name.endsWith('tox.glb')) geometryReads++
      })
      const enter = async () => {
        await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(root))
        // Exercise the 3D cache without starting a separate zone map read.
        await enterZoneByName(page, 'tox', 'Toxxulia Forest - tox')
        await waitForRealZoneReadiness(page)
        expect(await visibleTerrain(page)).toBeTruthy()
      }
      await enter()
      const glb = await previewCacheFile(page, root, 'zones', 'tox.glb')
      const params = new URLSearchParams({ root, path: path.join(root, 'eqsage', 'zones', 'tox.glb') })
      const emptyScene = jsonGlb({
        asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes: [{ name: 'zone-tox' }],
      })
      for (const data of [glb!.subarray(0, 12), emptyScene]) {
        const previousReads = archiveReads
        const response = await page.request.post(`${previewBaseUrl}/api/v1/app/sage-fs/write-file?${params}`, { data })
        expect(response.ok()).toBe(true)
        await enter()
        expect(archiveReads).toBeGreaterThan(previousReads)
        expect((await previewCacheFile(page, root, 'zones', 'tox.glb'))?.length).toBe(glb!.length)
      }
      const repairedReads = archiveReads
      geometryReads = 0
      await enter()
      expect(archiveReads).toBe(repairedReads)
      expect(geometryReads).toBe(1)
    })
  })

  test('leaving an in-flight conversion does not send its files into the next client', async ({ page }) => {
    test.setTimeout(75000)
    await withArchiveFixture(page, ['global_obj.s3d', 'befallen.s3d'], async first => {
      await withArchiveFixture(page, ['tox.s3d', 'tox_chr.s3d'], async second => {
        // Only the first client has the shared object archive. Delay it until
        // the second client's map is open to simulate a slow disk.
        const mutations: string[] = []
        const errors: string[] = []
        let release!: () => void
        let started!: () => void
        const held = new Promise<void>(resolve => { release = resolve })
        const reached = new Promise<void>(resolve => { started = resolve })
        await page.route('**/sage-fs/read-file?*', async route => {
          if (new URL(route.request().url()).searchParams.get('path')?.endsWith('/global_obj.s3d')) {
            started()
            await held
          }
          await route.continue()
        })
        await page.goto(previewBaseUrl + '/')
        page.on('pageerror', error => errors.push(error.message))
        page.on('request', request => {
          const url = new URL(request.url())
          if (url.pathname.endsWith('/write-file')) mutations.push((url.searchParams.get('path') ?? '').replaceAll('\\', '/'))
        })
        const home = page.getByRole('link', { name: /\bGame Editor$/ })
        const zone = zoneSearch(page)
        try {
          await page.evaluate(value => localStorage.setItem('eqdir', value), first)
          await home.click()
          await zone.fill('befallen')
          await page.getByRole('option', { name: 'Befallen - befallen', exact: true }).click()
          await open3DButton(page).click()
          await reached
          await page.goBack()
          await expect(home).toBeVisible()
          await page.evaluate(value => localStorage.setItem('eqdir', value), second)
          await home.click()
          await expect(zone).toBeVisible()
        } finally {
          release()
        }
        await zone.fill('tox')
        await page.getByRole('option', { name: /Toxxulia Forest - tox$/ }).click()
        await open3DButton(page).click()
        await waitForRealZoneReadiness(page)
        expect(mutations.filter(name => /\/(?:poktele\d+\.png|global-objects\.json)$/i.test(name))).toEqual([])
        expect(await previewCacheFile(page, second, 'data', 'global-objects.json')).toBeNull()
        expect(errors).toEqual([])
      })
    })
  })

  test('a new client after browser Back reads and converts its own zone files', async ({ page }) => {
    await withArchiveFixture(page, [
      'befallen.s3d', 'befallen_obj.s3d', 'befallen_chr.s3d', 'global_obj.s3d', 'global_chr.s3d',
      'globalerf_chr.s3d', 'globaldam_chr.s3d', 'globaldwf_chr.s3d',
    ], async root => {
      const errors = await openBefallen(page, { fromHome: true })
      await page.goBack()
      const home = page.getByRole('link', { name: /\bGame Editor$/ })
      await expect(home).toBeVisible()
      const reads = new Set<string>()
      const writes = new Set<string>()
      page.on('request', request => {
        const url = new URL(request.url())
        if (!url.pathname.includes('/sage-fs/')) return
        const dir = url.searchParams.get('root')
        if (!dir) return
        if (url.pathname.endsWith('/write-file')) writes.add(dir)
        if (url.pathname.endsWith('/read-file')) reads.add(dir)
      })
      await page.evaluate(value => localStorage.setItem('eqdir', value), root)
      await home.click()
      await zoneSearch(page).fill('befallen')
      await page.getByRole('option', { name: 'Befallen - befallen', exact: true }).click()
      await open3DButton(page).click()
      await waitForRealZoneReadiness(page)
      expect([...reads]).toEqual([root.replaceAll('\\', '/')])
      expect([...writes]).toEqual([root.replaceAll('\\', '/')])
      expect(await previewCacheFile(page, root, 'zones', 'befallen.glb')).toBeTruthy()
      expect(await page.evaluate(() => (window as any).__spireSageSpawnStats)).toMatchObject({
        requested: 3, loaded: 3, fallbackCount: 0, missingAssetCount: 0, unresolvedModelCount: 0,
      })
      expect(errors).toEqual([])
    })
  })

  test('opens a populated cold zone without bulk importing unrelated global characters', async ({ page }) => {
    test.setTimeout(120000)
    await withArchiveFixture(page, [
      'befallen.s3d', 'befallen_obj.s3d', 'befallen_chr.s3d', 'global_obj.s3d', 'global_chr.s3d',
      'globalerf_chr.s3d', 'globaldam_chr.s3d', 'globaldwf_chr.s3d', 'globalgnm_chr.s3d',
    ], async root => {
      const reads: string[] = []
      page.on('request', request => {
        const file = new URL(request.url()).searchParams.get('path')?.split('/').pop()
        if (request.method() === 'GET' && file?.endsWith('.s3d')) reads.push(file)
      })
      await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(root))
      await zoneSearch(page).fill('befallen')
      await page.getByRole('option', { name: 'Befallen - befallen', exact: true }).click()
      await open3DButton(page).click()
      await waitForRealZoneReadiness(page)
      expect(reads).not.toContain('globalgnm_chr.s3d')
      expect(await previewCacheFile(page, root, 'data', 'global.json')).toBeNull()
      expect(await page.evaluate(() => (window as any).__spireSageSpawnStats)).toMatchObject({
        requested: 3, loaded: 3, fallbackCount: 0, missingAssetCount: 0, unresolvedModelCount: 0,
      })
      for (const code of ['erf', 'dam', 'dwf']) {
        expect(reads).toContain('global' + code + '_chr.s3d')
        expect(await previewCacheFile(page, root, 'models', code + '.glb')).toBeTruthy()
      }
    })
  })

  test('leaves time for textures after a slow frame and draws a replacement immediately', async ({ page }) => {
    const errors = await openBefallen(page)
    const frames = await page.evaluate(() => {
      const game = (window as any).gameController
      const scene = game.currentScene
      const pending = game.SpawnController.spawnUpdates
      const render = scene.render
      const now = performance.now
      const draws: number[] = []
      const tick = (ms: number) => {
        performance.now = () => ms
        game.renderLoop()
      }
      try {
        scene.render = () => draws.push(performance.now())
        tick(1000)
        pending.set(-1, {})
        tick(1220) // GPU work delayed this callback. Yield to the new textures.
        tick(1360) // Keep animating the scene while the model loads.
        tick(1580)
        pending.delete(-1)
        tick(1590) // Model ready before the next scheduled draw.
        return draws
      } finally {
        pending.delete(-1)
        scene.render = render
        performance.now = now
      }
    })
    expect(frames).toEqual([1000, 1360, 1590])
    expect(errors).toEqual([])
  })

  test('selects the requested Iksar rig before cached namesakes or the other gender', async ({ page }) => {
    test.setTimeout(120000)
    await withArchiveFixture(page, [
      'kaesora.s3d', 'kaesora_obj.s3d', 'kaesora_chr.s3d', 'global_chr.s3d',
      'globalikm_chr.s3d', 'globalikf_chr.s3d', 'globaldwf_chr.s3d', 'globalhum_chr.s3d',
    ], async root => {
      await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(root))
      await zoneSearch(page).fill('kaesora')
      await page.getByRole('option', { name: / - kaesora$/ }).click()
      await open3DButton(page).click()
      await waitForRealZoneReadiness(page)
      // This client has no Befallen assets. The preview must use a local door.
      expect(await page.evaluate(() => (window as any).__spireSageDoorStats)).toMatchObject({
        pass: true, requested: 1, sceneDoorCount: 1, missingModels: [],
      })
      // The zone archive has already supplied ICN, a different race named Iksar.
      expect(await previewCacheFile(page, root, 'models', 'icn.glb')).toBeTruthy()
      const parts = () => page.evaluate(() => {
        const scene = (window as any).gameController.ZoneController.scene
        const root = scene.meshes.find((m: any) => m.name === 'Sage Validation Iksar kaesora')
        return root?.getChildMeshes().map((m: any) => m.name) ?? []
      })
      expect(await parts()).toContainEqual(expect.stringMatching(/^IKM/i))
      await chooseGameEditorMenuItem(page, 'Spawns')
      await page.getByRole('row').filter({ hasText: 'Sage Validation Iksar' })
        .getByRole('button', { name: 'Edit', exact: true }).click()
      await openSpawnDetails(page)
      await page.getByRole('button', { name: 'Edit NPC', exact: true }).click()
      const dialog = page.getByRole('dialog')
      await dialog.getByRole('combobox').click()
      await page.getByRole('option', { name: 'Female', exact: true }).click()
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await expect.poll(parts, { timeout: 30000 }).toContainEqual(expect.stringMatching(/^IKF/i))
      expect(await page.evaluate(() => (window as any).gameController.SpawnController
        .resolveAvailableSpawnModel({ race: 139, gender: 2 }))).toBe('icn')
    })
  })

  test('opens a cold zone with shared scenery and converts global characters only on demand', async ({ page }) => {
    test.setTimeout(180000)
    await withArchiveFixture(page, ['tox.s3d', 'global_obj.s3d', 'globalhum_chr.s3d'], async root => {
      const url = previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(root)
      const reads: string[] = []
      page.on('request', request => {
        const file = new URL(request.url()).searchParams.get('path')?.split('/').pop()
        if (request.method() === 'GET' && file?.endsWith('.s3d')) reads.push(file)
      })
      for (let visit = 0; visit < 2; visit++) {
        await page.goto(url)
        await zoneSearch(page).fill('tox')
        await page.getByRole('option', { name: / - tox$/ }).click()
        await open3DButton(page).click()
        await waitForRealZoneReadiness(page)
        await expect(page.getByRole('dialog')).toHaveCount(0)
        expect(reads).not.toContain('globalhum_chr.s3d')
        expect(await previewCacheFile(page, root, 'objects', 'poktele500.glb')).toBeTruthy()
        expect(await previewCacheFile(page, root, 'data', 'global.json')).toBeNull()
      }
      expect(reads.filter(file => file === 'global_obj.s3d')).toHaveLength(1)
      await page.goto(url + '&sageModelReview=1&sageModel=hum')
      await page.waitForFunction(() => (window as any).__spireSageModelReview?.ready, null, { timeout: 60000 })
      expect(await page.evaluate(() => (window as any).__spireSageModelReview.diagnostics.pass)).toBe(true)
      expect(reads).toContain('globalhum_chr.s3d')
      expect(await previewCacheFile(page, root, 'models', 'hum.glb')).toBeTruthy()
    })
  })

  test('rebuilds obsolete characters before reading their textures and keeps the cache when the archive is gone', async ({ page }) => {
    test.setTimeout(180000)
    await withArchiveFixture(page, ['globalhum_chr.s3d', 'tox.s3d'], async root => {
      const url = previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(root) + '&sageModelReview=1&sageModel=hum'
      const open = async () => {
        await page.goto(url)
        await page.waitForFunction(() => (window as any).__spireSageModelReview?.ready, null, { timeout: 60000 })
        expect(await page.evaluate(() => (window as any).__spireSageModelReview.diagnostics)).toMatchObject({
          pass: true, resolvedModel: 'hum',
        })
      }
      await open()
      const legacy = (await previewCacheFile(page, root, 'models', 'hum.glb'))!
      // Change only the JSON version, leaving the binary offsets intact.
      const json = legacy.toString('utf8', 20, 20 + legacy.readUInt32LE(12))
      const tag = /"spireCharacterModelCacheVersion":\d+/.exec(json)![0]
      legacy.write(tag.replace(/\d+$/, digits => '0'.padEnd(digits.length)), legacy.indexOf(tag))
      const serveLegacy = () => page.route('**/sage-fs/read-file**hum.glb*',
        route => route.fulfill({ body: legacy, contentType: 'application/octet-stream' }), { times: 1 })
      const reads: string[] = []
      const writes: string[] = []
      page.on('request', request => {
        const url = new URL(request.url())
        const file = url.searchParams.get('path')?.split('/').pop()
        if (file && request.method() === 'GET' && /^(globalhum_chr\.s3d|hum.*\.png)$/i.test(file)) reads.push(file)
        if (file && request.method() === 'POST' && url.pathname.endsWith('/write-file')) writes.push(file)
      })
      await serveLegacy()
      await open()
      expect(reads[0]).toBe('globalhum_chr.s3d')
      // A regenerated texture can be hydrated from the read cache. Check the
      // actual writes and the restored version instead of requiring another GET.
      expect(writes).toContain('humch0003.png')
      expect(writes.indexOf('hum.glb')).toBeGreaterThan(writes.indexOf('humch0003.png'))
      expect((await previewCacheFile(page, root, 'models', 'hum.glb'))!.includes(tag)).toBe(true)

      await fs.promises.unlink(path.join(root, 'globalhum_chr.s3d'))
      reads.length = 0
      await serveLegacy()
      await open()
      expect(reads[0]).toMatch(/\.png$/)
    })
  })

  test('loads tiled Arcstone terrain and props when the EQTZP header omits VERSION', async ({ page }) => {
    test.setTimeout(180000)
    await withArchiveFixture(page, ['arcstone.eqg'], async root => {
      await page.addInitScript(() => {
        localStorage.setItem('eqsage-embed-options', JSON.stringify({ loadStaticObjects: true }))
      })
      await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(root))
      await zoneSearch(page).fill('arcstone')
      await page.getByRole('option', { name: / - arcstone$/ }).click()
      await open3DButton(page).click()
      await waitForRealZoneReadiness(page)
      const rendered = await page.evaluate(() => {
        const editor = (window as any).gameController.ZoneController
        return {
          props: editor.objectContainer.getChildMeshes(true).length,
          triangles: Array.from<any>(editor.terrainMeshes).reduce((n, m) => n + m.getTotalIndices() / 3, 0),
        }
      })
      expect(rendered.props).toBeGreaterThan(150)
      expect(rendered.triangles).toBeGreaterThan(600000)
    })
  })

  for (const zone of ['oldcommons', 'convorteum']) {
    test(`converts ${zone} with its scenery, non-solid layers and a reusable terrain cache`, async ({ page }) => {
      test.setTimeout(300000)
      const archive = zone + '.eqg'
      await withArchiveFixture(page, [archive, zone + '.zon'], async root => {
        const errors: string[] = []
        let reads = 0
        let abortedWrites = 0
        page.on('requestfailed', request => {
          if (new URL(request.url()).pathname.endsWith('/write-file')) abortedWrites++
        })
        page.on('pageerror', error => errors.push(error.message))
        page.on('request', request => {
          const url = new URL(request.url())
          if (url.pathname.endsWith('/read-file') && url.searchParams.get('path')?.endsWith(archive)) reads++
        })
        await page.addInitScript(() => {
          localStorage.setItem('eqsage-embed-options', JSON.stringify({ loadStaticObjects: true }))
        })
        const enter = async () => {
          await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(root))
          await zoneSearch(page).fill(zone)
          await page.getByRole('option', { name: new RegExp(' - ' + zone + '$') }).click()
          await open3DButton(page).click()
          await waitForRealZoneReadiness(page)
          await expect(page.getByRole('dialog')).toHaveCount(0)
          return page.evaluate(() => {
            const editor = (window as any).gameController.ZoneController
            const props: any[] = editor.objectContainer.getChildMeshes(true)
            const overlays = [...editor.boundaryMeshes, ...editor.effectMeshes]
            const surfaces = new Set(editor.getSurfaceMeshes())
            const camera = editor.scene.activeCamera
            return {
              props: props.length,
              instances: props.filter(m => m.isAnInstance).length,
              outside: props.filter(m => m.isEnabled() && m.isVisible && !camera.isInFrustum(m)).length,
              pickable: overlays.filter(m => m.isPickable || surfaces.has(m)).length,
              sheets: Array.from<any>(editor.effectMeshes).filter(m => m.isEnabled() && m.visibility > 0).length,
              barriers: Array.from<any>(editor.boundaryMeshes).filter(m => !m.isEnabled()).length,
              untextured: Array.from<any>(editor.terrainMeshes)
                .flatMap(m => m.material?.subMaterials ?? [m.material])
                .filter(material => !material?.albedoTexture?.isReady()).length,
            }
          })
        }
        const first = await enter()
        expect(first).toMatchObject({ outside: 0, pickable: 0, untextured: 0 })
        expect(first.props).toBeGreaterThan(zone === 'oldcommons' ? 3000 : 900)
        expect(first.instances).toBeGreaterThan(first.props * 0.7)
        expect(first.sheets).toBeGreaterThan(0)
        if (zone === 'oldcommons') {
          expect(first.barriers).toBeGreaterThan(0)
        } else {
          // Thousands of unused materials used to expand to over 2 GB of
          // repeated image data when the loader resolved external textures.
          const bytes = await previewCacheFile(page, root, 'zones', zone + '.glb')
          expect(bytes!.length).toBeLessThan(10 * 1024 * 1024)
          const gltf = JSON.parse(bytes!.subarray(20, 20 + bytes!.readUInt32LE(12)).toString())
          expect(gltf.materials.length).toBeLessThan(20)
        }
        const initialReads = reads
        expect(initialReads).toBeGreaterThan(0)
        expect(await enter()).toEqual(first)
        expect(reads).toBe(initialReads)
        expect(abortedWrites).toBe(0)
        expect(errors).toEqual([])
      })
    })
  }

  test('loads terrain and local sounds without the optional MP3 index', async ({ page }) => {
    test.setTimeout(120000)
    const files = ['erudsxing.s3d', 'erudsxing_sndbnk.eff', 'erudsxing_sounds.eff']
    await withArchiveFixture(page, files, async root => {
      await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(root))
      await zoneSearch(page).fill('erudsxing')
      await page.getByRole('option', { name: / - erudsxing$/ }).click()
      await open3DButton(page).click()
      await waitForRealZoneReadiness(page)
      expect(await visibleTerrain(page)).toBeTruthy()
      const metadata = await previewCacheFile(page, root, 'zones', 'erudsxing.json')
      const sounds = JSON.parse(metadata!.toString()).sounds.map((sound: any) => sound.soundFile)
      expect(sounds).toEqual(expect.arrayContaining(['erudsxing.xmi', 'ocean.wav']))
    })
  })

  test('shows the ocean above the seabed without intercepting terrain picks', async ({ page }) => {
    test.skip(!fs.existsSync(path.join(clientFixture, 'eqsage', 'zones', 'erudsxing.glb')),
      'requires Erud’s Crossing and its animated water textures')
    test.setTimeout(150000)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    trackGpuErrors(page, errors)
    if (webgpuChannel) await page.addInitScript(() => {
      localStorage.setItem('eqsage-embed-options', JSON.stringify({ webgpu: true }))
    })
    await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(clientFixture))
    await zoneSearch(page).fill('erudsxing')
    await page.getByRole('option', { name: / - erudsxing$/ }).click()
    await open3DButton(page).click()
    await waitForRealZoneReadiness(page)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const surface = () => page.evaluate(() => {
      const zone = (window as any).gameController.ZoneController
      const meshes = Array.from<any>(zone.effectMeshes)
      const texture = meshes[0]?.material.albedoTexture
      return {
        visible: meshes.filter(m => m.isEnabled() && m.isVisible && m.visibility).length,
        solid: meshes.some(m => m.isPickable || zone.getSurfaceMeshes().includes(m)),
        // The material keeps its texture wrapper and swaps the GPU frame.
        frame: texture?.getInternalTexture()?.uniqueId, ready: texture?.isReady(),
      }
    })
    const first = await surface()
    expect(await page.evaluate(() => (window as any).gameController.engine.isWebGPU)).toBe(Boolean(webgpuChannel))
    expect(first.visible).toBeGreaterThan(0)
    expect(first.solid).toBe(false)
    expect(first.frame).toEqual(expect.any(Number))
    await expect.poll(async () => {
      const next = await surface()
      return next.ready && typeof next.frame === 'number' && next.frame !== first.frame
    }).toBe(true)
    const terrain = await visibleTerrain(page)
    const settings = page.getByRole('dialog', { name: 'Settings' })
    const open = () => chooseGameEditorMenuItem(page, 'Settings')
    const water = settings.getByRole('checkbox', { name: 'Water and Effects' })
    const done = () => settings.getByRole('button', { name: 'Done' }).click()
    await open()
    await water.uncheck()
    await done()
    await expect.poll(async () => (await surface()).visible).toBe(0)
    expect(await visibleTerrain(page)).toEqual(terrain)
    await open()
    await settings.getByRole('checkbox', { name: 'Disable Animations' }).check()
    await water.check()
    await done()
    const paused = await surface()
    expect(paused).toMatchObject({ ready: true, visible: first.visible, solid: false })
    await page.waitForTimeout(350)
    expect(await surface()).toEqual(paused)
    // Translucent water should blend with the seabed, never the page behind the canvas.
    const canvas = page.locator('#renderCanvas')
    const { width, height } = page.viewportSize()!
    const clip = { x: Math.floor(width * 0.4), y: Math.floor(height * 0.55), width: 40, height: 40 }
    const sample = async (background: string) => {
      await canvas.evaluate((el, color) => { el.style.backgroundColor = color }, background)
      return page.screenshot({ clip })
    }
    const red = await sample('red')
    const blue = await sample('blue')
    await canvas.evaluate(el => { el.style.removeProperty('background-color') })
    expect(red.equals(blue)).toBe(true)
    const layers = () => page.evaluate(() => {
      const zone = (window as any).gameController.ZoneController
      const boundaries = Array.from<any>(zone.boundaryMeshes)
      const boxes = zone.regionNode.getChildMeshes()
      const enabled = (mesh: any) => mesh.isEnabled() && mesh.isVisible
      return {
        boundaries: boundaries.filter(enabled).length,
        regions: boxes.filter(enabled).reduce((sum: number, mesh: any) =>
          sum + (mesh.thinInstanceCount || 1), 0),
        sourceCount: zone.metadata.regions.length,
        meshes: boxes.filter(enabled).length,
        wireframe: boundaries.every(mesh => mesh.material.wireframe && mesh.material.alpha > 0),
        solid: [...boxes, ...boundaries].some(mesh => mesh.isPickable || zone.getSurfaceMeshes().includes(mesh)),
        camera: zone.scene.activeCamera.position.asArray(),
      }
    })
    const initial = await layers()
    expect(initial).toMatchObject({ boundaries: 0, regions: 0 })
    await open()
    const regions = settings.getByRole('checkbox', { name: 'Show Regions' })
    const boundaries = settings.getByRole('checkbox', { name: 'Collision Boundaries' })
    await boundaries.check()
    await regions.check()
    await expect.poll(async () => (await layers()).regions, { timeout: 30000 }).toBeGreaterThan(0)
    const shown = await layers()
    expect(shown.boundaries).toBeGreaterThan(0)
    expect(shown).toMatchObject({
      wireframe: true, solid: false, camera: initial.camera, regions: shown.sourceCount, meshes: 1,
    })
    await regions.uncheck()
    await boundaries.uncheck()
    await done()
    await expect.poll(layers).toEqual({ ...initial, sourceCount: shown.sourceCount })
    expect(errors).toEqual([])
  })

  test('keeps material-only collision meshes out of the merged terrain in Crushbone', async ({ page }) => {
    test.skip(!fs.existsSync(path.join(clientFixture, 'eqsage', 'zones', 'crushbone.glb')),
      'requires Crushbone with its sky collision mesh')
    test.setTimeout(120000)
    await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(clientFixture))
    await zoneSearch(page).fill('crushbone')
    await page.getByRole('option', { name: / - crushbone$/ }).click()
    await open3DButton(page).click()
    await waitForRealZoneReadiness(page)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const state = await page.evaluate(() => {
      const zone = (window as any).gameController.ZoneController
      const boundaries = Array.from<any>(zone.boundaryMeshes)
      const terrain = Array.from<any>(zone.terrainMeshes)
      return {
        count: boundaries.length,
        hidden: boundaries.every(mesh => !mesh.isEnabled()),
        waterWallsSolid: terrain.some(mesh => (mesh.material?.subMaterials ?? [mesh.material])
          .some((material: any) => /^waterwalls1$/i.test(material?.name))),
        merged: terrain.flatMap(mesh => mesh.material?.subMaterials ?? [mesh.material])
          .filter(material => material?.wireframe).map(material => material.name),
        disposed: boundaries.filter(mesh => mesh.isDisposed()).map(mesh => mesh.name),
      }
    })
    expect(state.count).toBeGreaterThan(0)
    expect(state).toMatchObject({ hidden: true, waterWallsSolid: true, merged: [], disposed: [] })
  })

  test('preserves the distant NPC glow without washing out a focused character', async ({ page }) => {
    const errors = await openBefallen(page)
    await chooseGameEditorMenuItem(page, 'Settings')
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('checkbox', { name: 'NPC Glow' }).check()
    await settings.getByRole('button', { name: 'Done' }).click()
    const brightness = () => page.evaluate(() => {
      const { currentScene: scene, SpawnController: actors } = (window as any).gameController
      const glow = scene.effectLayers.find((layer: any) => layer.name === 'glow')
      const actor = Object.values(actors.spawns).find((row: any) => /^dw[fm]$/i.test(row.modelName))
      if (!glow || !actor) return []
      const body = scene.meshes.filter((mesh: any) => mesh.babylonSpawn === actor &&
        mesh.isEnabled() && mesh.isVisible && mesh.getTotalVertices())
      return body.map((mesh: any) => {
        const rgb = mesh.position.clone()
        glow.customEmissiveColorSelector(mesh, null, null, rgb)
        return Math.max(...rgb.asArray())
      })
    })
    await expect.poll(async () => (await brightness()).length).toBeGreaterThan(1)
    expect(new Set(await brightness())).toEqual(new Set([1]))
    await chooseGameEditorMenuItem(page, 'Spawns')
    await page.getByRole('row').filter({ hasText: 'Dwarf' }).getByRole('button', { name: 'Edit' }).click()
    await openSpawnDetails(page)
    await page.getByRole('button', { name: 'Focus spawn' }).click()
    await expect.poll(async () => Math.max(...await brightness())).toBeLessThan(0.25)
    const close = await brightness()
    expect(close.length).toBeGreaterThan(1)
    expect(Math.min(...close)).toBeGreaterThan(0)
    expect(new Set(close).size).toBe(1)
    expect(errors).toEqual([])
  })

  test('applies live scene settings, remembers distances and stops the renderer on exit', async ({ page }) => {
    await page.addInitScript(() => {
      if (!sessionStorage.getItem('corrupt-once')) {
        localStorage.setItem('recent-zones', '{')
        localStorage.setItem('eqsage-embed-options', '{')
        sessionStorage.setItem('corrupt-once', '1')
      }
    })
    const errors = await openBefallen(page)
    const settings = page.getByRole('dialog', { name: 'Settings' })
    const open = async () => {
      await chooseGameEditorMenuItem(page, 'Settings')
    }
    const toggle = (name: string) => settings.getByRole('checkbox', { name, exact: true }).click()
    const slider = (name: string) => settings.getByRole('slider', { name, exact: true })
    const status = () => page.evaluate(() => {
      const { ZoneController: zone, SpawnController: actors, CameraController: { camera } } = (window as any).gameController
      return {
        enabled: actors.zoneSpawnsNode?.isEnabled(), loaded: Object.keys(actors.spawns).length,
        visible: Object.values(actors.spawns).filter((row: any) => row.rootNode.isEnabled()).length,
        glow: zone.scene.effectLayers?.length ?? 0, regions: zone.regionNode.isEnabled(),
        speed: camera.speed, clip: camera.maxZ, animating: zone.scene.animationsEnabled,
      }
    })
    await open()
    const baseline = await status()
    expect(baseline).toMatchObject({ visible: 3, glow: 0, animating: true, regions: false })
    await toggle('Show Spawns')
    await expect.poll(status).toMatchObject({ loaded: 3, visible: 0, enabled: false })
    await toggle('Show Spawns')
    await expect.poll(status).toEqual(baseline)
    await toggle('Show Regions')
    await toggle('Disable Animations')
    await expect.poll(status).toMatchObject({ regions: true, animating: false })
    await toggle('Show Regions')
    await toggle('Disable Animations')
    for (let n = 0; n < 2; n++) {
      await toggle('NPC Glow')
      await expect.poll(status).toMatchObject({ glow: 1 })
      await toggle('NPC Glow')
      await expect.poll(status).toEqual(baseline)
    }
    await slider('Camera Fly Speed').press('ArrowRight')
    await slider('Clip Plane').press('End')
    await slider('Spawn Distance').press('Home')
    await expect.poll(status).toMatchObject({ speed: baseline.speed + 0.25, clip: 30000, visible: 0 })
    await slider('Spawn Distance').press('End')
    await slider('Spawn Distance').press('ArrowLeft')
    await expect.poll(status).toMatchObject({ visible: 3 })
    await toggle('Show Spawns')
    await settings.getByRole('button', { name: 'Done' }).click()
    const engine = await page.evaluateHandle(() => (window as any).gameController.engine)
    expect(await engine.evaluate(e => e.activeRenderLoops.length)).toBe(1)
    await page.getByRole('button', { name: 'Game Editor menu', exact: true }).click()
    await page.getByRole('button', { name: 'Back to map', exact: true }).click()
    await expect(zoneSearch(page)).toBeVisible()
    await expect.poll(() => page.evaluate(() => {
      const runtime = (window as any).gameController
      return [runtime.engine, runtime.currentScene, runtime.CameraController.camera, runtime.canvas]
    })).toEqual([null, null, null, null])
    expect(await engine.evaluate(e => e.activeRenderLoops.length)).toBe(0)
    await engine.dispose()
    await page.reload()
    await zoneSearch(page).fill('befallen')
    await page.getByRole('option', { name: 'Befallen - befallen', exact: true }).click()
    await open3DButton(page).click()
    await waitForRealZoneReadiness(page)
    await open()
    await expect(slider('Spawn Distance')).toHaveValue('49999')
    await expect.poll(status).toMatchObject({ speed: baseline.speed + 0.25, clip: 30000, loaded: 0, enabled: false })
    await toggle('Show Spawns')
    await expect.poll(status, { timeout: 30000 }).toMatchObject({ enabled: true, loaded: 3, visible: 3 })
    await settings.getByRole('button', { name: 'Done' }).click()
    expect(errors).toEqual([])
  })

  test('restores the zone in WebGL when the browser exposes WebGPU without an adapter', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'gpu', { value: { requestAdapter: async () => {
        ;(window as any).adapterChecked = true
        return null
      } } })
    })
    const errors = await openBefallen(page)
    await chooseGameEditorMenuItem(page, 'Settings')
    await page.getByRole('checkbox', { name: 'WebGPU' }).click()
    await page.getByRole('button', { name: 'Apply and Reload' }).click()
    await page.waitForFunction(() => (window as any).adapterChecked)
    await waitForRealZoneReadiness(page)
    await expect(page.locator('#renderCanvas')).toBeVisible()
    await openGameEditorMenu(page)
    await expect(page.getByRole('button', { name: 'Spawns', exact: true })).toBeEnabled()
    expect(await page.evaluate(() => {
      const gc = (window as any).gameController
      return [gc.engine.isWebGPU, gc.settings.webgpu, gc.engine.constructor.Instances.length,
        Object.keys(gc.SpawnController.spawns).length]
    })).toEqual([false, false, 1, 3])
    await chooseGameEditorMenuItem(page, 'Settings')
    await expect(page.getByRole('checkbox', { name: 'WebGPU' })).not.toBeChecked()
    expect(errors).toEqual([])
  })

  test('keeps the focused spawn visible through resizing and renderer switches', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const errors = await openBefallen(page)
    trackGpuErrors(page, errors)
    for (const webgpu of webgpuChannel ? [true, false] : [false]) {
      if (webgpuChannel) {
        await chooseGameEditorMenuItem(page, 'Settings')
        await page.getByRole('checkbox', { name: 'WebGPU' }).setChecked(webgpu)
        await page.getByRole('button', { name: 'Apply and Reload' }).click()
        await page.waitForFunction(expected => (window as any).gameController?.engine?.isWebGPU === expected, webgpu)
        await waitForRealZoneReadiness(page)
        expect(await page.evaluate(() => (window as any).gameController.engine.activeRenderLoops.length)).toBe(1)
        expect(await page.evaluate(() => JSON.parse(localStorage.getItem('eqsage-embed-options')!).webgpu)).toBe(webgpu)
      }
      await chooseGameEditorMenuItem(page, 'Spawns')
      await page.getByRole('row').filter({ hasText: 'Dwarf' }).getByRole('button', { name: 'Edit' }).click()
      await openSpawnDetails(page)
      await page.getByRole('button', { name: 'Focus spawn' }).click()
      await page.evaluate(() => {
        const w = window as any
        w.processedResize = false
        w.gameController.engine.onResizeObservable.addOnce(() => { w.processedResize = true })
      })
      await page.setViewportSize({ width: 1024, height: 768 })
      await expectWarmPixels(page, { x: 275, y: 240, width: 360, height: 380 })
      expect(await page.evaluate(() => (window as any).processedResize)).toBe(true)
      await visibleTerrain(page)
      await page.setViewportSize({ width: 768, height: 1024 })
      await expectWarmPixels(page, { x: 240, y: 150, width: 360, height: 350 })
      await visibleTerrain(page)
      await page.setViewportSize({ width: 1440, height: 900 })
      await expectWarmPixels(page, { x: 420, y: 280, width: 380, height: 420 })
      await page.getByRole('button', { name: 'Close spawn editor' }).click()
      expect(errors).toEqual([])
    }
  })

  test('renders colored pixels in model review after focusing and scrubbing a Coldain', async ({ page }) => {
    test.setTimeout(120000)
    await withArchiveFixture(page, ['cdm.eqg'], async root => {
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      trackGpuErrors(page, errors)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.addInitScript(webgpu => {
        localStorage.setItem('eqsage-embed-options', JSON.stringify({ webgpu }))
      }, Boolean(webgpuChannel))
      await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(root)}&sageModelReview=1&sageModel=cdm&sageModelTexture=1`)
      await page.waitForFunction(() => {
        const review = (window as any).__spireSageModelReview
        return review?.ready && review.diagnostics?.pass && review.diagnostics.resolvedModel === 'cdm01'
      }, null, { timeout: 90000 })
      expect(await page.evaluate(() => (window as any).gameController.engine.isWebGPU)).toBe(Boolean(webgpuChannel))
      await page.getByRole('button', { name: 'Face focus' }).click()
      await page.getByRole('button', { name: 'Pause animation' }).click()
      await page.getByRole('slider', { name: 'Animation frame' }).press('Home')
      await expectWarmPixels(page, { x: 530, y: 380, width: 330, height: 330 })
      expect(errors).toEqual([])
    })
  })

  test('opens model review in WebGL if WebGPU fails during initialization', async ({ page }) => {
    test.setTimeout(120000)
    test.skip(!fs.existsSync(path.join(clientFixture, 'eqsage', 'models', 'hum.glb')), 'requires a local human model')
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => {
      localStorage.setItem('eqsage-embed-options', JSON.stringify({ webgpu: true }))
      Object.defineProperty(navigator, 'gpu', { value: {
        requestAdapter: async () => ({
          info: {}, features: new Set(), limits: {},
          requestDevice: async () => {
            ;(window as any).deviceRequested = true
            throw new Error('Device unavailable')
          },
        }),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      } })
    })
    await page.goto(`${previewBaseUrl}/sage?sageEqDir=${encodeURIComponent(clientFixture)}&sageModelReview=1&sageModel=hum`)
    await page.waitForFunction(() => (window as any).__spireSageModelReview?.ready, null, { timeout: 90000 })
    await expect(page.locator('#modelReviewCanvas')).toBeVisible()
    expect(await page.evaluate(() => (window as any).deviceRequested)).toBe(true)
    expect(await page.evaluate(() => {
      const gc = (window as any).gameController
      return [gc.engine.isWebGPU, JSON.parse(localStorage.getItem('eqsage-embed-options')!).webgpu,
        gc.engine.constructor.Instances.length]
    })).toEqual([false, false, 1])
    expect(errors).toEqual([])
  })

  test('restores Butcherblock dock buildings for profiles with the old scenery default', async ({ page }) => {
    test.setTimeout(150000)
    await withArchiveFixture(page, ['butcher.s3d', 'butcher_obj.s3d', 'butcher_2_obj.s3d'], async root => {
      await page.addInitScript(() => localStorage.setItem('eqsage-embed-options', JSON.stringify({
        __spireZoneEditorSettingsVersion: 3, loadStaticObjects: false, flySpeed: 3.5, spawnLOD: 750,
      })))
      await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(root))
      await zoneSearch(page).fill('butcher')
      await page.getByRole('option', { name: 'Butcherblock Mountains - butcher', exact: true }).click()
      await open3DButton(page).click()
      await page.waitForFunction(() => (window as any).gameController?.ZoneController?.zoneLoaded,
        null, { timeout: 90000 })
      const docks = await page.evaluate(async () => {
        const { ZoneController: zone, CameraController: { camera }, settings } = (window as any).gameController
        camera.position.set(1304.6, 28, 2861.9)
        camera.rotation.set(0.199, 2.21, 0)
        await new Promise<void>(resolve => zone.scene.onAfterRenderObservable.addOnce(() => resolve()))
        return {
          buildings: zone.objectContainer.getChildMeshes(true)
            .filter((m: any) => m.isEnabled() && m.isVisible && m.visibility && camera.isInFrustum(m))
            .map((m: any) => m.name),
          flySpeed: settings.flySpeed, spawnLOD: settings.spawnLOD, exportObjects: settings.exportObjects,
        }
      })
      expect(docks.buildings).toEqual(expect.arrayContaining(['fayinn_0', 'fayhouse_0']))
      expect(docks).toMatchObject({ flySpeed: 3.5, spawnLOD: 750, exportObjects: false })
    })
  })

  test('shows scenery by default and includes only the requested scene geometry in exports', async ({ page }) => {
    const errors = await openBefallen(page)
    const settings = page.getByRole('dialog', { name: 'Settings' })
    const toggle = (name: string) => settings.getByRole('checkbox', { name, exact: true }).click()
    const open = () => chooseGameEditorMenuItem(page, 'Settings')
    const state = () => page.evaluate(() => {
      const zone = (window as any).gameController.ZoneController
      const objects = zone.objectContainer?.getChildMeshes()?.filter((m: any) => m.getTotalVertices()) ?? []
      const terrain = [...zone.terrainMeshes]
      return {
        ready: zone.zoneLoaded, objects: objects.length, terrainMeshes: terrain.length,
        terrain: terrain.reduce((n, mesh) => n + mesh.getTotalIndices() / 3, 0),
        objectTriangles: objects.reduce((n: number, mesh: any) => n + mesh.getTotalIndices() / 3, 0),
      }
    })
    expect((await state()).objects).toBeGreaterThan(0)
    await open()
    await expect(settings.getByRole('checkbox', { name: 'Export Objects' })).not.toBeChecked()
    await toggle('Static Objects')
    await settings.getByRole('button', { name: 'Apply and Reload' }).click()
    await expect.poll(state, { timeout: 30000 }).toMatchObject({ ready: true, objects: 0 })
    const pose = () => page.evaluate(() => {
      const { camera } = (window as any).gameController.CameraController
      return [...camera.position.asArray(), ...camera.rotation.asArray()]
    })
    const overview = await pose()
    const point = await visibleTerrain(page)
    await chooseGameEditorMenuItem(page, 'View')
    await page.getByRole('button', { name: 'Pick terrain' }).click()
    await page.mouse.click(point.clientX, point.clientY)
    await expect(page.locator('.raycast-tooltip')).toHaveCount(0)
    const closeUp = await pose()
    expect(closeUp).not.toEqual(overview)
    await open()
    await toggle('Static Objects')
    await toggle('Export Objects')
    await settings.getByRole('button', { name: 'Apply and Reload' }).click()
    await expect.poll(async () => (await state()).objects, { timeout: 30000 }).toBeGreaterThan(0)
    await expect.poll(async () => (await state()).ready, { timeout: 30000 }).toBe(true)
    const loaded = await state()
    expect(await pose()).toEqual(closeUp)
    await chooseGameEditorMenuItem(page, 'View')
    await page.getByRole('button', { name: 'Previous view' }).click()
    expect(await page.evaluate(() => {
      const { ZoneController: zone, CameraController: { camera } } = (window as any).gameController
      return camera.position.equalsWithEpsilon(zone.overviewPose.position)
    })).toBe(true)
    const triangles = async () => {
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 60000 }),
        chooseGameEditorMenuItem(page, 'Export STL'),
      ])
      const bytes = await fs.promises.readFile(await download.path())
      await download.delete()
      return bytes.readUInt32LE(80)
    }
    expect(await triangles()).toBe(loaded.terrain + loaded.objectTriangles)
    const [glb] = await Promise.all([
      page.waitForEvent('download', { timeout: 60000 }),
      chooseGameEditorMenuItem(page, 'Export GLB'),
    ])
    const exported = inspectZoneGlb(await fs.promises.readFile(await glb.path()))
    await glb.delete()
    expect(exported.triangles).toBe(loaded.terrain + loaded.objectTriangles)
    expect(exported.instances).toBe(loaded.objects + loaded.terrainMeshes)
    expect(exported.meshes).toBeLessThan(exported.instances)
    await open()
    await toggle('Export Objects')
    await settings.getByRole('button', { name: 'Done' }).click()
    expect(await triangles()).toBe(loaded.terrain)
    expect(await state()).toEqual(loaded)
    await open()
    await toggle('Static Objects')
    await settings.getByRole('button', { name: 'Apply and Reload' }).click()
    await expect.poll(state, { timeout: 30000 }).toEqual({ ...loaded, objects: 0, objectTriangles: 0 })
    await openBefallen(page)
    expect(await state()).toMatchObject({ ready: true, objects: 0 })
    expect(errors).toEqual([])
  })


  test('retries failed record loads and isolates shared spawns by zone and version', async ({ page }) => {
    const base = previewBaseUrl + '/api/v1'
    const [source] = await (await page.request.get(base + '/spawn_2s?where=zone__befallen')).json()
    const create = async (zone: string, version: number) => {
      const { id, spawnentries, spawngroup, ...spawn } = source
      const response = await page.request.put(base + '/spawn_2', {
        data: { ...spawn, x: spawn.x + 25, zone, version },
      })
      expect(response.ok()).toBeTruthy()
      return response.json()
    }
    const shared = await create('befallen', -1)
    const otherZone = await create('tutorial', -1)
    const otherVersion = await create('befallen', 2)
    await page.route('**/api/v1/spawn_2s?*', route => route.fulfill({
      status: 503, json: { error: 'unavailable' },
    }), { times: 1 })
    const errors = await openBefallen(page)
    const spawns = page.getByRole('button', { name: 'Spawns', exact: true })
    await expect(page.getByText('Could not load spawns', { exact: true })).toBeVisible()
    expect(await page.evaluate(() => (window as any).__spireSageLastZoneValidation)).toMatchObject({
      loadFailures: ['spawns'], pass: { records: false, spawns: false, all: false },
    })
    await openGameEditorMenu(page)
    await expect(spawns).toBeDisabled()
    const scene = await page.evaluateHandle(() => (window as any).gameController.currentScene)
    const camera = await page.evaluate(() => {
      const { camera } = (window as any).gameController.CameraController
      camera.position.x += 63
      return camera.position.asArray()
    })
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(spawns).toBeEnabled({ timeout: 30000 })
    await waitForRealZoneReadiness(page)
    expect(await scene.evaluate(s => s === (window as any).gameController.currentScene)).toBe(true)
    await scene.dispose()
    expect(await page.evaluate(() => (window as any).gameController.CameraController.camera.position.asArray())).toEqual(camera)
    await spawns.click()
    await expect(page.getByRole('dialog', { name: 'Spawns (4)' })).toBeVisible()
    await expect(page.getByRole('row').filter({ hasText: '#' + otherZone.id })).toHaveCount(0)
    await expect(page.getByRole('row').filter({ hasText: '#' + otherVersion.id })).toHaveCount(0)
    await page.getByRole('row').filter({ hasText: '#' + shared.id }).getByText('Edit').click()
    await openSpawnDetails(page)
    const x = page.getByLabel('Spawn X', { exact: true })
    await x.fill('38')
    await x.press('Enter')
    await expect.poll(async () =>
      (await (await page.request.get(base + '/spawn_2s?where=id__' + shared.id)).json())[0]
    ).toMatchObject({ version: -1, zone: 'befallen', x: 38, spawngroup_id: shared.spawngroup_id })
    expect(errors).toEqual([])
  })

  test('keeps recent zones version-specific and clears stale choices when the search changes', async ({ page }) => {
    const befallen = { id: 19, zoneidnumber: 36, long_name: 'Befallen', short_name: 'befallen', expansion: 0 }
    await seedEqDirectory(page, [{ ...befallen, version: 8 }, { ...befallen, version: 0 }])
    await page.goto(previewBaseUrl + '/sage')
    const zone = zoneSearch(page)
    const old = gameEditor(page).getByRole('option', { name: 'Befallen - befallen [v8]', exact: true })
    const current = gameEditor(page).getByRole('option', { name: 'Befallen - befallen', exact: true })
    const unavailable = page.getByRole('dialog', { name: 'Remove unavailable zone befallen from recents?' })
    const versions = () => page.evaluate(() =>
      JSON.parse(localStorage.getItem('recent-zones')!).map((item: { version: number }) => item.version))
    await zone.click()
    await expect(gameEditor(page).getByRole('button', { name: 'Open Befallen - befallen [v8] in 3D' })).toHaveCount(0)
    await old.click()
    await unavailable.getByRole('button', { name: 'Cancel' }).click()
    await expect(unavailable).toHaveCount(0)
    await expect.poll(versions).toEqual([8, 0])
    await expect(open3DButton(page)).toHaveCount(0)
    await zone.click()
    await expect(old).toBeVisible()
    await old.click()
    await unavailable.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(unavailable).toHaveCount(0)
    await expect.poll(versions).toEqual([0])
    await zone.click()
    await expect(current).toBeVisible()
    await expect(old).toHaveCount(0)
    await expect(gameEditor(page).getByRole('button', { name: 'Remove Befallen from recent zones' })).toBeVisible()
    await zone.fill('befallen')
    await current.click()
    await expect(gameEditor(page).getByText('Befallen', { exact: true })).toBeVisible()
    await expect(open3DButton(page)).toBeEnabled()

    // The open map persists while searching, but a highlighted result must
    // never carry over to the next query or open the previous zone in 3D.
    await zone.fill('befallen')
    await zone.press('ArrowDown')
    await expect(current).toHaveAttribute('aria-selected', 'true')
    await zone.fill('tutorial')
    await expect(zone).not.toHaveAttribute('aria-activedescendant')
    await expect(gameEditor(page).getByRole('option', { selected: true })).toHaveCount(0)
    await expect(current).toHaveCount(0)
    await zone.press('ArrowDown')
    await expect(gameEditor(page).getByRole('option', { selected: true })).toHaveAccessibleName('EverQuest Tutorial - tutorial')
    await zone.press('Enter')
    await expect(gameEditor(page).getByText('EverQuest Tutorial', { exact: true })).toBeVisible()
    await expect(zone).toHaveValue('')
    await expect(zone).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator('#renderCanvas')).toHaveCount(0)
    await expect.poll(versions).toEqual([0])
  })

  test('recovers in place when the Play placement drawer fails to load', async ({ page }) => {
    await page.route(/\/drawer-[^/]+\.js$/, route => route.abort('failed'))
    const { btn, action } = await openSceneTools(page)
    await btn('Play').click()
    await expect(btn('Exit Play')).toBeVisible()
    const state = () => page.evaluate(() => {
      const session = (window as any).gameController.CameraController.play
      return { feet: session?.player.feet.asArray(), paused: session?.paused }
    })
    const initial = await state()
    await btn('Place content').click()
    await action('Door')
    await expect.poll(() => page.evaluate(() => (window as any).gameController.ZoneController.pickingRaycast)).toBe(true)
    await page.mouse.click(735, 585)
    const notice = page.getByRole('alert').filter({ hasText: 'Could not open panel' })
    await expect(notice).toBeVisible()
    expect((await state()).paused).toBe(true)
    await notice.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(btn('Exit Play')).toBeVisible()
    await expect.poll(state).toEqual(initial)
    await btn('Find in zone').click()
    await expect(page.getByRole('complementary', { name: 'Find in zone' })).toBeVisible()
  })

  test('recovers the zone after an editor panel bundle fails to load', async ({ page }) => {
    await page.route(/\/settings-dialog-[^/]+\.js$/, route => route.abort('failed'))
    await openBefallen(page)
    const canvas = page.locator('canvas#renderCanvas')
    await chooseGameEditorMenuItem(page, 'Settings')
    const notice = page.getByRole('alert').filter({ hasText: 'Could not open panel' })
    await expect(notice).toBeVisible()
    await notice.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(notice).toBeHidden()
    await expect(canvas).toBeVisible()
    await chooseGameEditorMenuItem(page, 'View')
    await expect(page.getByRole('dialog', { name: 'Camera' })).toBeVisible()
  })

  test('moves the camera in EQ coordinates, restores its previous view and returns to the overview', async ({ page }) => {
    const errors = await openBefallen(page)
    const position = () => page.evaluate(() => (window as any).gameController.CameraController.camera.position.asArray())
    const open = async () => {
      await chooseGameEditorMenuItem(page, 'View')
      return page.getByRole('dialog', { name: 'Camera' })
    }
    const initial = await position()
    const writes: string[] = []
    page.on('request', request => {
      if (request.url().includes('/api/v1/') && ['PUT', 'PATCH', 'DELETE'].includes(request.method())) {
        writes.push(request.url())
      }
    })
    const camera = await open()
    await expect(camera.getByRole('button', { name: 'Previous view' })).toBeDisabled()
    const field = (axis: string) => camera.getByRole('spinbutton', { name: axis, exact: true })
    await field('X').fill('')
    await expect(camera.getByRole('button', { name: 'Go to' })).toBeDisabled()
    await field('X').fill('3.125')
    await field('Y').fill('-77.5')
    await field('Z').fill('18')
    await field('Z').press('Enter')
    await expect(camera).toBeHidden()
    expect(await position()).toEqual([-77.5, 18, 3.125])
    await (await open()).getByRole('button', { name: 'Previous view' }).click()
    expect(await position()).toEqual(initial)
    const nearPlane = () => page.evaluate(() => (window as any).gameController.CameraController.camera.minZ)
    const originalNearPlane = await nearPlane()
    const [zone] = await (await page.request.get(previewBaseUrl + '/api/v1/zones?where=short_name__befallen')).json()
    await (await open()).getByRole('button', { name: 'Safe point' }).click()
    expect(await position()).toEqual([zone.safe_y, zone.safe_z + 2, zone.safe_x])
    const clearance = await page.evaluate(() => {
      const gc = (window as any).gameController
      const ray = gc.CameraController.camera.getForwardRay(32)
      const hit = gc.currentScene.pickWithRay(ray, (mesh: any) =>
        gc.ZoneController.terrainMeshes.has(mesh) || mesh.metadata?.zoneObject)
      return hit?.hit ? hit.distance : ray.length
    })
    expect(clearance).toBeGreaterThan(12)
    expect(await nearPlane()).toBeGreaterThan(originalNearPlane)
    await chooseGameEditorMenuItem(page, 'Spawns')
    await page.getByRole('button', { name: 'Edit', exact: true }).first().click()
    await openSpawnDetails(page)
    const focused = await position()
    expect(focused).not.toEqual(initial)
    await expect.poll(nearPlane).toBe(originalNearPlane)
    await (await open()).getByRole('button', { name: 'Zone overview' }).click()
    expect(await position()).toEqual(initial)
    await page.getByRole('button', { name: 'Focus spawn' }).click()
    const refocused = await position()
    expect(Math.hypot(...refocused.map((n: number, i: number) => n - focused[i]))).toBeLessThan(3)
    expect(writes).toEqual([])
    expect(errors).toEqual([])
  })

  test('edits spawn rules, group limits and NPC properties with validation and conflict protection', async ({ page }) => {
    const errors = await openBefallen(page)
    const base = previewBaseUrl + '/api/v1/'
    const read = async (route: string) => (await page.request.get(base + route)).json()
    const [row] = await read('spawn_2s?where=zone__befallen&includes=Spawnentries.NpcType')
    const npcId = row.spawnentries[0].npc_id
    const actor = () => page.evaluate((id) => {
      const controller = (window as any).gameController.SpawnController
      const visual = controller.spawns[id]
      return {
        name: visual?.spawnEntry?.name, level: visual?.spawnEntry?.level,
        npcId: visual?.spawnEntry?.npcTypeId, selectedId: controller.selectedSpawnId,
        roots: controller.zoneSpawnsNode.getChildren().filter((n: any) => n.metadata?.spawnRoot).length,
        nameplate: Boolean(visual?.nameplateMesh && !visual.nameplateMesh.isDisposed()),
      }
    }, row.id)
    await selectAdvancedSpawn(page, row.id)
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
    const dialog = page.getByRole('dialog')
    const save = dialog.getByRole('button', { name: 'Save', exact: true })
    const field = (name: string) => dialog.getByLabel(name, { exact: true })

    await click('Rules')
    await field('Condition ID').fill('4')
    await field('Condition value').fill('-1')
    await field('Required flags').fill('preview')
    await field('Min expansion').fill('7')
    await field('Max expansion').fill('5')
    await expect(save).toBeDisabled()
    await field('Max expansion').fill('-1')
    await dialog.getByRole('combobox', { name: 'Animation' }).click()
    await page.getByRole('option', { name: 'Sitting' }).click()
    await save.click()
    await expect(dialog).toHaveCount(0)
    const x = page.getByRole('spinbutton', { name: 'Spawn X' })
    await x.fill('31.5')
    await expect.poll(() => read('spawn_2/' + row.id)).toMatchObject({
      _condition: 4, cond_value: -1, animation: 1, content_flags: 'preview',
      min_expansion: 7, max_expansion: -1, x: 31.5, spawngroup_id: row.spawngroup_id,
    })

    await click('Edit Group')
    await field('Spawn limit').fill('128')
    await expect(save).toBeDisabled()
    await field('Spawn limit').fill('3')
    await field('Delay (ms)').fill('10000')
    const groupPath = 'spawngroup/' + row.spawngroup_id
    const group = await read(groupPath)
    await page.request.patch(base + groupPath, { data: { ...group, spawn_limit: 1 } })
    await save.click()
    await expect(dialog.getByText(/This record changed/)).toBeVisible()
    await dialog.getByRole('button', { name: 'Reload' }).click()
    await expect(field('Spawn limit')).toHaveValue('1')
    await field('Spawn limit').fill('3')
    await field('Delay (ms)').fill('10000')
    await save.click()
    await expect(dialog).toHaveCount(0)
    expect(await read(groupPath)).toMatchObject({ name: group.name, spawn_limit: 3, delay: 10000 })

    await click('Edit NPC')
    await expect(field('Name')).toHaveValue(row.spawnentries[0].npc_type.name)
    await field('Level').fill('0')
    await expect(save).toBeDisabled()
    await field('Level').fill('22')
    await field('Name').fill('Restored_sentinel')
    const path = base + 'sage-edit/npc_type/' + npcId
    let rejectNextSave = true
    await page.route(path, route => {
      if (route.request().method() !== 'PATCH' || !rejectNextSave) return route.continue()
      rejectNextSave = false
      return route.fulfill({ status: 500, json: { error: 'rejected' } })
    })
    await save.click()
    await expect(page.getByText('Could not save NPC #' + npcId)).toBeVisible()
    await expect(field('Name')).toHaveValue('Restored_sentinel')
    await save.click()
    await expect(dialog).toHaveCount(0)
    expect(await read('npc_type/' + npcId)).toMatchObject({
      level: 22, name: 'Restored_sentinel', race: row.spawnentries[0].npc_type.race,
    })
    await expect.poll(actor).toMatchObject({
      selectedId: row.id, npcId, name: 'Restored_sentinel', level: 22, roots: 3, nameplate: true,
    })
    await click('Edit NPC')
    await field('Name').fill('discard')
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect((await actor()).name).toBe('Restored_sentinel')
    expect(errors).toEqual([])
  })

  test('keeps hair, beards and tints independent across two animated dwarves', async ({ page }) => {
    test.skip(!['globaldwm_chr.s3d', 'lgequip.s3d', 'lgequip2.s3d'].every(file =>
      fs.existsSync(path.join(clientFixture, file))), 'requires local Luclin body and equipment archives')
    const api = previewBaseUrl + '/api/v1/'
    const [first, second] = await (await page.request.get(api +
      'spawn_2s?where=zone__befallen&includes=Spawnentries.NpcType')).json()
    for (const row of [first, second]) {
      const result = await page.request.patch(api + 'npc_type/' + row.spawnentries[0].npc_id, {
        data: { race: 8, gender: 0, luclin_hairstyle: 0, luclin_haircolor: 0, luclin_beard: 255 },
      })
      expect(result.ok()).toBe(true)
    }
    const errors = await openBefallen(page)
    const pieces = (id: number) => page.evaluate(spawnId => {
      const actor = (window as any).gameController.SpawnController.spawns[spawnId]
      return actor?.rootNode?.getChildMeshes().filter((mesh: any) =>
        mesh.material?.metadata?.gltf?.extras?.spireAppearance && mesh.isEnabled() && mesh.isVisible
      ).map((mesh: any) => ({
        name: mesh.material.name.slice(0, 6),
        tint: mesh.material.albedoColor.toHexString(),
        attached: mesh.skeleton === actor.rootNode.skeleton && !!mesh.skeleton,
      }))
    }, id)
    const original = await pieces(second.id)
    expect(original).toEqual([expect.objectContaining({ name: 'IT1120', attached: true })])
    expect(await pieces(first.id)).toEqual(original)
    await selectAdvancedSpawn(page, first.id)
    await page.getByRole('button', { name: 'Focus spawn' }).click()
    const focus = () => page.evaluate(id => {
      const { CameraController: camera, SpawnController: actors } = (window as any).gameController
      const label = actors.spawns[id].nameplateMesh
      const pose = (view: any) => [...view.position.asArray(), ...view.rotation.asArray()]
      return {
        focused: camera.selectionView?.selection.label === label && label.renderingGroupId === 1,
        previous: pose(camera.previousView),
        view: pose(camera.camera),
      }
    }, first.id)
    const initial = await focus()
    expect(initial.focused).toBe(true)
    const edit = () => page.getByRole('button', { name: 'Edit NPC', exact: true }).click()
    const dialog = page.getByRole('dialog')
    const save = () => dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await edit()
    await dialog.getByLabel('Hair color', { exact: true }).fill('6')
    await dialog.getByLabel('Beard', { exact: true }).fill('2')
    await dialog.getByLabel('Beard color', { exact: true }).fill('18')
    await save()
    await expect(dialog).toHaveCount(0)
    const changed = await pieces(first.id)
    // Saving replaces the actor and label. Keep focus and the last explicit
    // jump on the new actor until the user steers the camera away.
    expect(await focus()).toMatchObject({ focused: true, previous: initial.previous })
    await page.setViewportSize({ width: 1000, height: 700 })
    await expect.poll(async () => (await focus()).view).not.toEqual(initial.view)
    expect(await focus()).toMatchObject({ focused: true, previous: initial.previous })
    const ringHeight = await page.evaluate(id => {
      const actors = (window as any).gameController.SpawnController
      // The ribbon has a raised bevel. Its origin tracks the spawn floor.
      return actors.targetRing.getAbsolutePosition().y -
        actors.spawns[id].rootNode.metadata.spawnGroundY
    }, first.id)
    expect(ringHeight).toBeCloseTo(0.08, 2)
    expect(changed).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'IT1120', attached: true, tint: expect.not.stringMatching(original[0].tint) }),
      expect.objectContaining({ name: 'IT2122', attached: true }),
    ]))
    expect(await pieces(second.id)).toEqual(original)
    await page.mouse.move(330, 300)
    await page.mouse.down({ button: 'right' })
    await page.mouse.move(370, 320, { steps: 4 })
    await page.mouse.up({ button: 'right' })
    await expect.poll(async () => (await focus()).focused).toBe(false)
    const manual = await focus()
    await edit()
    await dialog.getByLabel('Hair style', { exact: true }).fill('1')
    await dialog.getByLabel('Beard', { exact: true }).fill('255')
    await save()
    await expect(dialog).toHaveCount(0)
    const replaced = await pieces(first.id)
    expect(await focus()).toEqual(manual)
    expect(replaced.length).toBeGreaterThan(0)
    expect(replaced.every((part: any) => part.name === 'IT1121' && part.attached)).toBe(true)
    expect(await pieces(second.id)).toEqual(original)
    expect(errors).toEqual([])
  })

  test('uses the rendered NPC in the spawn list when a group starts with a missing NPC', async ({ page }) => {
    const [spawn, second] = await (await page.request.get(previewBaseUrl +
      '/api/v1/spawn_2s?where=zone__befallen&includes=Spawnentries.NpcType')).json()
    const { npc_type: firstNpc, ...entry } = spawn.spawnentries[0]
    const otherNpc = second.spawnentries[0].npc_type
    preview.state.spawnentries.unshift({ ...entry, npc_id: 999999, chance: 0 })
    preview.state.spawnentries.push({ ...entry, npc_id: otherNpc.id, chance: 10 })
    const errors = await openBefallen(page)
    const openList = () => chooseGameEditorMenuItem(page, 'Spawns')
    const row = page.getByRole('row').filter({ hasText: '#' + spawn.id })
    const current = () => page.evaluate(id =>
      (window as any).gameController.SpawnController.spawns[id].spawnEntry.npcTypeId, spawn.id)
    await expect.poll(current).toBe(firstNpc.id)
    const refused = await page.evaluate(async (id) => {
      const actors = (window as any).gameController.SpawnController
      const row = actors.spawns[id].spawnEntry
      try {
        await actors.updateSpawn(row, 999999)
        return false
      } catch {
        return true
      }
    }, spawn.id)
    expect(refused).toBe(true)
    expect(await current()).toBe(firstNpc.id)
    await openList()
    await expect(row).toContainText(firstNpc.name)
    await row.getByRole('button', { name: 'Show spawn entries' }).click()
    await expect(page.getByText(/999999 ·/)).toBeVisible()
    await row.getByRole('button', { name: 'Edit', exact: true }).click()
    await openSpawnDetails(page)
    const group = page.getByRole('combobox', { name: new RegExp('Group #' + spawn.spawngroup_id) })
    await expect(group).toContainText(firstNpc.name)
    await group.click()
    await expect(page.getByRole('option').filter({ hasText: 'NPC #999999' })).toBeDisabled()
    await page.getByRole('option').filter({ hasText: otherNpc.name }).click()
    await expect.poll(current).toBe(otherNpc.id)
    await openList()
    await expect(row).toContainText(otherNpc.name)
    expect(errors).toEqual([])
  })

  test('searches literal periods and backslashes in NPC names, last names, items and spells', async ({ page }) => {
    preview.state.npcTypes.push(
      { id: 99501, name: 'Dr. Green', level: 7, lastname: 'St. North' },
      { id: 99502, name: 'Drake', level: 8, lastname: 'Steward' },
      { id: 99503, name: 'Trail\\.End', level: 9, lastname: '' },
    )
    preview.state.items.push({ id: 99504, name: 'Ruby Mk.II', idfile: 'IT63' })
    preview.state.spells.push({ id: 99505, name: 'Fog Rk. II' })
    const errors = await openBefallen(page)
    const search = async (field: string, query: string, match: string) => {
      const input = page.getByRole('combobox', { name: field, exact: true })
      await input.fill(query)
      await expect(page.getByRole('option')).toHaveText([match])
      await input.press('Escape')
      await expect(page.getByRole('listbox')).toHaveCount(0)
    }
    await chooseGameEditorMenuItem(page, 'Spawns')
    await search('NPC for New Spawn', 'Dr. G', 'Dr. Green - Level 7 (#99501)')
    await search('NPC for New Spawn', 'St. N', 'Dr. Green - Level 7 (#99501)')
    await search('NPC for New Spawn', 'Trail\\.E', 'Trail\\.End - Level 9 (#99503)')
    await search('NPC for New Spawn', '99502', 'Drake - Level 8 (#99502)')
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    await chooseGameEditorMenuItem(page, 'Items')
    await page.getByRole('button', { name: 'New Ground Item' }).click()
    await search('Item', 'Mk.II', 'Ruby Mk.II (#99504)')
    await page.getByRole('button', { name: 'Close Ground Items' }).click()
    await page.getByRole('button', { name: 'Discard', exact: true }).click()
    const { panel, btn } = await locationsPanel(page, 'Traps')
    await btn('New Trap').click()
    await panel.getByLabel('Effect', { exact: true }).click()
    await page.getByRole('option', { name: 'Spell', exact: true }).click()
    await search('Spell', 'Rk. II', 'Fog Rk. II (#99505)')
    expect(errors).toEqual([])
  })

  test('Live handles a same-ID repop and Edit previews each group member without changing spawn chances', async ({ page }) => {
    const base = previewBaseUrl + '/api/v1/'
    const [first, second] = await (await page.request.get(base +
      'spawn_2s?where=zone__befallen&includes=Spawnentries.NpcType')).json()
    const { npc_type, ...entry } = first.spawnentries[0]
    const other = second.spawnentries[0].npc_type
    const updated = await page.request.patch(base + 'spawnentry/' + first.spawngroup_id +
      '?where=npcID__' + entry.npc_id, { data: { ...entry, chance: 70 } })
    expect(updated.ok()).toBeTruthy()
    const created = await page.request.put(base + 'spawnentry', {
      data: { ...entry, npc_id: other.id, chance: 30 },
    })
    expect(created.ok()).toBeTruthy()
    const liveMember = (npc: any, token: number, name: string) => [
      8, 1, first.x, first.y, first.z, 0, name, npc.id, first.id,
      npc.race, npc.gender, npc.texture, 6, 3.75, npc.level, token, 0,
    ]
    await mockLiveFeed(page, [liveMember(npc_type, 101, '#an_Erudite_acolyte00')])
    const errors = await openBefallen(page)
    const requests: string[] = []
    page.on('request', (request) => {
      if (['PATCH', 'PUT', 'DELETE'].includes(request.method())) requests.push(request.url())
    })
    // The same spawn point and runtime ID can repop with a different group
    // member. Only Edit should offer a switcher on its nameplate.
    await page.getByRole('button', { name: 'Live', exact: true }).click()
    await page.getByLabel('Follow entity').selectOption('8')
    const liveTarget = page.getByRole('complementary', { name: 'Live target' })
    await expect(liveTarget).toContainText('an Erudite acolyte')
    const liveState = () => page.evaluate(() => {
      const meshes = (window as any).gameController.currentScene.meshes
      const plates = meshes.filter((m: any) => m.metadata?.nameplate && m.parent?.name === 'live-npc-8')
      return {
        models: meshes.filter((m: any) => m.isEnabled() && /^live-body-.+-0$/.test(m.name)).map((m: any) => m.name),
        labels: plates.map(({ metadata: m }: any) => [m.textLines[0], m.level, !!m.levelU, m.groupU]),
      }
    })
    await expect.poll(liveState).toEqual({
      models: ['live-body-erf-0'], labels: [['an Erudite acolyte', npc_type.level, true, null]],
    })
    await page.evaluate(row => (window as any).liveFrame({ changes: [row], removed: [] }),
      liveMember(other, 102, 'a_Dark_Elf_guard02'))
    await expect.poll(liveState).toEqual({
      models: ['live-body-dam-0'], labels: [['a Dark Elf guard', other.level, true, null]],
    })
    await expect(liveTarget).toHaveCount(0)
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await expect.poll(liveState).toEqual({ models: [], labels: [] })
    const icon = await page.evaluate(async id => {
      const { SpawnController: actors, currentScene: scene, canvas } = (window as any).gameController
      const actor = actors.spawns[id]
      actors.focusSpawn(actor.spawnEntry, false)
      await new Promise(resolve => scene.onAfterRenderObservable.addOnce(resolve))
      const plane = actor.nameplateMesh
      const rect = canvas.getBoundingClientRect()
      const V = plane.position.constructor
      const u = plane.metadata.groupU
      const x = (u - 0.5) * plane.getBoundingInfo().boundingBox.extendSize.x * 2
      const projected = V.Project(new V(x, 0, 0), plane.computeWorldMatrix(true), scene.getTransformMatrix(),
        scene.activeCamera.viewport.toGlobal(rect.width, rect.height))
      return { x: rect.left + projected.x, y: rect.top + projected.y, u, levelU: plane.metadata.levelU }
    }, first.id)
    expect(icon.u).toBeLessThan(0.5)
    expect(icon.levelU).toBeCloseTo(1 - icon.u)
    await page.mouse.click(icon.x, icon.y)
    await expect(page.getByRole('menuitemradio', { checked: true })).toContainText('70%')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await page.mouse.click(icon.x, icon.y)
    await page.getByRole('menuitemradio').filter({ hasText: '30%' }).click()
    await expect.poll(() => page.evaluate(id =>
      (window as any).gameController.SpawnController.spawns[id]?.spawnEntry.npcTypeId, first.id)).toBe(other.id)
    await expect(page.getByRole('complementary', { name: 'Spawn editor' })).toHaveCount(0)
    await selectSpawnFromScene(page, first.id)
    const choose = async (npc: any) => {
      const editor = page.getByRole('complementary', { name: 'Spawn editor' })
      const member = editor.getByRole('button', { name: npc.name.replace(/_/g, ' ') })
      await member.click()
      await expect(member).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(() => page.evaluate(id => {
        const controller = (window as any).gameController.SpawnController
        const visual = controller.spawns[id]
        return [controller.selectedSpawnId, visual?.spawnEntry.npcTypeId, visual?.spawnEntry.name,
          visual?.nameplateMesh?.metadata?.textLines?.join(' - '), visual?.nameplateMesh?.metadata?.level]
      }, first.id)).toEqual([first.id, npc.id, npc.name, npc.name.replace(/_/g, ' '), npc.level])
      await expect(member).toBeEnabled()
    }
    const resources = () => page.evaluate(() => {
      const scene = (window as any).gameController.currentScene
      return [scene.meshes.length, scene.skeletons.length, scene.animationGroups.length,
        scene.materials.length, scene.multiMaterials.length, scene.textures.length, scene.transformNodes.length]
    })
    await choose(npc_type)
    await choose(other)
    await choose(npc_type)
    const before = await resources()
    for (let i = 0; i < 3; i++) {
      await choose(other)
      await choose(npc_type)
    }
    await expect.poll(resources).toEqual(before)
    expect(requests).toEqual([])
    expect(errors).toEqual([])
  })

  test('detaches a missing grid only after the server confirms it and preserves orphaned waypoints', async ({ page }) => {
    const first = preview.state.spawns.find((s: any) => s.zone === 'befallen' && s.pathgrid)
    const gridId = first.pathgrid
    const onPath = (p: any) => p.zoneid === 36 && p.gridid === gridId
    const points = structuredClone(preview.state.gridEntries.filter(onPath))
    expect(points.length).toBeGreaterThan(0)
    preview.state.grids = preview.state.grids.filter((g: any) => g.zoneid !== 36 || g.id !== gridId)
    const errors = await openBefallen(page)
    const path = previewBaseUrl + '/api/v1/sage-edit/grid_entry/' + gridId + '?zoneid=36'
    const detach = page.getByRole('button', { name: 'Detach grid' })
    const add = page.getByRole('button', { name: 'Add grid waypoint' })
    await page.route(path, route => route.fulfill({ status: 404, json: { error: 'Route not found' } }), { times: 1 })
    await selectAdvancedSpawn(page, first.id)
    const retry = page.getByRole('button', { name: 'Retry grid' })
    await expect(retry).toBeEnabled()
    await expect(detach).toBeDisabled()
    await retry.click()
    await expect(page.getByRole('combobox', { name: 'Missing grid #' + gridId })).toBeDisabled()
    await expect(add).toBeDisabled()
    await detach.click()
    await page.getByRole('dialog').getByRole('button', { name: /Cancel/i }).click()
    await expect(detach).toBeEnabled()
    expect(first.pathgrid).toBe(gridId)
    await detach.click()
    await page.getByRole('dialog').getByRole('button', { name: /OK|Confirm/i }).click()
    await expect(page.getByRole('combobox', { name: 'Attach grid' })).toBeEnabled()
    await expect(add).toBeEnabled()
    await expect(retry).toHaveCount(0)
    const stored = await page.request.get(previewBaseUrl + '/api/v1/spawn_2/' + first.id)
    expect(await stored.json()).toMatchObject({ pathgrid: 0 })
    expect(preview.state.gridEntries.filter(onPath)).toEqual(points)
    expect(errors).toEqual([])
  })

  test('reports unavailable path revision storage and recovers without losing waypoints', async ({ page }) => {
    const first = preview.state.spawns.find((s: any) => s.zone === 'befallen' && s.pathgrid)
    const base = previewBaseUrl + '/api/v1/sage-edit/grid_entry'
    const path = base + '/' + first.pathgrid + '?zoneid=36'
    const read = async () => (await page.request.get(path)).json()
    const original = await read()
    const errors = await openBefallen(page)
    const failure = { code: 'path_revision_unavailable', error: 'Check access to spire_sage_path_revisions in the content database.' }
    const warning = page.getByText(failure.error, { exact: true })
    const add = page.getByRole('button', { name: 'Add grid waypoint' })
    await page.route(path, route => route.fulfill({ status: 500, json: failure }), { times: 1 })
    await selectAdvancedSpawn(page, first.id)
    await expect(warning).toBeVisible()
    await expect(add).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Detach grid' })).toBeDisabled()
    await page.getByRole('alert').getByRole('button', { name: 'Close' }).click()
    await page.getByRole('button', { name: 'Retry grid' }).click()
    await expect(add).toBeEnabled()
    await expect(warning).toHaveCount(0)
    await page.route(base, route => route.fulfill({ status: 500, json: failure }), { times: 1 })
    await add.click()
    await expect(warning).toBeVisible()
    await expect(add).toBeEnabled()
    expect(await read()).toEqual(original)
    await add.click()
    await expect.poll(async () => (await read()).points.length).toBe(original.points.length + 1)
    const saved = await read()
    expect(saved.points.slice(0, -1)).toEqual(original.points)
    expect(saved.revision).not.toBe(original.revision)
    expect(errors).toEqual([])
  })

  test('attaches zone grids, places points on terrain and restores a failed shared path deletion', async ({ page }) => {
    const errors = await openBefallen(page)
    const base = previewBaseUrl + '/api/v1/'
    const read = async (route: string) => (await page.request.get(base + route)).json()
    const [first, second] = await read('spawn_2s?where=zone__befallen')
    const readPoints = (id: number) => read('grid_entries?where=zoneid__36.gridid__' + id + '&orderBy=number')
    const original = await readPoints(first.pathgrid)
    const shared = await readPoints(second.pathgrid)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const confirm = () => page.getByRole('dialog').getByRole('button', { name: /OK|Confirm/i }).click()
    await selectAdvancedSpawn(page, first.id)
    await button('Detach grid').click()
    await confirm()
    const list = page.getByRole('combobox', { name: 'Attach grid' })
    await list.click()
    await expect(page.getByRole('option')).toHaveCount(3)
    await page.getByRole('option', { name: 'Grid #' + second.pathgrid, exact: true }).click()
    const picker = page.getByRole('combobox', { name: /Shared grid/ })
    await expect(picker).toContainText('Waypoint 1')
    expect(await read('spawn_2/' + first.id)).toMatchObject({ pathgrid: second.pathgrid })
    expect(await readPoints(first.pathgrid)).toEqual(original)
    await button('Place waypoint').click()
    await expect(page.locator('.raycast-tooltip')).toBeVisible()
    const hit = await visibleTerrain(page)
    await page.mouse.click(hit.clientX, hit.clientY)
    await expect(picker).toContainText('Waypoint 3')
    const after = await readPoints(second.pathgrid)
    expect(after).toHaveLength(3)
    for (const axis of ['x', 'y', 'z'] as const) expect(after[2][axis]).toBeCloseTo(hit[axis], 3)
    await button('Focus waypoint').click()
    await button('Delete grid waypoint').click()
    await button('Cancel').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await readPoints(second.pathgrid)).toEqual(after)
    await selectAdvancedSpawn(page, second.id)
    await expect(picker).toContainText('Waypoint 1')
    await page.route('**/sage-edit/grid_entry', route => {
      const req = route.request()
      expect(req.method()).toBe('POST')
      expect(req.postDataJSON()).toMatchObject({ action: 'delete', gridid: second.pathgrid, number: 1 })
      return route.fulfill({ status: 500, json: { error: 'renumber failed' } })
    }, { times: 1 })
    await button('Delete grid waypoint').click()
    await confirm()
    await expect(page.getByText('Could not delete waypoint')).toBeVisible()
    await expect.poll(() => readPoints(second.pathgrid)).toEqual(after)
    await expect(button('Next waypoint')).toBeEnabled()
    await button('Next waypoint').click()
    await button('Next waypoint').click()
    await expect(picker).toContainText('Waypoint 3')
    await button('Delete grid waypoint').click()
    await confirm()
    await expect.poll(() => readPoints(second.pathgrid)).toEqual(shared)
    await expect.poll(() => page.evaluate((id) => {
      const actor = (window as any).gameController.SpawnController.spawns[id]
      return actor.spawnEntry.grid.map((point: any) => point.number)
    }, first.id)).toEqual([1, 2])
    expect(errors).toEqual([])
  })
  test('places virtual zone points, edits destinations and detects concurrent changes', async ({ page }) => {
    const errors = await openBefallen(page)
    const { base, panel, btn, num, list, read, place, remove, markers, close } = await locationsPanel(page, 'Zone Points')
    await btn('New Zone Point').click()
    await expect(btn('Save')).toBeDisabled()
    const hit = await place()
    await expect.poll(markers).toMatchObject({ meshes: ['location-bounds', 'location-zonePoint'] })
    const destination = panel.getByRole('combobox', { name: 'Destination Zone' })
    await destination.fill('South Qeynos')
    await page.getByRole('option', { name: 'qeynos (#1)', exact: true }).click({ timeout: 5000 })
    await expect(num('Zone ID')).toHaveValue('1')
    await expect(num('Target Y')).toHaveValue('10')
    await destination.fill('blackburrow')
    await page.getByRole('option', { name: /^blackburrow / }).click()
    await num('Width').fill('0')
    await num('Height').fill('25')
    await expect(num('Width')).toHaveAttribute('aria-invalid', 'true')
    await expect(num('Width')).toHaveValue('0')
    await expect(btn('Save')).toBeDisabled()
    await num('Width').fill('17')
    await expect(btn('Save')).toBeEnabled()
    await num('Target X').fill('-38.25')
    await panel.getByLabel('All Versions').check()
    await btn('Save').click()
    await expect(list).toHaveAccessibleName('Zone Points (1)')
    const [blackburrow] = await read('zones?where=short_name__blackburrow')
    const [row] = await read('zone_points')
    expect(row).toMatchObject({ zone: 'befallen', version: -1, number: 1, height: 25, width: 17,
      is_virtual: 1, target_zone_id: blackburrow.zoneidnumber, target_x: -38.25, client_version_mask: 4294967295 })
    for (const axis of ['x', 'y', 'z'] as const) expect(row[axis]).toBeCloseTo(hit[axis], 3)
    await btn('Move').focus()
    await page.keyboard.press('Enter')
    await expect(page.locator('.raycast-tooltip')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(btn('Move')).toBeEnabled()
    await expect(btn('Move')).toBeFocused()
    await expect(btn('Save')).toBeDisabled()
    const remote = async (data: any) => {
      const result = await page.request.patch(base + '/zone_point/' + row.id, { data })
      expect(result.ok()).toBe(true)
    }
    await remote({ ...row, buffer: 33 })
    await num('Width').fill('23')
    await btn('Save').click()
    await expect(btn('Save')).toBeDisabled()
    await expect(btn('Reset')).toBeEnabled()
    const [merged] = await read('zone_points')
    expect(merged).toMatchObject({ buffer: 33, width: 23 })
    await remote({ ...merged, width: 29 })
    await num('Width').fill('26')
    await btn('Save').click()
    await expect(panel.getByText('Record changed on the server')).toBeVisible()
    await expect(num('Width')).toHaveValue('26')
    expect((await read('zone_points'))[0].width).toBe(29)
    await btn('Reload').click()
    await page.getByRole('button', { name: 'Discard', exact: true }).click()
    await list.click()
    await page.getByRole('option', { name: /blackburrow/ }).click()
    await expect(num('Width')).toHaveValue('29')
    await btn('New Zone Point').click()
    await expect(num('Number')).toHaveValue('2')
    await btn('Cancel').click()
    await list.click()
    await page.getByRole('option', { name: /blackburrow/ }).click()
    await remove()
    expect(await read('zone_points')).toEqual([])
    await close()
    expect(errors).toEqual([])
  })
  test('previews and transforms world objects without leaking meshes or touching zone geometry', async ({ page }) => {
    const errors = await openBefallen(page)
    await page.setViewportSize({ width: 820, height: 640 })
    const { panel, btn, num, list, read, place, remove, markers, close, open } = await locationsPanel(page, 'Objects')
    const scene = () => page.evaluate(() => {
      const zone = (window as any).gameController.ZoneController
      const model = zone.scene.getMeshByName('location-object-preview')
      return {
        position: model?.position.asArray(), scale: model?.scaling.y, yaw: model?.rotation.y,
        doors: zone.doorNode.getChildren().length, statics: zone.objectContainer?.getChildren().length,
        materials: zone.scene.materials.length, textures: zone.scene.textures.length,
      }
    })
    const before = await scene()
    await btn('New Object').click()
    const hit = await place()
    const model = panel.getByRole('combobox', { name: 'Object Model' })
    await model.fill('door1')
    await page.getByRole('option', { name: 'door1', exact: true }).click()
    await expect(model).toHaveValue('DOOR1_ACTORDEF')
    await expect(btn('Transform Object')).toBeVisible()
    const contrast = await btn('Save').evaluate(button => {
      const style = getComputedStyle(button)
      const luminance = (color: string) => color.match(/\d+/g)!.slice(0, 3)
        .map(value => Number(value) / 255)
        .map(s => s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4)
        .reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0)
      const values = [luminance(style.color), luminance(style.backgroundColor)]
      return (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05)
    })
    expect(contrast).toBeGreaterThanOrEqual(4.5)
    await num('Heading').fill('128')
    await num('Size (%)').fill('75')
    await expect.poll(markers).toMatchObject({ meshes: ['location-object-preview'] })
    const preview = await scene()
    expect(preview.yaw).toBeCloseTo(1.5 * Math.PI)
    expect(preview.scale).toBeCloseTo(0.75)
    expect(preview.position[0]).toBeCloseTo(hit.y, 3)
    expect(preview.position[1]).toBeCloseTo(hit.z, 3)
    expect(preview.position[2]).toBeCloseTo(hit.x, 3)
    await btn('Transform Object').click()
    expect(await page.evaluate(() => (window as any).gameController.currentScene.lights
      .map((light: any) => light.intensity))).toEqual([0.85])
    await page.mouse.move(hit.clientX, hit.clientY)
    await page.mouse.down()
    await page.mouse.move(hit.clientX + 45, hit.clientY)
    await page.mouse.up()
    await page.keyboard.press('Escape')
    await expect(btn('Transform Object')).toBeEnabled()
    expect(await scene()).toEqual(preview)
    await btn('Transform Object').click()
    await page.mouse.move(hit.clientX - 45, hit.clientY + 20)
    expect((await scene()).position).toEqual(preview.position)
    await page.mouse.move(hit.clientX, hit.clientY)
    await page.mouse.down()
    await page.mouse.move(hit.clientX + 45, hit.clientY)
    await page.mouse.up()
    await page.keyboard.press('Enter')
    await expect(btn('Transform Object')).toBeEnabled()
    expect(Number(await num('Heading').inputValue())).toBeCloseTo(64)
    expect((await scene()).position).toEqual(preview.position)
    const item = panel.getByRole('combobox', { name: 'Item', exact: true })
    await item.fill('ruby')
    await page.getByRole('option', { name: 'Preview Ruby (#8001)' }).click()
    await item.fill('')
    await item.fill('emerald')
    await expect(page.getByRole('option', { name: 'Preview Emerald (#8002)' })).toBeVisible()
    await item.press('Escape')
    await expect(item).toHaveValue('Preview Ruby (#8001)')
    await item.fill('missing item')
    await item.blur()
    await expect(item).toHaveValue('Preview Ruby (#8001)')
    await btn('Save').click()
    await expect(list).toHaveAccessibleName('Objects (1)')
    const [object] = await read('objects')
    expect(object).toMatchObject({ objectname: 'DOOR1_ACTORDEF', size_percentage: 75, version: 0, itemid: 8001 })
    expect(object.heading).toBeCloseTo(64)
    await panel.getByLabel('Display Name').fill('Front Gate')
    await btn('Traps').click()
    await page.getByRole('button', { name: 'Keep editing' }).click()
    await expect(panel.getByLabel('Display Name')).toHaveValue('Front Gate')
    await btn('Reset').click()
    await expect(panel.getByLabel('Display Name')).toHaveValue('')
    await panel.getByLabel('Display Name').fill('Front Gate')
    await btn('Save').click()
    await expect(list).toHaveValue(/Front Gate/)
    await close()
    // The saved object now stands in the scene with a material of its own.
    await expect.poll(scene).toEqual({ ...before, materials: before.materials + 1 })
    await open()
    await btn('Objects').click()
    await list.click()
    await page.getByRole('option', { name: /Front Gate/ }).click()
    await expect(btn('Transform Object')).toBeEnabled()
    await btn('Teleport').click()
    const view = await placementView(page)
    expect(view.width).toBe(820 - 84)
    expect(Math.abs(view.x - view.width / 2)).toBeLessThan(25)
    expect(Math.abs(view.y)).toBeLessThan(0.1)
    await remove()
    expect(await read('objects')).toEqual([])
    await close()
    await expect.poll(scene).toEqual(before)
    expect(errors).toEqual([])
  })
  test('edits trap effects and bounds, recovers from failures and selects markers in the scene', async ({ page }) => {
    const errors = await openBefallen(page)
    await page.route('**/traps?*', route => route.fulfill({ status: 503, json: { error: 'retry' } }), { times: 1 })
    const nav = page.getByRole('button', { name: 'Locations', exact: true })
    await chooseGameEditorMenuItem(page, 'Locations')
    await page.getByRole('button', { name: 'Traps', exact: true }).click()
    await expect(page.getByText('Could not load traps')).toBeVisible()
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(page.getByRole('button', { name: 'New Trap' })).toBeEnabled()
    await nav.click()
    const { base, panel, btn, num, list, read, place, remove, markers, close } = await locationsPanel(page, 'Traps')
    await btn('New Trap').click()
    const point = await place()
    await expect(panel.getByLabel('All Versions')).toHaveCount(0)
    await expect.poll(markers).toMatchObject({ meshes: ['location-bounds', 'location-trap'] })
    await num('Radius').fill('7.5')
    await num('Max Z Difference').fill('6')
    await num('Chance (%)').fill('22')
    await panel.getByLabel('Effect', { exact: true }).click()
    await page.getByRole('option', { name: 'Spell', exact: true }).click()
    await expect(btn('Save')).toBeDisabled()
    await panel.getByRole('combobox', { name: 'Spell', exact: true }).fill('Mist')
    await page.getByRole('option', { name: 'Preview Mist (#11)' }).click()
    await panel.getByLabel('Message', { exact: true }).fill('A mist rises.')
    await btn('Save').click()
    await expect(list).toHaveAccessibleName('Traps (1)')
    const [saved] = await read('traps')
    expect(saved).toMatchObject({ zone: 'befallen', version: 0, x: Math.round(point.x), y: Math.round(point.y),
      z: Math.round(point.z), radius: 7.5, chance: 22, maxzdiff: 6, effect: 0, effectvalue: 11, message: 'A mist rises.' })
    await panel.getByLabel('Effect', { exact: true }).click()
    await page.getByRole('option', { name: 'Damage' }).click()
    await num('Minimum').fill('3')
    await expect(btn('Save')).toBeDisabled()
    await num('Maximum').fill('10')
    await page.route(base + '/sage-edit/trap/' + saved.id, route => route.request().method() === 'PATCH'
      ? route.fulfill({ status: 500, json: { error: 'failed' } }) : route.continue())
    await btn('Save').click()
    await expect(page.getByText('Could not save trap')).toBeVisible()
    expect((await read('traps'))[0].effect).toBe(0)
    await page.unroute(base + '/sage-edit/trap/' + saved.id)
    await btn('Save').click()
    await expect(btn('Save')).toBeDisabled()
    await expect(btn('Reset')).toBeEnabled()
    expect((await read('traps'))[0]).toMatchObject({ effect: 4, effectvalue: 3, effectvalue_2: 10 })
    await btn('Zone Points').click()
    await expect.poll(markers).toMatchObject({ meshes: [] })
    await btn('Traps').click()
    await expect.poll(markers).toMatchObject({ meshes: ['location-trap'] })
    const target = await page.evaluate(async () => {
      const { ZoneController: zone, CameraController: { camera }, canvas } = (window as any).gameController
      const mesh = zone.scene.getMeshByName('location-trap')
      const center = mesh.position.clone()
      const rect = canvas.getBoundingClientRect()
      const x = rect.width / 2, y = rect.height / 2
      // The terrain placement can be beside a prop. Approach the marker
      // from a clear side, as for a waypoint, before the single real click.
      const blockers = []
      for (const [dx, dz] of [[4, 0], [-4, 0], [0, 4], [0, -4]]) {
        camera.position.set(center.x + dx, center.y + 2, center.z + dz)
        camera.setTarget(center)
        await new Promise<void>(resolve => zone.scene.onAfterRenderObservable.addOnce(() => resolve()))
        const picked = zone.scene.pick(x, y)?.pickedMesh
        if (picked === mesh) return { x: rect.left + x, y: rect.top + y }
        blockers.push(picked?.name)
      }
      throw new Error('Could not see trap marker from any side: ' + blockers.join(', '))
    })
    await page.mouse.click(target.x, target.y)
    await expect(num('Maximum')).toHaveValue('10')
    await remove()
    expect(await read('traps')).toEqual([])
    await close()
    expect(errors).toEqual([])
  })
  test('saves weighted spawn entries, time windows and content filters without changing other members', async ({ page }) => {
    const base = previewBaseUrl + '/api/v1/'
    const read = async () => (await (await page.request.get(base +
      'spawn_2s?where=zone__befallen&includes=Spawnentries.NpcType')).json())[0]
    const row = await read()
    const entry = row.spawnentries[0]
    const errors = await openBefallen(page)
    await selectAdvancedSpawn(page, row.id)
    const edit = () => page.getByRole('button', { name: /Add\/Edit Spawn Entries/ }).click()
    const dialog = page.getByRole('dialog', { name: 'Add/Edit Spawn Entries' })
    const save = dialog.getByRole('button', { name: 'Save', exact: true })
    const rules = () => dialog.getByRole('button', { name: 'Rules for ' + entry.npc_type.name }).click()
    const field = (name: string) => dialog.getByLabel(name, { exact: true })
    await edit()
    await expect(save).toBeDisabled()
    await field(entry.npc_type.name + ' chance').fill('0')
    await expect(save).toBeDisabled()
    await field(entry.npc_type.name + ' chance').fill('12')
    await expect(save).toBeEnabled()
    await dialog.locator('#add-new-spawn').fill('Sage Validation Dark Elf befallen')
    await page.getByRole('option', { name: /Sage Validation Dark Elf befallen/ }).click()
    await field('Sage Validation Dark Elf befallen chance').fill('3')
    await rules()
    await field('Start hour').fill('20')
    await field('End hour').fill('25')
    await expect(save).toBeDisabled()
    await field('End hour').fill('6')
    await field('Condition value').fill('2')
    await field('Min expansion').fill('3')
    await field('Required flags').fill('night')
    await field('Disabled flags').fill('closed')
    await save.click()
    await expect(dialog).toHaveCount(0)
    const result = (await read()).spawnentries
    expect(result).toHaveLength(2)
    expect(result.find((r: any) => r.npc_id === entry.npc_id)).toMatchObject({
      chance: 12, min_time: 20, max_time: 6, condition_value_filter: 2, min_expansion: 3,
      max_expansion: -1, content_flags: 'night', content_flags_disabled: 'closed',
    })
    expect(result.find((r: any) => r.npc_id !== entry.npc_id)).toMatchObject({
      chance: 3, min_time: 0, max_time: 0, condition_value_filter: 1, min_expansion: -1,
    })
    await expect(page.getByRole('combobox', { name: /Group #/ })).toContainText('Weight 12')
    await edit()
    await rules()
    await expect(field('Start hour')).toHaveValue('20')
    await expect(field('Required flags')).toHaveValue('night')
    await field('Required flags').fill('')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    expect((await read()).spawnentries).toEqual(result)
    expect(errors).toEqual([])
  })
  test('moves invisible doors, swaps their model and refuses stale edits after a remote change', async ({ page }) => {
    const base = previewBaseUrl + '/api/v1/'
    const [door] = await (await page.request.get(base + 'doors?where=zone__befallen')).json()
    const url = base + 'door/' + door.id
    const read = async () => (await page.request.get(url)).json()
    expect((await page.request.patch(url, { data: { ...door, opentype: 50 } })).ok()).toBe(true)
    const errors = await openBefallen(page)
    await chooseGameEditorMenuItem(page, 'Doors')
    const panel = page.getByRole('complementary', { name: 'Doors' })
    const field = (name: string) => panel.getByRole('spinbutton', { name: 'Door ' + name, exact: true })
    const markerCount = () => page.evaluate(() => (window as any).gameController.currentScene.meshes
      .filter((m: any) => m.name === 'location-door').length)
    await expect.poll(markerCount).toBe(1)
    await panel.getByRole('combobox', { name: /Placed Doors/ }).click()
    await page.getByRole('option', { name: /DOOR1/ }).click()
    const hit = await visibleTerrain(page)
    const move = panel.getByRole('button', { name: 'Move [R]' })
    await move.click()
    await page.keyboard.press('Escape')
    await expect(move).toBeEnabled()
    expect((await read()).pos_x).toBe(door.pos_x)
    const write = base + 'sage-edit/door/' + door.id
    const next = page.waitForResponse(r => r.url() === write && r.request().method() === 'PATCH')
    await move.click()
    await page.mouse.click(hit.clientX, hit.clientY)
    expect((await next).ok()).toBeTruthy()
    const moved = await read()
    expect(moved.pos_x).toBeCloseTo(hit.x, 3)
    expect(moved.pos_y).toBeCloseTo(hit.y, 3)
    expect(moved.pos_z).toBeCloseTo(hit.z, 3)
    const displayedX = String(Number(moved.pos_x.toFixed(3)))
    await expect(field('X')).toHaveValue(displayedX)
    await field('X').focus()
    await expect(field('X')).toHaveValue(displayedX)
    await field('X').blur()
    expect((await read()).pos_x).toBe(moved.pos_x)
    await panel.getByText('Behavior', { exact: true }).click()
    await field('Open Type').fill('0')
    await field('Open Type').press('Enter')
    await expect(panel.getByRole('button', { name: /Move\/Rotate/ })).toBeEnabled()
    await expect.poll(markerCount).toBe(0)
    const catalog = panel.getByRole('combobox', { name: 'Select Door' })
    await catalog.fill('chair2')
    await page.getByRole('option', { name: /\bchair2$/i }).click()
    await panel.getByRole('button', { name: 'Replace Model' }).click()
    await expect.poll(() => page.evaluate(() => (window as any).gameController.ZoneController.doorNode
      .getChildren().map((m: any) => m.metadata.doorModelName))).toEqual(['chair2'])
    await panel.getByText('Door Options', { exact: true }).click()
    await panel.getByLabel('No Key Ring').check()
    await expect.poll(read).toMatchObject({ nokeyring: 1, id: door.id, pos_x: moved.pos_x })
    const remote = { ...await read(), pos_x: 147 }
    await page.route(write, async route => {
      expect((await page.request.patch(url, { data: remote })).ok()).toBe(true)
      await route.continue()
    }, { times: 1 })
    const rejected = page.waitForResponse(r => r.url() === write && r.status() === 409)
    await field('X').fill('75')
    await expect(field('X')).toHaveValue('75')
    await field('X').press('Enter')
    await rejected
    await expect(panel.getByText('Door changed on the server')).toBeVisible()
    expect((await read()).pos_x).toBe(147)
    await panel.getByRole('button', { name: 'Reload', exact: true }).click()
    await expect(field('X')).toHaveValue('147')
    await panel.getByRole('button', { name: 'Close Doors' }).click()
    await expect.poll(markerCount).toBe(0)
    expect(errors).toEqual([])
  })
  test('renders distant terrain, fits narrow windows and releases previous zones', async ({ page }) => {
    const eqRoot = clientFixture
    const zones = ['befallen', 'arena', 'kaesora', 'iceclad', 'befallen']
    test.skip(zones.some(zone => !fs.existsSync(path.join(eqRoot, 'eqsage', 'zones', zone + '.glb'))),
      'requires local generated indoor, empty and outdoor zones')
    test.setTimeout(240000)
    await mockLiveFeed(page, [])
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.stack || error.message))
    await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(eqRoot))
    const search = zoneSearch(page)
    await search.waitFor()
    await page.evaluate(() => {
      const url = new URL(window.location.href)
      url.searchParams.set('sageValidation', '1')
      history.replaceState(null, '', url)
    })
    // A restored plan, a newly selected plan and the Live scene each own a
    // separate feed. Wait for each transition so even short visits are counted.
    const expected: string[] = []
    const expectConnections = async (...events: string[]) => {
      expected.push(...events)
      await expect.poll(() => page.evaluate(() => (window as any).connections)).toEqual(expected)
    }
    let baseline: number[] | undefined
    for (const [index, zone] of zones.entries()) {
      if (index) {
        await page.getByRole('button', { name: 'Game Editor menu', exact: true }).click()
        await page.getByRole('button', { name: 'Back to map', exact: true }).click()
        await expect(open3DButton(page)).toBeVisible()
        await expectConnections('start-0')
      }
      await search.fill(zone)
      await page.getByRole('option', { name: new RegExp(' - ' + zone + '$', 'i') }).click()
      if (index) await expectConnections('stop-0', 'start-0')
      else await expectConnections('start-0')
      // Slow down the cache check so the first dialog is visible before
      // the renderer replaces it. It used to name the previous zone.
      let resume: (() => void) | undefined
      if (zone === 'arena') {
        const held = new Promise<void>(resolve => { resume = resolve })
        await page.route('**/sage-fs/read-file**arena.json*', async route => {
          await held
          await route.continue()
        }, { times: 1 })
      }
      try {
        await open3DButton(page).click()
        if (zone === 'arena') await expect(page.getByRole('dialog', { name: 'Loading arena' })).toBeVisible()
      } finally {
        resume?.()
      }
      await waitForRealZoneReadiness(page)
      await expectConnections('stop-0')
      await expect.poll(() => page.evaluate(() => (window as any).__spireSageLastZoneValidation?.zone)).toBe(zone)
      const state = await page.evaluate(() => {
        const { ZoneController: z, SpawnController: spawns, engine } = (window as any).gameController
        const scene = z.scene
        const audit = (window as any).__spireSageLastZoneValidation
        return {
          cameras: scene.cameras.length,
          scenes: engine.scenes.length,
          callbacks: [z.clickCallbacks.length, spawns.clickCallbacks.length],
          doors: z.doorNode?.getChildren().length ?? 0,
          actors: Object.values(spawns.spawns).map((m: any) => m.spawnEntry.zone),
          resources: [scene.meshes.length, scene.materials.length, scene.textures.length, scene.animationGroups.length],
          missing: audit.visuals?.fallbackTextureCount,
          validated: audit.pass?.all,
        }
      })
      expect(state).toMatchObject({ cameras: 1, scenes: 1, callbacks: [1, 1] })
      if (zone === 'arena') {
        expect(state).toMatchObject({ actors: [], doors: 0 })
      } else {
        expect(state).toMatchObject({ actors: [zone, zone, zone], doors: 1, missing: 0, validated: true })
      }
      if (!index) baseline = state.resources
      if (index === zones.length - 1) expect(state.resources).toEqual(baseline)
      // Each new scene must own its stream, including an empty zone and
      // a return to the first zone. No old listener should reopen a feed.
      await page.getByRole('button', { name: 'Live', exact: true }).click()
      await expectConnections('start-0')
      await page.getByRole('button', { name: 'Edit', exact: true }).click()
      await expectConnections('stop-0')
      if (zone !== 'iceclad') continue

      const cameraPosition = () => page.evaluate(() =>
        (window as any).gameController.CameraController.camera.position.asArray())
      const initial = await cameraPosition()
      await page.setViewportSize({ width: 900, height: 800 })
      await expect.poll(cameraPosition).not.toEqual(initial)
      // A ready scene and valid camera can still render a completely black overview.
      const coverage = await page.evaluate(async () => {
        const { ZoneController: z, engine } = (window as any).gameController
        const width = engine.getRenderWidth()
        z.scene.render()
        const pixels = await engine.readPixels(0, Math.floor(engine.getRenderHeight() / 2) - 96, width, 192)
        let visible = 0
        let clipped = 0
        for (let offset = 0; offset < pixels.length; offset += 4) {
          if (Math.max(pixels[offset], pixels[offset + 1], pixels[offset + 2]) < 24) continue
          visible++
          const x = (offset / 4) % width
          if (x < 80 || x >= width - 80) clipped++
        }
        return { visible, clipped }
      })
      expect(coverage.visible).toBeGreaterThan(5000)
      expect(coverage.clipped).toBe(0)
      await page.evaluate(() => { (window as any).gameController.CameraController.camera.position.x += 10 })
      const moved = await cameraPosition()
      await page.setViewportSize({ width: 1280, height: 800 })
      await expect.poll(() => page.evaluate(() => (window as any).gameController.canvas.clientWidth)).toBe(1280)
      expect(await cameraPosition()).toEqual(moved)
    }
    expect(errors).toEqual([])
  })

  test('keeps terrain jumps clear of dungeon walls and approaches distant islands in stages', async ({ page }) => {
    test.skip(!fs.existsSync(path.join(clientFixture, 'eqsage', 'zones', 'erudsxing.glb')),
      'requires Erud’s Crossing')
    await page.setViewportSize({ width: 1280, height: 800 })
    const errors = await openBefallen(page)
    // Aim at the dungeon wall and the island ridge in EQ coordinates.
    // The viewport center can be open space between rooms.
    const project = (x: number, y: number, z: number) => page.evaluate(({ x, y, z }) => {
      const { currentScene: scene, canvas } = (window as any).gameController
      const Vector = scene.activeCamera.position.constructor
      const p = Vector.TransformCoordinates(new Vector(y, z, x), scene.getTransformMatrix())
      const rect = canvas.getBoundingClientRect()
      return [
        Math.round(rect.left + (1 + p.x) * rect.width / 2),
        Math.round(rect.top + (1 - p.y) * rect.height / 2),
      ] as [number, number]
    }, { x, y, z })
    const jump = async (x: number, y: number) => {
      const point = await page.evaluate(({ x, y }) => (window as any).gameController.ZoneController
        .pickZonePoint({ clientX: x, clientY: y })?.asArray(), { x, y })
      expect(point, `Expected terrain at (${x}, ${y})`).toHaveLength(3)
      await chooseGameEditorMenuItem(page, 'View')
      await page.getByRole('button', { name: 'Pick terrain' }).click()
      await page.mouse.click(x, y)
      await expect(page.locator('.raycast-tooltip')).toHaveCount(0)
      return page.evaluate(point => {
        const { ZoneController: zone, CameraController: { camera } } = (window as any).gameController
        const target = camera.position.constructor.FromArray(point)
        const distance = target.subtract(camera.position).length()
        camera.getViewMatrix(true)
        const forward = camera.getForwardRay(distance)
        const [hit] = zone.surfaceIntersections(forward)
        const center = zone.pickZonePoint({ clientX: innerWidth / 2, clientY: innerHeight / 2 })
        return {
          distance,
          centered: center && center.subtract(target).length() < 0.2,
          blocked: hit?.hit && hit.distance < distance - 0.2,
        }
      }, point)
    }
    const dungeon = await jump(...await project(-64.544, -511.321, -51.305))
    expect(dungeon.centered).toBe(true)
    expect(dungeon.blocked).toBeFalsy()
    expect(dungeon.distance).toBeGreaterThan(6)
    expect(dungeon.distance).toBeLessThanOrEqual(12.1)

    await page.getByRole('banner').getByRole('button', { name: /^Befallen\b/ }).click()
    await expect(open3DButton(page)).toBeVisible()
    await zoneSearch(page).fill('erudsxing')
    await page.getByRole('option', { name: / - erudsxing$/ }).click()
    await open3DButton(page).click()
    await waitForRealZoneReadiness(page)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const island = await jump(...await project(1426.354, -1036.295, 115.278))
    expect(island.centered).toBe(true)
    expect(island.blocked).toBeFalsy()
    expect(island.distance).toBeGreaterThan(150)
    expect(island.distance).toBeLessThan(800)
    const close = await jump(640, 400)
    expect(close.centered).toBe(true)
    expect(close.blocked).toBeFalsy()
    expect(close.distance).toBeCloseTo(12, 1)
    expect(errors).toEqual([])
  })

  test('zooms toward the pointer and jumps to terrain with cancel and previous view support', async ({ page }) => {
    const errors = await openBefallen(page)
    const point = await visibleTerrain(page)
    const position = () => page.evaluate(() => (window as any).gameController.CameraController.camera.position.asArray())
    const distance = async () => {
      const [y, z, x] = await position()
      return Math.hypot(x - point.x, y - point.y, z - point.z)
    }
    const start = await position()
    const originalRange = await distance()
    await page.mouse.move(point.clientX, point.clientY)
    await page.mouse.wheel(0, -100)
    await expect.poll(distance).toBeLessThan(originalRange * 0.9)
    await page.mouse.wheel(0, 100)
    await expect.poll(distance).toBeCloseTo(originalRange, 0)

    const viewAction = async (name: string) => {
      await chooseGameEditorMenuItem(page, 'View')
      await page.getByRole('dialog', { name: 'Camera' }).getByRole('button', { name, exact: true }).click()
      await expect(page.getByRole('dialog')).toHaveCount(0)
    }
    await viewAction('Zone overview')
    expect(await position()).toEqual(start)
    await viewAction('Pick terrain')
    await page.keyboard.press('Escape')
    await expect(page.locator('.raycast-tooltip')).toHaveCount(0)
    expect(await position()).toEqual(start)
    await viewAction('Pick terrain')
    await page.mouse.click(point.clientX, point.clientY)
    await expect(page.locator('.raycast-tooltip')).toHaveCount(0)
    // The camera normally stops 12 units out. With scenery enabled a wall
    // or prop can limit that approach. Verify the actual clearance as well.
    const range = await distance()
    const clearance = await page.evaluate(({ x, y, z }) => {
      const { CameraController: { camera }, ZoneController: zone } = (window as any).gameController
      const ray = camera.getForwardRay(12)
      ray.direction.scaleInPlace(-1)
      ray.origin.set(y, z, x).addInPlace(ray.direction.scale(0.05))
      const [hit] = zone.surfaceIntersections(ray)
      return hit ? hit.distance - 0.4 : 12
    }, point)
    expect(range).toBeCloseTo(clearance, 1)
    const viewport = page.viewportSize()!
    await page.mouse.move(viewport.width / 2, viewport.height / 2)
    await page.mouse.wheel(0, -100)
    await expect.poll(distance).toBeLessThan(range)
    expect(await distance()).toBeGreaterThan(range / 2)
    await viewAction('Previous view')
    expect(await position()).toEqual(start)
    expect(errors).toEqual([])
  })
  test('reloads a renumbered waypoint instead of applying a stale edit to its replacement', async ({ page }) => {
    const spawn = preview.state.spawns.find((row: any) => row.zone === 'befallen' && row.pathgrid)
    const onPath = (row: any) => row.zoneid === 36 && row.gridid === spawn.pathgrid
    const [first, second] = preview.state.gridEntries.filter(onPath)
    first.x = second.x
    first.y = second.y + 27
    const errors = await openBefallen(page)
    await selectAdvancedSpawn(page, spawn.id)
    const x = page.getByLabel('Waypoint X', { exact: true })
    const y = page.getByLabel('Waypoint Y', { exact: true })
    await expect(y).toHaveValue(String(first.y))
    const endpoint = previewBaseUrl + '/api/v1/sage-edit/grid_entry'
    const before = await (await page.request.get(endpoint + '/' + spawn.pathgrid + '?zoneid=36')).json()
    expect(before.points).toHaveLength(2)
    const deletion = await page.request.post(endpoint, { data: {
      action: 'delete', gridid: spawn.pathgrid, zoneid: 36, number: 1,
      expected: before.points, revision: before.revision,
    } })
    expect(deletion.ok()).toBeTruthy()
    const removed = await deletion.json()
    const append = await page.request.post(endpoint, { data: {
      action: 'add', gridid: spawn.pathgrid, zoneid: 36, spawn_id: spawn.id,
      expected: removed.points, revision: removed.revision, point: before.points[1],
    } })
    expect(append.ok()).toBeTruthy()
    const replacement = await append.json()
    expect(replacement.points).toEqual([{ ...before.points[1], number: 1 }, before.points[1]])
    expect(replacement.revision).not.toBe(before.revision)
    const failed = page.waitForResponse(endpoint + '/' + spawn.pathgrid)
    await x.fill('-88.5')
    await x.press('Enter')
    expect((await failed).status()).toBe(409)
    await expect(page.getByText(/Path changed on the server/)).toBeVisible()
    await expect(y).toHaveValue(String(second.y))
    await expect(x).toHaveValue(String(before.points[0].x))
    expect(second).toMatchObject({ number: 1, x: before.points[0].x })
    await expect(x).toBeEnabled()
    await x.fill('-31.5')
    await x.press('Enter')
    await expect.poll(() => second.x).toBe(-31.5)
    expect(errors).toEqual([])
  })

  test('preserves concurrent path edits and refuses to delete a changed spawn', async ({ page }) => {
    const errors = await openBefallen(page)
    const base = previewBaseUrl + '/api/v1/'
    const rows = await (await page.request.get(base + 'spawn_2s?where=zone__befallen')).json()
    const spawn = rows.find((row: any) => row.pathgrid)
    await selectAdvancedSpawn(page, spawn.id)
    const field = page.getByLabel('Waypoint X', { exact: true })
    await expect(field).toBeEnabled()
    const pointUrl = base + 'grid_entry/' + spawn.pathgrid +
      '?where=gridid__' + spawn.pathgrid + '.zoneid__36.number__1'
    const original = await (await page.request.get(pointUrl)).json()
    expect(original).toMatchObject({ gridid: spawn.pathgrid, zoneid: 36, number: 1 })
    const remote = { ...original, pause: original.pause + 9 }
    expect((await page.request.patch(pointUrl, { data: remote })).ok()).toBe(true)
    await field.fill('7.125')
    await field.press('Enter')
    await expect.poll(async () => (await page.request.get(pointUrl)).json())
      .toMatchObject({ x: 7.125, pause: remote.pause })
    await expect(field).toBeEnabled()
    const updated = { ...remote, x: -30 }
    expect((await page.request.patch(pointUrl, { data: updated })).ok()).toBe(true)
    await field.fill('7.5')
    await field.press('Enter')
    await expect(page.getByText(/Path changed on the server/)).toBeVisible()
    await expect(field).toHaveValue('-30')
    const spawnUrl = base + 'spawn_2/' + spawn.id
    const timer = spawn.respawntime + 60
    expect((await page.request.patch(spawnUrl, { data: { ...spawn, respawntime: timer } })).ok()).toBe(true)
    await page.getByRole('button', { name: 'Delete spawn' }).click()
    await page.getByRole('dialog', { name: 'Delete Spawn' }).getByRole('button', { name: 'Ok' }).click()
    await expect(page.getByText(/Reload the zone before deleting/)).toBeVisible()
    expect(await (await page.request.get(spawnUrl)).json()).toMatchObject({ id: spawn.id, respawntime: timer })
    expect(await (await page.request.get(pointUrl)).json()).toMatchObject(updated)
    expect(errors).toEqual([])
  })
  test('keeps missing NPCs pickable without counting markers as loaded models', async ({ page }) => {
    test.setTimeout(150000)
    const characters = ['global_chr.s3d', 'globalerf_chr.s3d', 'globaldam_chr.s3d', 'globaldwf_chr.s3d']
    test.skip(!characters.every(name => fs.existsSync(path.join(clientFixture, name))),
      'requires the Befallen fixture character archives')
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    const api = previewBaseUrl + '/api/v1'
    const [spawn] = await (await page.request.get(api + '/spawn_2s?where=zone__befallen')).json()
    await withArchiveFixture(page, ['befallen.s3d'], async root => {
      await page.goto(previewBaseUrl + '/sage?sageEqDir=' + encodeURIComponent(root))
      await zoneSearch(page).fill('befallen')
      await page.getByRole('option', { name: 'Befallen - befallen', exact: true }).click()
      await open3DButton(page).click()
      await waitForRealZoneReadiness(page)
      const markers = () => page.evaluate(() => {
        const gc = (window as any).gameController
        const pins = gc.currentScene.meshes.filter((m: any) => m.metadata?.missingSpawnModel && m.isEnabled())
        const stats = (window as any).__spireSageSpawnStats
        return {
          models: Object.keys(gc.SpawnController.spawns).length,
          loaded: stats.loaded,
          requested: stats.requested,
          missing: stats.missingModelMarkerCount,
          ids: pins.map((m: any) => m.metadata.spawn.id),
          textures: new Set(pins.map((m: any) => m.material.diffuseTexture)).size,
        }
      })
      expect(await markers()).toMatchObject({
        models: 0, loaded: 0, requested: 3, missing: 3, textures: 1, ids: expect.arrayContaining([spawn.id]),
      })
      expect((await markers()).ids).toHaveLength(3)
      await chooseGameEditorMenuItem(page, 'Spawns')
      await page.getByLabel('Spawn Filter', { exact: true }).fill(String(spawn.id))
      await page.getByRole('button', { name: 'Edit', exact: true }).click()
      const pin = () => page.evaluate(id => {
        const gc = (window as any).gameController
        const scene = gc.currentScene
        const marker = scene.meshes.find((m: any) => m.metadata?.missingSpawnModel && m.metadata.spawn.id === id)
        const rect = gc.canvas.getBoundingClientRect()
        const viewport = scene.activeCamera.viewport.toGlobal(rect.width, rect.height)
        const V = marker.position.constructor
        const p = V.Project(V.Zero(), marker.computeWorldMatrix(true), scene.getTransformMatrix(), viewport)
        return { x: rect.left + p.x, y: rect.top + p.y, serverX: marker.position.z,
          picked: scene.pick(p.x, p.y)?.pickedMesh === marker }
      }, spawn.id)
      await expect.poll(async () => (await pin()).picked).toBe(true)
      await page.getByRole('button', { name: 'Close spawn editor' }).click()
      await expect.poll(async () => (await pin()).picked).toBe(true)
      const point = await pin()
      await page.mouse.click(point.x, point.y)
      await expect(page.getByRole('heading', { name: 'Spawn #' + spawn.id })).toBeVisible()
      await expect(page.getByText('NPC model unavailable', { exact: true })).toBeVisible()
      await openSpawnDetails(page)
      const field = page.getByLabel('Spawn X', { exact: true })
      await field.fill('14.625')
      await field.press('Enter')
      await expect.poll(async () => (await pin()).serverX).toBeCloseTo(14.625)
      await expect.poll(async () => (await (await page.request.get(api + '/spawn_2/' + spawn.id)).json()).x)
        .toBe(14.625)
      await page.getByRole('button', { name: 'Delete spawn' }).click()
      await page.getByRole('dialog').getByRole('button', { name: /OK|Confirm/i }).click()
      await expect.poll(async () => (await markers()).ids).toHaveLength(2)
      expect(await markers()).toMatchObject({ requested: 2, loaded: 0, missing: 2 })
      expect((await markers()).ids).not.toContain(spawn.id)

      for (const file of characters) {
        await fs.promises.copyFile(path.join(clientFixture, file), path.join(root, file))
      }
      const generation = await page.evaluate(() => (window as any).gameController.ZoneController.loadGeneration)
      await chooseGameEditorMenuItem(page, 'Reload')
      await expect.poll(() => page.evaluate(() => (window as any).gameController.ZoneController.loadGeneration),
        { timeout: 30000 }).toBeGreaterThan(generation)
      await waitForRealZoneReadiness(page)
      expect(await markers()).toEqual({ models: 2, loaded: 2, requested: 2, missing: 0, textures: 0, ids: [] })
      expect(errors).toEqual([])
    })
  })

  test('shares appearance materials across a crowd and keeps empty groups editable in place', async ({ page }) => {
    const base = previewBaseUrl + '/api/v1'
    const residents = await (await page.request.get(base + '/spawn_2s?where=zone__befallen')).json()
    const [original] = residents
    await page.route('**/api/v1/spawn_2s?*', async route => {
      const response = await route.fetch()
      const rows = await response.json()
      if (!rows.length || !rows.some((row: any) => row.id === original.id)) {
        await route.fulfill({ response })
        return
      }
      const populated = rows.filter((row: any) => row.id !== original.id)
      const empty = rows.find((row: any) => row.id === original.id)
      const crowd = Array.from({ length: 18 }, (_, i) => ({
        ...populated[i % populated.length], id: 90000 + i, x: original.x + 12 * (i + 1), pathgrid: 0,
      }))
      await route.fulfill({ response, json: [...populated, { ...empty, spawnentries: [] }, ...crowd] })
    })
    const errors = await openBefallen(page)
    const sceneState = () => page.evaluate(() => {
      const { SpawnController: spawns, ZoneController: { scene } } = (window as any).gameController
      const swaps = scene.materials.filter((m: any) => m.metadata?.spireAppearanceTexturePending != null)
      const keys = swaps.map((m: any) => m.metadata.spireHeadSwapKey || m.name)
      const ring = spawns.targetRing
      return {
        count: Object.keys(spawns.spawns).length,
        animations: scene.animationGroups.length,
        // A body only a few pixels tall rests until the camera comes closer.
        playing: Object.values(spawns.spawns).filter((actor: any) => actor.idlePaused ||
          actor.animationGroups.some((group: any) => group.isPlaying)).length,
        swaps: keys.length,
        duplicates: keys.length - new Set(keys).size,
        ringId: ring?.metadata?.spawnId,
        ringX: ring?.getBoundingInfo()?.boundingBox.centerWorld.z,
        rings: scene.meshes.filter((m: any) => m.id === 'spawn-target-ring').length,
      }
    })
    expect(await sceneState()).toMatchObject({ count: 20, animations: 20, playing: 20, duplicates: 0, rings: 0 })
    expect((await sceneState()).swaps).toBeGreaterThan(0)
    await selectSpawnFromScene(page, 90017)
    await expect.poll(sceneState).toMatchObject({ ringId: 90017, rings: 1 })
    await chooseGameEditorMenuItem(page, 'Spawns')
    const list = page.getByRole('dialog')
    await list.getByLabel('Spawn Filter', { exact: true }).fill(String(original.id))
    await list.getByRole('button', { name: 'Edit', exact: true }).click()
    await expect.poll(sceneState).toMatchObject({ ringId: original.id, rings: 1 })
    await expect.poll(async () => (await sceneState()).ringX).toBeCloseTo(original.x, 2)
    const field = page.getByLabel('Spawn X', { exact: true })
    await field.fill('14.625')
    await field.press('Enter')
    await expect.poll(async () => (await sceneState()).ringX).toBeCloseTo(14.625, 2)
    await expect.poll(async () => (await (await page.request.get(base + '/spawn_2/' + original.id)).json()).x)
      .toBe(14.625)
    await page.getByRole('button', { name: 'Close spawn editor' }).click()
    await expect.poll(sceneState).toMatchObject({ duplicates: 0, rings: 0 })
    expect(errors).toEqual([])
  })
  test('releases empty imports and cleans up partial door loads before retrying', async ({ page }) => {
    const eqRoot = clientFixture
    test.skip(!fs.existsSync(path.join(eqRoot, 'eqsage', 'objects', 'door2.glb')), 'requires a second local door model')
    const errors = await openBefallen(page)
    const base = previewBaseUrl + '/api/v1'
    const [first] = await (await page.request.get(base + '/doors?where=zone__befallen')).json()
    const { id, ...values } = first
    const created = await page.request.put(base + '/door', {
      data: { ...values, name: 'door2', doorid: first.doorid + 1, pos_x: first.pos_x + 20 },
    })
    expect(created.ok()).toBeTruthy()
    const second = await created.json()
    const empty = await page.evaluate(async () => {
      const g = (window as any).gameController
      const z = g.ZoneController
      const s = z.scene
      const inventory = () => [
        s.meshes.length, s.transformNodes.length, s.materials.length, s.multiMaterials.length,
        s.textures.length, s.animationGroups.length, s.skeletons.length,
      ]
      // Valid glTF scene, but no renderable geometry.
      const json = new TextEncoder().encode(JSON.stringify({
        asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: 'empty' }],
      }))
      const glb = new Uint8Array(20 + Math.ceil(json.length / 4) * 4).fill(32)
      new Uint32Array(glb.buffer, 0, 5).set([0x46546c67, 2, glb.byteLength, glb.byteLength - 20, 0x4e4f534a])
      glb.set(json, 20)
      const load = g.loadEQGltfFile
      const before = inventory()
      try {
        g.loadEQGltfFile = async () => glb.buffer
        const placed = await z.instantiateObjects('empty', [{}, {}, {}], { editable: true })
        return { before, after: inventory(), count: placed.length }
      } finally {
        g.loadEQGltfFile = load
      }
    })
    expect(empty.count).toBe(0)
    expect(empty.after).toEqual(empty.before)
    await page.evaluate(() => {
      const z = (window as any).gameController.ZoneController
      const instantiate = z.instantiateObjects
      z.instantiateObjects = async function (name: string, ...args: any[]) {
        if (name === 'door2' && args[1]?.editable) {
          z.instantiateObjects = instantiate
          ;(window as any).__partialDoorCount = z.doorNode.getChildren().length
          throw new Error('Interrupted model import')
        }
        return instantiate.call(this, name, ...args)
      }
    })
    const doorIds = () => page.evaluate(() => {
      const z = (window as any).gameController.ZoneController
      return z.doorNode?.getChildren().map((child: any) => child.dataReference.id) ?? null
    })
    await chooseGameEditorMenuItem(page, 'Reload')
    await expect(page.getByText('Could not load doors', { exact: true })).toBeVisible({ timeout: 30000 })
    await waitForRealZoneReadiness(page)
    expect(await page.evaluate(() => (window as any).__spireSageLastZoneValidation)).toMatchObject({
      loadFailures: ['doors'], pass: { records: false, doors: false, all: false },
    })
    expect(await page.evaluate(() => (window as any).__partialDoorCount)).toBe(1)
    expect(await doorIds()).toEqual([])
    const actor = await page.evaluateHandle(() => Object.values((window as any).gameController.SpawnController.spawns)[0])
    const spawnId = await actor.evaluate((a: any) => a.spawnEntry.id)
    await selectSpawnFromScene(page, spawnId)
    await openSpawnDetails(page)
    const spawnX = page.getByLabel('Spawn X', { exact: true })
    await expect(spawnX).toBeEnabled()
    const row = await (await page.request.get(base + '/spawn_2/' + spawnId)).json()
    const remote = await page.request.patch(base + '/spawn_2/' + spawnId, { data: { ...row, x: row.x + 1 } })
    expect(remote.ok()).toBe(true)
    await page.getByLabel('Spawn Y', { exact: true }).fill('15.5')
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(spawnX).toHaveValue(String(row.x + 1))
    await expect.poll(doorIds, { timeout: 30000 }).toEqual([id, second.id])
    await waitForRealZoneReadiness(page)
    expect(await doorIds()).toEqual([id, second.id])
    await expect(spawnX).toHaveValue(String(row.x + 1))
    expect(await actor.evaluate(a => !!a && Object.values((window as any).gameController.SpawnController.spawns).includes(a))).toBe(true)
    await actor.dispose()
    expect(errors).toEqual([])
  })
  test('recovers a failed scene load with Retry or Back to map and leaves one working renderer', async ({ page }) => {
    const errors = await openBefallen(page)
    const menu = page.getByRole('button', { name: 'Game Editor menu', exact: true })
    const failReload = async () => {
      if (await menu.getAttribute('aria-expanded') === 'false') await menu.click()
      await page.evaluate(() => {
        const zone = (window as any).gameController.ZoneController
        const load = zone.loadModel
        zone.loadModel = async function () {
          this.loadModel = load
          throw new Error('Interrupted terrain load')
        }
      })
      await page.getByRole('button', { name: 'Reload', exact: true }).click()
      await expect(page.getByRole('alert').getByText('Interrupted terrain load', { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Spawns', exact: true })).toBeDisabled()
    }
    await failReload()
    await page.getByRole('alert').getByRole('button', { name: 'Retry', exact: true }).click()
    await waitForRealZoneReadiness(page)
    if (await menu.getAttribute('aria-expanded') === 'false') await menu.click()
    await expect(page.getByRole('button', { name: 'Spawns', exact: true })).toBeEnabled({ timeout: 30000 })
    expect(await page.evaluate(() => (window as any).gameController.currentScene.getEngine().scenes.length)).toBe(1)
    await failReload()
    await page.getByRole('alert').getByRole('button', { name: 'Back to map', exact: true }).click()
    await expect(zoneSearch(page)).toBeVisible()
    await expect(gameEditor(page).getByRole('region', { name: 'Befallen map', exact: true })).toBeVisible()
    await expect(page.locator('#renderCanvas')).toHaveCount(0)
    expect(errors).toEqual([])
  })
  test('protects a location draft and a pending save when switching directly to a scene spawn', async ({ page }) => {
    const errors = await openBefallen(page)
    const { base, panel, btn, num, list, place, markers, read } = await locationsPanel(page, 'Zone Points')
    const [spawn] = await read('spawn_2s?where=zone__befallen')
    const selected = async () => (await readSpawnSceneState(page, spawn.id)).selectedSpawnId
    await btn('New Zone Point').click()
    await place()
    await panel.getByRole('combobox', { name: 'Destination Zone' }).fill('blackburrow')
    await page.getByRole('option', { name: /^blackburrow / }).click()
    await num('Width').fill('17')
    await selectSpawnFromScene(page, spawn.id)
    await page.getByRole('button', { name: 'Keep editing' }).click()
    await expect(num('Width')).toHaveValue('17')
    expect(await selected()).toBeNull()
    expect(await read('zone_points')).toEqual([])

    let resume!: () => void
    const held = new Promise<void>(resolve => { resume = resolve })
    await page.route(base + '/sage-edit/zone_point', async route => {
      await held
      await route.continue()
    }, { times: 1 })
    try {
      const saving = page.waitForRequest(request =>
        request.method() === 'POST' && request.url() === base + '/sage-edit/zone_point')
      await btn('Save').click()
      await saving
      await expect(num('Width')).toBeDisabled()
      await selectSpawnFromScene(page, spawn.id)
      await page.getByRole('button', { name: 'Back to map', exact: true }).click()
      await expect(panel).toBeVisible()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(gameEditor(page)).toHaveCount(0)
      expect(await selected()).toBeNull()
    } finally {
      resume()
    }
    await expect(list).toHaveAccessibleName('Zone Points (1)')
    await num('Width').fill('30')
    await selectSpawnFromScene(page, spawn.id)
    await page.getByRole('button', { name: 'Discard', exact: true }).click()
    await expect(page.getByRole('complementary', { name: 'Spawn editor' })).toBeVisible()
    await expect(panel).toHaveCount(0)
    await expect.poll(markers).toEqual({ meshes: [], materials: 0, active: false })
    expect(await selected()).toBe(spawn.id)
    expect(await read('zone_points')).toMatchObject([{ width: 17 }])
    expect(errors).toEqual([])
  })
  test('distinguishes invalid and failed waypoint loads from a valid empty path and recovers in place', async ({ page }) => {
    const report = () => page.evaluate(() => {
      const result = (window as any).__spireSageLastZoneValidation
      return result && { failures: result.loadFailures, pass: result.pass, points: result.gridPathPoints, time: result.timestamp }
    })
    let attempts = 0
    await page.route('**/api/v1/grid_entries?*', route => {
      attempts++
      return attempts === 1 ? route.fulfill({ json: { unexpected: true } })
        : route.fulfill({ status: 503, json: { error: 'interrupted' } })
    }, { times: 2 })
    const errors = await openBefallen(page)
    const failed = { failures: ['waypoints'], points: 0, pass: { records: false, all: false } }
    const initial = await report()
    expect(initial).toMatchObject(failed)
    const warning = page.getByText('Could not load waypoints', { exact: true })
    await expect(warning).toBeVisible()
    await page.evaluate(() => {
      const url = new URL(window.location.href)
      url.searchParams.set('sageValidation', '1')
      history.replaceState(null, '', url)
    })
    const retry = page.getByRole('button', { name: 'Retry', exact: true })
    await retry.click()
    await expect.poll(async () => {
      const next = await report()
      return next?.time !== initial.time ? next : null
    }, { timeout: 15000 }).toMatchObject(failed)
    await expect(warning).toBeVisible()
    await retry.click()
    await expect.poll(report, { timeout: 15000 }).toMatchObject({ failures: [], pass: { records: true, all: true } })
    expect((await report()).points).toBeGreaterThan(0)
    await expect(warning).toHaveCount(0)
    await page.route('**/api/v1/grid_entries?*', route => route.fulfill({ json: [] }), { times: 1 })
    await chooseGameEditorMenuItem(page, 'Reload')
    await expect.poll(report, { timeout: 15000 }).toMatchObject({
      failures: [], points: 0, pass: { records: true, all: true },
    })
    await expect(warning).toHaveCount(0)
    expect(errors).toEqual([])
  })
  test('warns when an explicit undo conflicts with an unconfirmed move during recovery', async ({ page }) => {
    const base = previewBaseUrl + '/api/v1'
    const row = preview.state.spawns.find((s: any) => s.zone === 'befallen')
    const originalX = row.x
    const url = base + '/spawn_2/' + row.id
    const write = base + '/sage-edit/spawn_2/' + row.id
    const errors = await openBefallen(page)
    await selectAdvancedSpawn(page, row.id)
    const x = page.getByLabel('Spawn X', { exact: true })
    const writes: number[] = []
    page.on('request', req => {
      if (req.url() === write && req.method() === 'PATCH') writes.push(req.postDataJSON().changes.x)
    })
    await page.route(write, async route => {
      const saved = await route.fetch()
      expect(saved.ok()).toBe(true)
      await saved.dispose()
      await route.abort('failed')
    }, { times: 1 })
    const recovery = await holdSpawnRecovery(page, url)
    try {
      await x.fill(String(originalX + 17))
      await expect(page.getByText(/Could not confirm the save for spawn/)).toBeVisible()
      await expect(x).toHaveValue(String(originalX))
      await x.fill(String(originalX + 2))
      await recovery.waitForRetry()
      await x.fill(String(originalX))
    } finally {
      recovery.release()
    }
    await expect(page.getByText(/changed on the server/)).toBeVisible()
    await expect(x).toHaveValue(String(originalX + 17))
    expect(writes).toEqual([originalX + 17])
    expect(await (await page.request.get(url)).json()).toMatchObject({ x: originalX + 17 })
    await x.fill(String(originalX))
    await expect.poll(async () => (await page.request.get(url)).json()).toMatchObject({ x: originalX })
    expect(writes).toEqual([originalX + 17, originalX])
    expect(errors).toEqual([])
  })

  test('accepts a retried float32 move during recovery and saves only the new timer', async ({ page }) => {
    const base = previewBaseUrl + '/api/v1'
    const row = preview.state.spawns.find((s: any) => s.zone === 'befallen')
    const original = row.x
    const target = original + 17.1234567
    const stored = Math.fround(target)
    expect(stored).not.toBe(target)
    const timer = row.respawntime + 1
    const url = base + '/spawn_2/' + row.id
    const write = base + '/sage-edit/spawn_2/' + row.id
    const errors = await openBefallen(page)
    await selectAdvancedSpawn(page, row.id)
    const x = page.getByLabel('Spawn X', { exact: true })
    const writes: Record<string, number>[] = []
    await page.route(write, async route => {
      const body = route.request().postDataJSON()
      writes.push(body.changes)
      if (writes.length > 1) return route.continue()
      const response = await route.fetch({ postData: { ...body, changes: { x: stored } } })
      expect(response.ok()).toBe(true)
      await response.dispose()
      await route.abort('failed')
    })
    const recovery = await holdSpawnRecovery(page, url)
    try {
      await x.fill(String(target))
      await expect(page.getByText(/Could not confirm the save for spawn/)).toBeVisible()
      await expect(x).toHaveValue(String(original))
      await x.fill(String(target))
      await recovery.waitForRetry()
      await page.getByLabel('Respawn (s)').fill(String(timer))
    } finally {
      recovery.release()
    }
    await page.getByRole('button', { name: 'Close spawn editor' }).click()
    await expect.poll(async () => (await page.request.get(url)).json()).toMatchObject({ x: stored, respawntime: timer })
    expect(writes).toEqual([{ x: target }, { respawntime: timer }])
    await expect(page.getByText(/changed on the server/)).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('rereads an unconfirmed spawn move before creating the first waypoint', async ({ page }) => {
    const base = previewBaseUrl + '/api/v1'
    const row = preview.state.spawns.find((s: any) => s.zone === 'befallen')
    row.pathgrid = 0
    preview.state.spawnentries = preview.state.spawnentries.filter((e: any) => e.spawngroup_id !== row.spawngroup_id)
    const originalX = row.x
    const errors = await openBefallen(page)
    await chooseGameEditorMenuItem(page, 'Spawns')
    await page.getByRole('row').filter({ hasText: '#' + row.id }).getByRole('button', { name: 'Edit' }).click()
    const x = page.getByLabel('Spawn X', { exact: true })
    const add = page.getByRole('button', { name: 'Add grid waypoint' })
    const attempts: number[] = []
    page.on('request', request => {
      if (request.url() === base + '/sage-edit/grid_entry') attempts.push(request.postDataJSON().point.x)
    })
    await page.route(base + '/sage-edit/spawn_2/' + row.id, async route => {
      const saved = await route.fetch()
      expect(saved.ok()).toBe(true)
      await saved.dispose()
      await route.abort('failed')
    }, { times: 1 })
    await page.route(base + '/spawn_2/' + row.id,
      route => route.fulfill({ status: 503, json: { error: 'offline' } }), { times: 1 })
    await addWaypointDuringMove(page, base + '/sage-edit/spawn_2/' + row.id, x, originalX + 17, add)
    await expect(x).toHaveValue(String(originalX))
    await expect(add).toBeEnabled()
    expect(attempts).toEqual([])
    expect(await (await page.request.get(base + '/spawn_2/' + row.id)).json()).toMatchObject({ x: originalX + 17 })
    await add.click()
    await expect(page.getByLabel('Waypoint X', { exact: true })).toHaveValue(String(originalX + 17))
    await expect(x).toHaveValue(String(originalX + 17))
    expect(attempts).toEqual([originalX + 17])
    expect(errors).toEqual([])
  })

  test('recovers a committed first waypoint after losing the response and the first link lookup', async ({ page }) => {
    const base = previewBaseUrl + '/api/v1'
    const original = preview.state.spawns.find((row: any) => row.zone === 'befallen')
    original.pathgrid = 0
    preview.state.spawnentries = preview.state.spawnentries.filter((e: any) => e.spawngroup_id !== original.spawngroup_id)
    const read = async () => (await page.request.get(base + '/spawn_2/' + original.id)).json()
    const errors = await openBefallen(page)
    await chooseGameEditorMenuItem(page, 'Spawns')
    const list = page.getByRole('dialog')
    await list.getByLabel('Spawn Filter', { exact: true }).fill(String(original.id))
    await list.getByRole('button', { name: 'Edit', exact: true }).click()
    const spawnX = page.getByLabel('Spawn X', { exact: true })
    const add = page.getByRole('button', { name: 'Add grid waypoint' })
    const originalX = original.x
    const path = base + '/sage-edit/grid_entry'
    const requests: string[] = []
    page.on('request', req => {
      if (req.url() === path) requests.push(req.postDataJSON().action)
    })
    await page.route(base + '/sage-edit/spawn_2/' + original.id,
      route => route.fulfill({ status: 503, json: { error: 'write rejected' } }), { times: 1 })
    await addWaypointDuringMove(page, base + '/sage-edit/spawn_2/' + original.id, spawnX, originalX + 27, add)
    await expect(spawnX).toHaveValue(String(originalX))
    await expect(add).toBeEnabled()
    expect((await read()).pathgrid).toBe(0)
    expect(requests).toEqual([])

    await page.route(path, async route => {
      const result = await route.fetch()
      expect(result.ok()).toBe(true)
      await result.dispose()
      await route.abort('failed')
    }, { times: 1 })
    await page.route(base + '/spawn_2/' + original.id, route =>
      route.fulfill({ status: 503, json: { error: 'temporarily offline' } }), { times: 1 })
    await add.click()
    const retry = page.getByRole('button', { name: 'Retry grid' })
    await expect(retry).toBeEnabled()
    await expect(add).toBeDisabled()
    const linked = (await read()).pathgrid
    expect(linked).toBeGreaterThan(0)
    await retry.click()
    await expect(page.getByLabel('Waypoint X', { exact: true })).toHaveValue(String(originalX))
    await expect(retry).toHaveCount(0)
    await expect(add).toBeEnabled()
    expect(requests).toEqual(['add'])
    expect((await read()).pathgrid).toBe(linked)
    expect(errors).toEqual([])
  })

  test('Spire home leaves the world or zone map through the router and releases Live', async ({ page }) => {
    await mockLiveFeed(page, [])
    await page.goto(previewBaseUrl + '/game-editor')
    await page.evaluate(() => { (window as any).spireNavigation = true })
    const home = page.getByRole('link', {name: 'Spire home', exact: true})
    for (const zoom of [false, true]) {
      await expect(zoneSearch(page)).toBeVisible()
      if (zoom) {
        await zoneSearch(page).fill('befallen')
        await page.getByRole('option', {name: 'Befallen - befallen', exact: true}).press('Enter')
        await expect.poll(() => page.evaluate(() => (window as any).connections)).toEqual(['start-0'])
      }
      await expect(gameEditor(page).locator('.spire-editor-name')).toHaveText('Spire Game Editor')
      await expect(home).toHaveAttribute('href', '/')
      await home.press('Enter')
      await expect(page).toHaveURL(previewBaseUrl + '/')
      await expect(page.locator('.sage-root')).toHaveCount(0)
      expect(await page.evaluate(() => (window as any).spireNavigation)).toBe(true)
      if (zoom) {
        await expect.poll(() => page.evaluate(() => (window as any).connections)).toEqual(['start-0', 'stop-0'])
      } else {
        await page.goBack()
      }
    }
  })

  test('Spire home works in Edit, Play and Live without a hard reload', async ({ page }) => {
    await mockLiveFeed(page, [])
    const errors = await openBefallen(page)
    const home = page.getByRole('link', {name: 'Spire home', exact: true})
    const button = (name: string) => page.getByRole('button', {name, exact: true})
    await page.evaluate(() => { (window as any).spireNavigation = true })
    await expect(home).toBeVisible()
    await button('Play').click()
    await expect(button('Exit Play')).toBeVisible()
    await expect(home).toBeVisible()
    await button('Live').click()
    await expect(page.getByRole('combobox', {name: 'Follow entity'})).toBeVisible()
    await home.click()
    await expect(page).toHaveURL(previewBaseUrl + '/')
    await expect(page.locator('.sage-root')).toHaveCount(0)
    expect(await page.evaluate(() => (window as any).spireNavigation)).toBe(true)
    await expect.poll(() => page.evaluate(() => (window as any).connections)).toEqual(['start-0', 'stop-0'])
    expect(errors).toEqual([])
  })

  test('restores Spire scrolling, fonts and responsive zoom on browser Back and Forward', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(previewBaseUrl + '/')
    const home = page.getByRole('link', { name: /\bGame Editor$/ })
    const layout = () => page.evaluate(() => {
      const body = getComputedStyle(document.body)
      return [body.fontFamily, body.zoom, body.overflowY, getComputedStyle(document.documentElement).overflowY]
    })
    await expect(home).toBeVisible()
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(850)
    const original = await layout()
    await page.evaluate(root => localStorage.setItem('eqdir', root), clientFixture)
    await home.click()
    for (let visit = 0; visit < 2; ++visit) {
      if (visit) await page.goForward()
      await expect(page.locator('.sage-root')).toBeVisible()
      await expect(page.locator('#eqsage-embed-style')).toHaveCount(1)
      await expect(gameEditor(page)).toBeVisible({ timeout: 30000 })
      await page.goBack()
      await expect(home).toBeVisible()
      await expect.poll(layout).toEqual(original)
      await expect(page.locator('#eqsage-embed-style')).toHaveCount(0)
      await page.mouse.move(660, 420)
      await page.mouse.wheel(0, 420)
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
      // The router normally restores a saved offset after 400 ms. Check
      // beyond that point so a brief scroll followed by a reset fails.
      await page.waitForTimeout(500)
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
      await page.evaluate(() => window.scrollTo(0, 0))
    }

    await page.evaluate(() => window.scrollTo(0, 48))
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(48)
    await home.click()
    await expect(page.locator('.sage-root')).toBeVisible()
    await page.goBack()
    await expect(home).toBeVisible()
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(48)

    await page.goForward()
    await expect(page.locator('.sage-root')).toBeVisible()
    await page.goBack()
    await expect(home).toBeVisible()
    await page.mouse.move(660, 420)
    await page.mouse.wheel(0, 420)
    await page.waitForTimeout(500)
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(48)
  })

  test('browser Back preserves a zone draft until discarded and clears the guard on exit', async ({ page }) => {
    const errors = await openBefallen(page, { fromHome: true })
    const home = page.getByRole('link', { name: /\bGame Editor$/ })
    await chooseGameEditorMenuItem(page, 'Zone')
    const name = page.getByRole('textbox', { name: 'Long Name', exact: true })
    await name.fill('Befallen Review')
    const keep = page.getByRole('button', { name: 'Keep editing' })
    for (const dismiss of [
      () => keep.click(),
      () => page.keyboard.press('Escape'),
      () => page.mouse.click(12, 12), // Outside the confirmation dialog
    ]) {
      await page.goBack()
      await expect(keep).toBeVisible()
      await dismiss()
      await expect(keep).toHaveCount(0)
      await expect(page).toHaveURL(previewBaseUrl + '/game-editor')
      await expect(name).toHaveValue('Befallen Review')
    }
    await page.goBack()
    await page.getByRole('button', { name: 'Discard', exact: true }).click()
    await expect(home).toBeVisible()
    await expect(page.locator('.sage-root')).toHaveCount(0)
    await page.goForward()
    await expect(zoneSearch(page)).toBeVisible({ timeout: 30000 })
    await page.goBack()
    await expect(home).toBeVisible()
    expect(errors).toEqual([])
  })

  test('Spire home lets the user keep a pending Locations draft or discard it before leaving', async ({ page }) => {
    const { btn, errors } = await openSceneTools(page)
    await chooseGameEditorMenuItem(page, 'Locations')
    await btn('New Zone Point').click()
    const panel = page.getByRole('complementary', {name: 'Locations'})
    const field = panel.getByRole('spinbutton', {name: 'X', exact: true})
    await field.fill('47')
    const home = btn('Spire home')
    await home.click()
    await btn('Keep editing').click()
    await expect(field).toHaveValue('47')
    await home.click()
    await btn('Discard').click()
    await expect(page).toHaveURL(previewBaseUrl + '/')
    await expect(page.locator('.sage-root')).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('browser Back checks unsaved spawn properties and group entries', async ({ page }) => {
    const errors = await openBefallen(page, { fromHome: true })
    const [row] = await (await page.request.get(previewBaseUrl + '/api/v1/spawn_2s?where=zone__befallen')).json()
    await selectAdvancedSpawn(page, row.id)
    const keep = async (field: Locator) => {
      await field.fill('37')
      await page.goBack()
      await page.getByRole('button', { name: 'Keep editing' }).click()
      await expect(page).toHaveURL(previewBaseUrl + '/game-editor')
      await expect(field).toHaveValue('37')
    }
    await page.getByRole('button', { name: 'Rules', exact: true }).click()
    await keep(page.getByLabel('Condition ID', { exact: true }))
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.getByRole('button', { name: /Add\/Edit Spawn Entries/ }).click()
    await keep(page.getByRole('spinbutton', { name: / chance$/ }))
    await page.goBack()
    await page.getByRole('button', { name: 'Discard', exact: true }).click()
    await expect(page.getByRole('link', { name: /\bGame Editor$/ })).toBeVisible()
    expect(errors).toEqual([])
  })

  test('browser Back commits a focused door field before unloading the scene', async ({ page }) => {
    const errors = await openBefallen(page, { fromHome: true })
    const base = previewBaseUrl + '/api/v1/'
    const [door] = await (await page.request.get(base + 'doors?where=zone__befallen')).json()
    const read = async () => (await page.request.get(base + 'door/' + door.id)).json()
    await chooseGameEditorMenuItem(page, 'Doors')
    await page.getByRole('combobox', { name: /Placed Doors/ }).click()
    await page.getByRole('option', { name: /DOOR1/ }).click()
    const x = page.getByRole('spinbutton', { name: 'Door X', exact: true })
    await x.fill(String(door.pos_x + 3))
    await expect(x).toBeFocused()
    expect((await read()).pos_x).toBe(door.pos_x)
    await page.goBack()
    await expect(page.getByRole('link', { name: /\bGame Editor$/ })).toBeVisible()
    expect((await read()).pos_x).toBe(door.pos_x + 3)
    expect(errors).toEqual([])
  })

  test('browser Back waits for a pending spawn save and stays on a failed write', async ({ page }) => {
    const errors = await openBefallen(page, { fromHome: true })
    const base = previewBaseUrl + '/api/v1'
    const [row] = await (await page.request.get(base + '/spawn_2s?where=zone__befallen')).json()
    await selectAdvancedSpawn(page, row.id)
    const x = page.getByRole('spinbutton', { name: 'Spawn X', exact: true })
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    let writes = 0
    await page.route('**/api/v1/sage-edit/spawn_2/' + row.id, async route => {
      if (route.request().method() !== 'PATCH' || writes++) return route.continue()
      await pending
      await route.fulfill({ status: 503, json: { error: 'save failed' } })
    })
    try {
      await x.fill(String(row.x + 4))
      await expect.poll(() => writes).toBe(1)
      await page.goBack()
      await expect(x).toHaveValue(String(row.x + 4))
    } finally {
      release()
    }
    await expect(page).toHaveURL(previewBaseUrl + '/game-editor')
    await expect(x).toHaveValue(String(row.x))
    await x.fill(String(row.x + 7))
    await page.goBack()
    await expect(page.getByRole('link', { name: /\bGame Editor$/ })).toBeVisible()
    expect((await (await page.request.get(base + '/spawn_2/' + row.id)).json()).x).toBe(row.x + 7)
    expect(writes).toBe(2)
    expect(errors).toEqual([])
  })

  test('stays in the zone on a failed save during exit and drains edits made while leaving', async ({ page }) => {
    const errors = await openBefallen(page)
    const base = previewBaseUrl + '/api/v1'
    const [first, second] = await (await page.request.get(base + '/spawn_2s?where=zone__befallen')).json()
    const read = async (id: number) => (await page.request.get(base + '/spawn_2/' + id)).json()
    const backToMap = page.getByRole('button', { name: 'Back to map', exact: true })
    const x = page.getByRole('spinbutton', { name: 'Spawn X', exact: true })
    const blocked = [0, 1, 2, 3].map(() => {
      let release!: () => void
      const ready = new Promise<void>(resolve => { release = resolve })
      return { ready, release }
    })
    let writes = 0
    let secondWrites = 0
    const search = zoneSearch(page)
    await page.route('**/api/v1/sage-edit/spawn_2/' + second.id, async route => {
      const attempt = secondWrites++
      if (attempt === 0) return route.fulfill({ status: 503, json: { error: 'second save failed' } })
      await blocked[3].ready
      return route.continue()
    })
    await page.route('**/api/v1/sage-edit/spawn_2/' + first.id, async route => {
      if (route.request().method() !== 'PATCH') return route.continue()
      const attempt = writes++
      await blocked[attempt]?.ready
      if (attempt === 0) return route.fulfill({ status: 503, json: { error: 'write failed' } })
      return route.continue()
    })
    await selectAdvancedSpawn(page, first.id)
    try {
      await x.fill(String(first.x + 8))
      await expect.poll(() => writes).toBe(1)
      await backToMap.click()
      await expect(x).toHaveValue(String(first.x + 8))
      blocked[0].release()
      await expect(page.getByText(/Restored saved values/)).toBeVisible()
      await expect(x).toHaveValue(String(first.x))
      await expect.poll(() => readSpawnSceneState(page, first.id)).toMatchObject({ position: { z: first.x } })
      await expect(gameEditor(page)).toHaveCount(0)
      expect((await read(first.id)).x).toBe(first.x)

      await x.fill('32.25')
      await expect.poll(() => writes).toBe(2)
      await backToMap.click()
      await selectAdvancedSpawn(page, second.id)
      await expect(x).toHaveValue(String(second.x))
      await x.fill('44.5')
      await expect.poll(() => secondWrites).toBe(1)
      await expect(x).toHaveValue(String(second.x))
      blocked[1].release()
      await expect.poll(() => read(first.id)).toMatchObject({ x: 32.25 })
      await expect(x).toBeVisible()
      await expect(search).not.toBeVisible()

      await selectAdvancedSpawn(page, first.id)
      await x.fill('33.25')
      await expect.poll(() => writes).toBe(3)
      await backToMap.click()
      await selectAdvancedSpawn(page, second.id)
      await x.fill('64.5')
      blocked[2].release()
      await expect.poll(() => secondWrites).toBe(2)
      await expect.poll(() => read(first.id)).toMatchObject({ x: 33.25 })
      await expect(search).not.toBeVisible()
      await expect(x).toHaveValue('64.5')
      blocked[3].release()
      await expect(search).toBeVisible()
      await expect(gameEditor(page).getByRole('region', { name: 'Befallen map' })).toBeVisible()
      expect((await read(first.id)).x).toBe(33.25)
      expect((await read(second.id)).x).toBe(64.5)
      expect(writes).toBe(3)
      expect(errors).toEqual([])
    } finally {
      for (const gate of blocked) gate.release()
    }
  })

  test('keeps staged settings open when a parent switch interrupts Apply and the pending save fails', async ({ page }) => {
    const errors = await openBefallen(page)
    const base = previewBaseUrl + '/api/v1'
    const [spawn] = await (await page.request.get(base + '/spawn_2s?where=zone__befallen')).json()
    await selectAdvancedSpawn(page, spawn.id)
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const endpoint = base + '/sage-edit/spawn_2/' + spawn.id
    let attempts = 0
    await page.route(endpoint, async route => {
      attempts++
      await gate
      await route.fulfill({ status: 503, json: { error: 'rejected' } })
    })
    const incoming = page.waitForRequest(endpoint)
    const readBack = page.waitForResponse(base + '/spawn_2/' + spawn.id)
    const x = page.getByLabel('Spawn X', { exact: true })
    const settings = page.getByRole('dialog', { name: 'Settings' })
    const apply = settings.getByRole('button', { name: 'Apply and Reload' })
    const objects = settings.getByRole('checkbox', { name: 'Static Objects', exact: true })
    const view = await page.getByRole('button', { name: 'View', exact: true }).elementHandle()
    try {
      await x.fill(String(spawn.x + 50))
      await incoming
      await chooseGameEditorMenuItem(page, 'Settings')
      await objects.uncheck()
      await apply.click()
      await expect(apply).toBeDisabled()
      // The parent can trigger a dialog switch independently of the modal's controls.
      await view!.evaluate(button => (button as HTMLElement).click())
      await expect(settings).toBeVisible()
      await expect(objects).not.toBeChecked()
    } finally {
      release()
      await view?.dispose()
    }
    expect((await (await readBack).json()).x).toBe(spawn.x)
    expect(attempts).toBe(1)
    await expect(apply).toBeEnabled()
    await expect(objects).not.toBeChecked()
    await settings.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(settings).toHaveCount(0)
    await expect(x).toHaveValue(String(spawn.x))
    expect(await page.evaluate(() => (window as any).gameController.settings.loadStaticObjects)).toBeTruthy()
    expect(errors).toEqual([])
  })

  test('exports the replacement scene while an old GLB is still being optimized', async ({ page }) => {
    const errors = await openBefallen(page)
    await openGameEditorMenu(page)
    const reload = page.locator('button[aria-label="Reload"]')
    await expect(reload).toBeVisible()
    const names: string[] = []
    page.on('download', file => names.push(file.suggestedFilename()))
    await page.evaluate(() => {
      const zone = (window as any).gameController.ZoneController
      const state = window as any
      const read = Blob.prototype.arrayBuffer
      state.holdExport = (name: string) => {
        const task: any = { scene: zone.scene, read }
        const gate = new Promise<void>(resolve => { task.release = resolve })
        Blob.prototype.arrayBuffer = async function () {
          const data = await read.call(this)
          if (data.byteLength >= 12 && new DataView(data).getUint32(0, true) === 0x46546c67) {
            Blob.prototype.arrayBuffer = read
            task.waiting = true
            await gate
          }
          return data
        }
        task.finished = zone.exportZone(name)
        task.job = zone.exportJob
        return task
      }
      state.oldExport = state.holdExport('old-scene')
    })
    try {
      await page.waitForFunction(() => (window as any).oldExport.waiting, null, { timeout: 30000 })
      // The loading dialog hides the underlying toolbar from the accessibility tree.
      await reload.click()
      await page.waitForFunction(() => {
        const zone = (window as any).gameController.ZoneController
        return zone.scene !== (window as any).oldExport.scene && zone.zoneLoaded
      }, null, { timeout: 30000 })
      await waitForRealZoneReadiness(page)
      await page.evaluate(() => {
        const state = window as any
        state.replacement = state.holdExport('befallen')
      })
      await page.waitForFunction(() => (window as any).replacement.waiting, null, { timeout: 30000 })
      expect(await page.evaluate(async () => {
        const { oldExport, replacement, gameController } = window as any
        oldExport.release()
        await oldExport.finished
        const zone = gameController.ZoneController
        return zone.exportJob === replacement.job && zone.exportJob?.scene === zone.scene
      })).toBe(true)
      expect(names).toEqual([])
      const [file] = await Promise.all([
        page.waitForEvent('download'),
        page.evaluate(() => (window as any).replacement.release()),
      ])
      expect(file.suggestedFilename()).toBe('befallen.glb')
      await file.delete()
    } finally {
      await page.evaluate(async () => {
        const state = window as any
        Blob.prototype.arrayBuffer = state.oldExport.read
        state.oldExport.release()
        state.replacement?.release()
        await Promise.allSettled([state.oldExport.finished, state.replacement?.finished])
        delete state.oldExport
        delete state.replacement
        delete state.holdExport
      })
    }
    expect(names).toEqual(['befallen.glb'])
    expect(await page.evaluate(() => (window as any).gameController.ZoneController.exportJob)).toBeNull()
    expect(errors).toEqual([])
  })

  test('spawn entry search switches between zone alternates and global NPCs without losing the draft', async ({ page }) => {
    const { spawns, spawnentries, npcTypes } = preview.state
    const [first, second, third] = spawns.filter((row: any) => row.zone === 'befallen')
    const entry = spawnentries.find((e: any) => e.spawngroup_id === first.spawngroup_id)
    const member = npcTypes.find((n: any) => n.id === entry.npc_id)
    member.name = 'a_skeletal_sentry'
    npcTypes.push({ ...member, id: 99201, name: 'a_skeletal_guard' }, { ...member, id: 99202, name: 'a_skeletal_mage' })
    for (const spawn of [second, third]) {
      spawnentries.push({ ...entry, spawngroup_id: spawn.spawngroup_id, npc_id: 99201, chance: 10 })
    }
    const errors = await openBefallen(page)
    await selectAdvancedSpawn(page, first.id)
    await page.getByRole('button', { name: /Add\/Edit Spawn Entries/ }).click()
    const dialog = page.getByRole('dialog', { name: 'Add/Edit Spawn Entries' })
    const zone = dialog.getByRole('button', { name: 'This zone' })
    const global = dialog.getByRole('button', { name: 'Global' })
    const input = dialog.locator('#add-new-spawn')
    const weight = dialog.getByLabel('a_skeletal_sentry chance')
    const options = page.getByRole('option')
    await expect(global).toHaveAttribute('aria-pressed', 'true')
    await weight.fill('65')
    await zone.click()
    await expect(input).toBeFocused()
    await expect(options.filter({ hasText: 'a skeletal guard' })).toHaveCount(1)
    await input.fill('a skeletal')
    await expect(options).toHaveCount(1)
    await expect(options.first()).toContainText('a skeletal guard')
    await global.click()
    await expect(input).toHaveValue('a skeletal')
    await expect(options).toHaveCount(2)
    await expect(options.last()).toContainText('a skeletal mage')
    // Hold a global response until the local results have replaced it.
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const lookup = /\/api\/v1\/npc_types\?.*99202/
    await page.route(lookup, async route => {
      const response = await route.fetch()
      await held
      await route.fulfill({ response })
    })
    const started = page.waitForRequest(lookup)
    await input.fill('#99202')
    await started
    await zone.click()
    release()
    await expect(page.getByText('No matching NPCs in this zone')).toBeVisible()
    await input.fill('#99201')
    await expect(options).toHaveCount(1)
    await input.press('ArrowDown')
    await input.press('Enter')
    await expect(dialog.getByLabel('a_skeletal_guard chance')).toHaveValue('35')
    await expect(weight).toHaveValue('65')
    await expect(zone).toHaveAttribute('aria-pressed', 'true')
    expect(errors).toEqual([])
  })

  test('fills all fifty search slots with eligible NPCs after excluding existing members', async ({ page }) => {
    const [first] = await (await page.request.get(previewBaseUrl +
      '/api/v1/spawn_2s?where=zone__befallen&includes=Spawnentries.NpcType')).json()
    const member = preview.state.npcTypes.find((row: any) => row.id === first.spawnentries[0].npc_id)
    member.name = 'Quartermaster 00'
    for (let i = 1; i <= 51; i++) {
      preview.state.npcTypes.push({
        ...member, id: 99000 + i, name: 'Quartermaster ' + String(i).padStart(2, '0'),
      })
    }
    const errors = await openBefallen(page)
    await selectAdvancedSpawn(page, first.id)
    await page.getByRole('button', { name: /Add\/Edit Spawn Entries/ }).click()
    await page.locator('#add-new-spawn').fill('Quartermaster')
    const matches = page.getByRole('option')
    await expect(matches).toHaveCount(50)
    await expect(matches.first()).toContainText('Quartermaster 01')
    await expect(matches.last()).toContainText('Quartermaster 50')
    await matches.last().click()
    await expect(page.getByLabel('Quartermaster 50 chance')).toBeVisible()
    expect(errors).toEqual([])
  })
})
