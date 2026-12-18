import { expect, request as playwrightRequest, test } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const { createPreviewServer, createPreviewState } = require('../scripts/serve-sage-preview.js')

let baseUrl = ''
let api: APIRequestContext
let previewServer: any
let closePreviewServer: undefined | (() => Promise<void>)

test.describe('Sage preview API', () => {
  test.beforeAll(async () => {
    const preview = createPreviewServer({ databaseBridge: null })
    previewServer = preview.server
    closePreviewServer = preview.close

    await new Promise<void>((resolve) => {
      previewServer.listen(0, '127.0.0.1', resolve)
    })

    const address = previewServer.address()
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind sage preview server')
    }

    baseUrl = `http://127.0.0.1:${address.port}`
    api = await playwrightRequest.newContext({
      baseURL: baseUrl,
    })
  })

  test.afterAll(async () => {
    await api?.dispose()
    if (!previewServer) {
      return
    }

    await closePreviewServer?.()
  })

  test('responds during a frontend rebuild and serves the new index without restarting', async ({ request }, testInfo) => {
    const distRoot = testInfo.outputPath('dist')
    fs.mkdirSync(distRoot, { recursive: true })
    const preview = createPreviewServer({ databaseBridge: null, distRoot })
    try {
      await new Promise<void>(resolve => preview.server.listen(0, '127.0.0.1', resolve))
      const origin = 'http://127.0.0.1:' + preview.server.address().port
      const get = (route: string) => request.get(origin + route, { timeout: 3000 })
      const routes = ['/', '/sage', '/sage?sagePreviewEqDir=fixture']
      for (const route of routes) {
        const response = await get(route)
        expect(response.status()).toBe(503)
        expect(response.headers()['cache-control']).toContain('no-store')
      }

      fs.writeFileSync(path.join(distRoot, 'index.html'), '<html><head></head><body>Rebuilt</body></html>')
      for (const route of routes) {
        const response = await get(route)
        expect(response.status()).toBe(200)
        const html = await response.text()
        expect(html).toContain('Rebuilt')
        expect(html.includes('SagePreviewFileSystemHandle')).toBe(route.includes('sagePreviewEqDir'))
      }
    } finally {
      await preview.close()
    }
  })

  test('answers shell probes without advertising unavailable services', async () => {
    expect(await (await api.get('/api/v1/app/update-status')).json()).toMatchObject({
      data: { available: false, channel: 'stable' },
    })
    for (const prefix of ['achievement-editor', 'character-achievement-editor']) {
      expect(await (await api.get(`/api/v1/${prefix}/schema`)).json()).toMatchObject({
        data: { connection_id: 0, ready: false, content: { ready: false }, character: { ready: false } },
      })
    }
    expect((await api.get('/api/v1/unhandled-sage-probe')).status()).toBe(404)
  })

  test('scopes duplicate grid numbers and their entries to the requested zone', async () => {
    const id = 7654
    for (const zoneid of [11, 12]) {
      const data = { id, zoneid, type: 0, type_2: 1 }
      expect((await api.put('/api/v1/grid', { data })).ok()).toBeTruthy()
      expect((await api.put('/api/v1/grid_entry', { data: { gridid: id, zoneid, number: 1 } })).ok()).toBeTruthy()
    }
    const url = `/api/v1/grid/${id}`
    const second = { id, zoneid: 12, type: 2, type_2: 1 }
    expect((await api.patch(url + '?zoneid=12', { data: second })).ok()).toBeTruthy()
    expect(await (await api.get(url + '?zoneid=11')).json()).toMatchObject({ zoneid: 11, type: 0 })
    expect(await (await api.get(url + '?zoneid=12')).json()).toEqual(second)
    expect((await api.delete(url + '?zoneid=12')).ok()).toBeTruthy()
    expect((await api.get(url + '?zoneid=12')).status()).toBe(404)
    const points = await (await api.get(`/api/v1/grid_entries?where=gridid__${id}`)).json()
    expect(points.map((entry: any) => entry.zoneid)).toEqual([11])
    expect((await api.delete(url + '?zoneid=11')).ok()).toBeTruthy()
  })

  test('invalidates only affected path snapshots for structural waypoint changes through the regular API', async () => {
    const zoneid = 991
    const gridid = 7641
    const other = 7642
    const entry = '/api/v1/grid_entry'
    const path = '/api/v1/sage-edit/grid_entry/'
    const read = async (id: number) => (await api.get(path + id + '?zoneid=' + zoneid)).json()
    const key = (id: number, number: number) => entry + '/' + id + '?zoneid=' + zoneid + '&number=' + number
    const original = { zoneid, gridid, number: 1, x: 18, y: -7, z: 0 }
    for (const id of [gridid, other]) {
      expect((await api.put('/api/v1/grid', { data: { id, zoneid } })).ok()).toBe(true)
    }
    try {
      expect((await api.put(entry, { data: original })).ok()).toBe(true)
      const before = await read(gridid)
      const unchanged = await read(other)
      const move = (revision: string) => api.patch(path + gridid, { data: {
        expected_path: before.points, revision, expected: { zoneid, number: 1, x: 18 }, changes: { x: 9 },
      } })
      expect((await api.delete(key(gridid, 1))).ok()).toBe(true)
      const deleted = await read(gridid)
      expect(deleted.points).toEqual([])
      expect(deleted.revision).toEqual(expect.any(String))
      expect(deleted.revision).not.toBe(before.revision)
      expect((await api.put(entry, { data: original })).ok()).toBe(true)
      const replacement = await read(gridid)
      expect(replacement.revision).not.toBe(deleted.revision)
      expect(replacement.points).toEqual(before.points)
      expect((await move(before.revision)).status()).toBe(409)
      expect((await api.patch(key(gridid, 1), { data: { pause: 22 } })).ok()).toBe(true)
      expect((await move(replacement.revision)).ok()).toBe(true)
      const merged = await read(gridid)
      expect(merged.points).toMatchObject([{ x: 9, pause: 22 }])
      expect(merged.revision).toBe(replacement.revision)
      expect((await api.patch(key(gridid, 1), { data: { number: 2 } })).ok()).toBe(true)
      const renumbered = await read(gridid)
      expect(renumbered.revision).not.toBe(merged.revision)
      expect(await read(other)).toEqual(unchanged)
      expect((await api.patch(key(gridid, 1), { data: { x: 100 } })).status()).toBe(404)
      expect((await api.patch(key(gridid, 2), { data: { gridid: other } })).ok()).toBe(true)
      const from = await read(gridid)
      const to = await read(other)
      expect(from.points).toEqual([])
      expect(from.revision).not.toBe(renumbered.revision)
      expect(to.points).toMatchObject([{ number: 2, gridid: other, x: 9, pause: 22 }])
      expect(to.revision).not.toBe(unchanged.revision)
      expect((await api.put(entry, { data: to.points[0] })).status()).toBe(409)
      expect(await read(other)).toEqual(to)
    } finally {
      for (const id of [gridid, other]) await api.delete('/api/v1/grid/' + id + '?zoneid=' + zoneid)
    }
  })

  test('serves seeded zone, spawn, grid, and npc data', async () => {
    const zonesResponse = await api.get('/api/v1/zones')
    expect(zonesResponse.ok()).toBeTruthy()
    const zones = await zonesResponse.json()
    const tutorial = zones.find((zone: any) => zone.short_name === 'tutorial')

    expect(tutorial).toBeTruthy()

    const spawnsResponse = await api.get(
      `/api/v1/spawn_2s?where=zone__tutorial.version__${tutorial.version}&includes=Spawnentries.NpcType`
    )
    expect(spawnsResponse.ok()).toBeTruthy()
    const spawns = await spawnsResponse.json()

    expect(spawns).toHaveLength(1)
    expect(spawns[0].spawnentries[0].npc_type.name).toBe('Preview Guard')

    const mixedCase = await api.get(
      `/api/v1/spawn_2s?where=zone__Tutorial.version__${tutorial.version}&includes=Spawnentries.NpcType,Spawngroup`
    )
    expect(await mixedCase.json()).toEqual([{
      ...spawns[0], spawngroup: expect.objectContaining({ id: spawns[0].spawngroup_id }),
    }])

    const npcResponse = await api.get('/api/v1/npc_types?where=name_like_preview')
    expect(npcResponse.ok()).toBeTruthy()
    const npcs = await npcResponse.json()
    expect(npcs.map((npc: any) => npc.name)).toEqual([
      'Preview Guard',
      'Preview Rogue',
      'Preview Caster',
    ])

    const gridResponse = await api.get(
      `/api/v1/grid_entries?where=zoneid__${tutorial.zoneidnumber}&orderBy=gridid.number`
    )
    expect(gridResponse.ok()).toBeTruthy()
    const gridEntries = await gridResponse.json()
    expect(gridEntries.map((entry: any) => entry.number)).toEqual([1, 2])
  })

  test('keeps escaped filter values together alongside real filter separators', async () => {
    const path = '/api/v1/npc_type/1001'
    const original = await (await api.get(path)).json()
    const ids = async (params: Record<string, string>) => {
      const response = await api.get('/api/v1/npc_types', { params })
      expect(response.ok()).toBe(true)
      return (await response.json()).map((row: any) => row.id)
    }
    try {
      const data = { name: 'Dr. Green', lastname: 'Trail\\.End' }
      expect((await api.patch(path, { data })).ok()).toBe(true)
      expect(await ids({ where: 'name_like_Dr\\. Green.level__10' })).toEqual([1001])
      expect(await ids({ where: 'name_like_Dr\\. Green.level__99' })).toEqual([])
      expect(await ids({ where: 'id__0', whereOr: 'lastname_like_Trail\\\\\\.End.id__1002' }))
        .toEqual([1001, 1002])
    } finally {
      expect((await api.patch(path, { data: original })).ok()).toBe(true)
    }
  })

  test('supports spawn, spawnentry, and grid CRUD flows used by the editor', async () => {
    const freeGridIdResponse = await api.get('/api/v1/query/free-id-ranges/grid/id')
    expect(freeGridIdResponse.ok()).toBeTruthy()
    const freeGridIdPayload = await freeGridIdResponse.json()
    const nextGridId = freeGridIdPayload.data[0].start_id

    const spawngroupCreateResponse = await api.put('/api/v1/spawngroup', {
      data: { name: 'preview_new_group' },
    })
    expect(spawngroupCreateResponse.ok()).toBeTruthy()
    const spawngroup = await spawngroupCreateResponse.json()
    expect(spawngroup.id).toBeTruthy()

    const spawnCreateResponse = await api.put('/api/v1/spawn_2', {
      data: {
        zone         : 'tutorial',
        version      : 0,
        x            : 99,
        y            : 101,
        z            : 3,
        spawngroup_id: spawngroup.id,
      },
    })
    expect(spawnCreateResponse.ok()).toBeTruthy()
    const spawn = await spawnCreateResponse.json()
    expect(spawn.zone).toBe('tutorial')
    expect(spawn.spawnentries).toEqual([])

    const spawnentryCreateResponse = await api.put('/api/v1/spawnentry', {
      data: {
        chance       : 100,
        npc_id       : 1002,
        spawngroup_id: spawngroup.id,
      },
    })
    expect(spawnentryCreateResponse.ok()).toBeTruthy()
    const spawnentry = await spawnentryCreateResponse.json()
    expect(spawnentry.npc_type.name).toBe('Preview Rogue')

    const spawnListResponse = await api.get(
      `/api/v1/spawn_2s?where=id__${spawn.id}&includes=Spawnentries.NpcType`
    )
    expect(spawnListResponse.ok()).toBeTruthy()
    const [hydratedSpawn] = await spawnListResponse.json()
    expect(hydratedSpawn.spawnentries[0].npc_type.name).toBe('Preview Rogue')

    const gridCreateResponse = await api.put('/api/v1/grid', {
      data: {
        id     : nextGridId,
        type   : 0,
        type_2 : 1,
        zoneid : 183,
      },
    })
    expect(gridCreateResponse.ok()).toBeTruthy()
    const grid = await gridCreateResponse.json()

    const spawnUpdateResponse = await api.patch(`/api/v1/spawn_2/${spawn.id}`, {
      data: {
        ...spawn,
        pathgrid: grid.id,
      },
    })
    expect(spawnUpdateResponse.ok()).toBeTruthy()
    const updatedSpawn = await spawnUpdateResponse.json()
    expect(updatedSpawn.pathgrid).toBe(grid.id)

    const gridEntryCreateResponse = await api.put('/api/v1/grid_entry', {
      data: {
        gridid : grid.id,
        number : 1,
        heading: 64,
        pause  : 0,
        x      : 99,
        y      : 101,
        z      : 3,
        zoneid : 183,
      },
    })
    expect(gridEntryCreateResponse.ok()).toBeTruthy()

    const gridEntryUpdateResponse = await api.patch(
      `/api/v1/grid_entry/${grid.id}?where=number__1.zoneid__183.gridid__${grid.id}`,
      {
        data: {
          gridid : grid.id,
          number : 1,
          heading: 128,
          pause  : 15,
          x      : 110,
          y      : 120,
          z      : 4,
          zoneid : 183,
        },
      }
    )
    expect(gridEntryUpdateResponse.ok()).toBeTruthy()
    const updatedGridEntry = await gridEntryUpdateResponse.json()
    expect(updatedGridEntry.heading).toBe(128)
    expect(updatedGridEntry.pause).toBe(15)

    const gridEntriesResponse = await api.get(
      `/api/v1/grid_entries?where=gridid__${grid.id}.zoneid__183&orderBy=number`
    )
    expect(gridEntriesResponse.ok()).toBeTruthy()
    const gridEntries = await gridEntriesResponse.json()
    expect(gridEntries).toHaveLength(1)
    expect(gridEntries[0].x).toBe(110)

    const gridEntryDeleteResponse = await api.delete(
      `/api/v1/grid_entry/${grid.id}?where=number__1.zoneid__183.gridid__${grid.id}`
    )
    expect(gridEntryDeleteResponse.ok()).toBeTruthy()

    const emptyGridEntriesResponse = await api.get(
      `/api/v1/grid_entries?where=gridid__${grid.id}.zoneid__183`
    )
    expect(emptyGridEntriesResponse.ok()).toBeTruthy()
    expect(await emptyGridEntriesResponse.json()).toEqual([])
  })

  test('supports door CRUD flows used by the embedded drawer', async () => {
    const createResponse = await api.put('/api/v1/door', {
      data: {
        doorid : 10,
        heading: 90,
        name   : 'IT64_ACTORDEF',
        pos_x  : 50,
        pos_y  : 60,
        pos_z  : 5,
        size   : 125,
        version: 0,
        zone   : 'tutorial',
      },
    })
    expect(createResponse.ok()).toBeTruthy()
    const createdDoor = await createResponse.json()

    const updateResponse = await api.patch(`/api/v1/door/${createdDoor.id}`, {
      data: {
        ...createdDoor,
        heading: 180,
        pos_x  : 75,
      },
    })
    expect(updateResponse.ok()).toBeTruthy()
    const updatedDoor = await updateResponse.json()
    expect(updatedDoor.heading).toBe(180)
    expect(updatedDoor.pos_x).toBe(75)

    const listResponse = await api.get(
      '/api/v1/doors?where=zone__tutorial.version__0&orderBy=doorid'
    )
    expect(listResponse.ok()).toBeTruthy()
    const doors = await listResponse.json()
    expect(doors.some((door: any) => door.id === createdDoor.id)).toBeTruthy()

    const deleteResponse = await api.delete(`/api/v1/door/${createdDoor.id}`)
    expect(deleteResponse.ok()).toBeTruthy()

    const deletedDoorResponse = await api.get(
      `/api/v1/doors?where=id__${createdDoor.id}`
    )
    expect(deletedDoorResponse.ok()).toBeTruthy()
    expect(await deletedDoorResponse.json()).toEqual([])
  })

  test('serves local Sage filesystem bridge endpoints', async () => {
    const eqRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'spire-sage-eq-'))
    const cacheFile = path.join(eqRoot, 'eqsage', 'data', 'version.json')

    try {
      await fs.promises.writeFile(path.join(eqRoot, 'eqgame.exe'), '')
      await fs.promises.writeFile(path.join(eqRoot, 'tutorial.s3d'), new Uint8Array([0, 1, 2, 3]))

      const validateResponse = await api.post('/api/v1/app/sage-fs/validate', {
        data: { root: eqRoot },
      })
      expect(validateResponse.ok()).toBeTruthy()
      const validatePayload = await validateResponse.json()
      expect(validatePayload.root.replace(/\\/g, '/')).toBe(eqRoot.replace(/\\/g, '/'))

      const readdirParams = new URLSearchParams({ root: eqRoot, path: eqRoot })
      const readdirResponse = await api.get(`/api/v1/app/sage-fs/readdir?${readdirParams}`)
      expect(readdirResponse.ok()).toBeTruthy()
      const entries = await readdirResponse.json()
      expect(entries.map((entry: any) => entry.name)).toEqual(
        expect.arrayContaining(['eqgame.exe', 'tutorial.s3d'])
      )

      const writeParams = new URLSearchParams({ root: eqRoot, path: cacheFile })
      const writeResponse = await api.post(`/api/v1/app/sage-fs/write-file?${writeParams}`, {
        data: JSON.stringify({ version: 2.05 }),
      })
      expect(writeResponse.ok()).toBeTruthy()

      const readResponse = await api.get(`/api/v1/app/sage-fs/read-file?${writeParams}`)
      expect(readResponse.ok()).toBeTruthy()
      expect((await readResponse.body()).toString('utf8')).toBe('{"version":2.05}')
    } finally {
      await fs.promises.rm(eqRoot, { force: true, recursive: true })
    }
  })

  test('guards partial writes and rejects deleted records and conflicting point numbers', async () => {
    const endpoint = '/api/v1/sage-edit/'
    const object = await (await api.put('/api/v1/object', {
      data: { zoneid: 36, version: 0, objectname: 'OLD', heading: 4 },
    })).json()
    const patch = (expected: object, changes: object) =>
      api.patch(endpoint + 'object/' + object.id, { data: { expected, changes } })
    const old = { zoneid: 36, version: 0, heading: 4 }
    expect((await patch({ objectname: 'OLD' }, { objectname: 'NEW' })).ok()).toBeTruthy()
    expect(await (await patch(old, { heading: 0 })).json()).toMatchObject({ objectname: 'NEW', heading: 0 })
    expect((await patch(old, { heading: 16 })).status()).toBe(409)
    expect((await patch({ id: object.id }, { id: 7 })).status()).toBe(400)
    const remove = (expected: object) => api.delete(endpoint + 'object/' + object.id, { data: { expected } })
    expect((await remove({ id: object.id })).status()).toBe(400)
    expect((await remove(object)).status()).toBe(409)
    const latest = { ...object, objectname: 'NEW', heading: 0 }
    expect((await remove(latest)).ok()).toBeTruthy()
    expect((await remove(latest)).status()).toBe(409)
    expect((await patch({ heading: 0 }, { heading: 16 })).status()).toBe(409)

    const create = (version: number) => api.post(endpoint + 'zone_point', {
      data: { zone: 'tutorial', version, target_zone_id: 36, number: 311, target_instance: 4 },
    })
    const competing = await Promise.all([create(0), create(0)])
    expect(competing.map((result) => result.status()).sort()).toEqual([200, 409])
    const first = await competing.find((result) => result.ok())!.json()
    const second = await (await create(2)).json()
    expect(second.id).toBeGreaterThan(first.id)
    expect((await create(-1)).status()).toBe(409)
    expect((await api.put('/api/v1/zone_point', { data: first })).status()).toBe(400)
    const points = await (await api.get('/api/v1/zone_points?where=zone__tutorial.number__311')).json()
    expect(points.map((point: any) => point.id).sort()).toEqual([first.id, second.id].sort())
    expect((await api.patch(endpoint + 'zone_point/' + first.id, {
      data: { expected: { target_zone_id: 36 }, changes: { target_zone_id: 0 } },
    })).status()).toBe(400)
    expect((await api.patch(endpoint + 'zone_point/' + first.id, {
      data: { expected: { zone: 'tutorial' }, changes: { zone: 'missing-zone' } },
    })).status()).toBe(409)
    expect(await (await api.get('/api/v1/zone_point/' + first.id)).json()).toMatchObject({
      zone: 'tutorial', target_zone_id: 36,
    })
    expect((await api.patch(endpoint + 'zone_point/' + first.id, {
      data: { expected: { version: 0 }, changes: { version: -1 } },
    })).status()).toBe(409)
    for (const { id } of [first, second]) expect((await api.delete('/api/v1/zone_point/' + id)).ok()).toBeTruthy()
  })

  test('rejects a new spawn when the selected zone version has disappeared', async ({ request }) => {
    const preview = createPreviewServer({ databaseBridge: null })
    try {
      await new Promise<void>(resolve => preview.server.listen(0, '127.0.0.1', resolve))
      const url = 'http://127.0.0.1:' + preview.server.address().port + '/api/v1/sage-edit/spawn_2'
      const state = preview.state
      const sizes = () => [state.spawns.length, state.spawngroups.length, state.spawnentries.length]
      const before = sizes()
      const create = (version: number) => request.post(url, { data: {
        name: 'placement', npc_id: state.npcTypes[0].id, spawn: { zone: 'tutorial', version },
      } })
      const selected = state.zoneData.find((row: any) => row.short_name === 'tutorial')
      state.zoneData = state.zoneData.filter((row: any) => row.short_name !== 'tutorial')
      expect((await create(0)).status()).toBe(409)
      state.zoneData.push({ ...selected, version: 2 })
      expect((await create(0)).status()).toBe(409)
      expect(sizes()).toEqual(before)
      expect((await create(-1)).ok()).toBe(true)
      expect(sizes()).toEqual(before.map(n => n + 1))
    } finally {
      await preview.close()
    }
  })

  test('template placement only commits a new NPC and group together', async ({ request }) => {
    const preview = createPreviewServer({ databaseBridge: null })
    try {
      await new Promise<void>(resolve => preview.server.listen(0, '127.0.0.1', resolve))
      const url = 'http://127.0.0.1:' + preview.server.address().port + '/api/v1/sage-edit/spawn_template'
      const state = preview.state
      const source = { ...state.npcTypes[0] }
      const sizes = () => [state.npcTypes.length, state.spawns.length, state.spawngroups.length, state.spawnentries.length]
      const before = sizes()
      const create = (name: string, expected = source.name, npc_size?: number) => request.post(url, { data: {
        npc_size,
        name: 'sentinels', npc_id: source.id, template_name: expected, npc_name: name,
        spawn: { zone: 'tutorial', version: -1, x: 100, y: 200, z: 35 },
      } })
      expect((await create('   ')).status()).toBe(400)
      expect((await create('Sentinel', 'Changed')).status()).toBe(409)
      expect((await create('Sentinel', source.name, 0)).status()).toBe(400)
      expect(sizes()).toEqual(before)
      const response = await create('  Temple   Sentinel ', source.name, 7.5)
      expect(response.ok()).toBe(true)
      const { spawnentries: [entry] } = await response.json()
      expect(entry.npc_id).not.toBe(source.id)
      expect(entry.npc_type).toMatchObject({ ...source, id: entry.npc_id, name: 'Temple_Sentinel', size: 7.5 })
      expect((await create('Second Sentinel')).status()).toBe(409)
      expect(sizes()).toEqual(before.map(n => n + 1))
      expect(state.npcTypes[0]).toEqual(source)
    } finally {
      await preview.close()
    }
  })

  test('searches a full item snapshot and limits inventory responses to referenced items', async ({ request }, testInfo) => {
    const file = testInfo.outputPath('items.jsonl')
    const items = Array.from({ length: 205 }, (_, i) => [9000 + i, 'Gem ' + i, 675, 'IT63', i])
    fs.writeFileSync(file, [['id', 'name', 'icon', 'idfile', 'ac'], ...items].map(row => JSON.stringify(row)).join('\n'))
    const state = createPreviewState({ itemCatalog: file })
    const npc = state.npcTypes[0]
    npc.loottable_id = 123
    state.inventories['loot:123'] = { loot: [{ item_id: 9204 }] }
    const preview = createPreviewServer({ databaseBridge: null, state })
    try {
      await new Promise<void>(resolve => preview.server.listen(0, '127.0.0.1', resolve))
      const url = 'http://127.0.0.1:' + preview.server.address().port + '/api/v1/'
      const get = async (route: string) => (await request.get(url + route)).json()
      expect(await get('items')).toHaveLength(items.length)
      expect(await get('items?where=name_like_Gem%20204&limit=50')).toMatchObject([{ id: 9204, ac: 204 }])
      expect(await get('items?where=id__8001')).toEqual([])
      const bulk = await request.post(url + 'items/bulk', { data: { ids: [9001, 9204] } })
      expect(await bulk.json()).toMatchObject([{ id: 9001, ac: 1 }, { id: 9204, ac: 204 }])
      const loot = await get('sage-edit/loot/' + npc.id)
      expect(Object.keys(loot.items)).toEqual(['9204'])
      expect(loot.items[9204].name).toBe('Gem 204')
    } finally {
      await preview.close()
    }
  })

  test('rejects incomplete inventory edits and invalidates the previous owner scope after templating', async ({ request }) => {
    const preview = createPreviewServer({ databaseBridge: null })
    try {
      await new Promise<void>(resolve => preview.server.listen(0, '127.0.0.1', resolve))
      const url = 'http://127.0.0.1:' + preview.server.address().port + '/api/v1/sage-edit/'
      const source = preview.state.npcTypes[0]
      const get = async (kind: string, id = source.id) => (await request.get(url + kind + '/' + id)).json()
      const post = async (kind: string, data: any) => (await request.post(url + kind, { data })).status()
      const add = { npc_id: source.id, item_id: 8001, action: 'add', scope: 'npc',
        level: 1, faction: 0, alt_cost: 0, probability: 75, revision: (await get('merchant')).revision }
      expect(await post('merchant', add)).toBe(200)
      const initial = await get('merchant')
      const update = { ...add, revision: initial.revision, action: 'update', slot: 1, probability: 0 }
      for (const probability of [undefined, null, 101, -1, 1.5]) {
        expect(await post('merchant', { ...update, probability })).toBe(400)
      }
      expect(await get('merchant')).toEqual(initial)
      expect(await post('merchant', update)).toBe(200)
      const saved = await get('merchant')
      expect(saved.stock[0].probability).toBe(0)
      expect(await post('spawn_template', { name: 'twin', npc_id: source.id, template_name: source.name,
        npc_name: 'Twin', spawn: { zone: 'tutorial', version: -1 } })).toBe(200)
      expect(await post('merchant', { ...update, revision: saved.revision, probability: 90 })).toBe(409)
      const shared = await get('merchant')
      expect(shared.users).toBe(2)
      const twin = preview.state.npcTypes.at(-1)
      expect((await get('merchant', twin.id)).revision).not.toBe(shared.revision)
      twin.merchant_id = 0
      preview.state.npcTypes[1].merchant_id = source.merchant_id
      expect(await post('merchant', { ...update, revision: shared.revision, scope: 'shared' })).toBe(409)
      const loot = { ...add, revision: (await get('loot')).revision, chance: 0, equip: false, multiplier: 1, charges: 0 }
      for (const invalid of [{ chance: 101 }, { equip: undefined }, { multiplier: 0 }, { charges: 65536 }]) {
        expect(await post('loot', { ...loot, ...invalid })).toBe(400)
      }
      expect((await get('loot')).loot).toEqual([])
      expect(await post('loot', loot)).toBe(200)
      const list = preview.state.inventories['loot:' + source.loottable_id]
      Object.assign(list.loot[0], { chance: 112.5, multiplier: 0 })
      const edit = { ...loot, action: 'update', revision: (await get('loot')).revision,
        drop_id: list.loot[0].lootdrop_id, chance: 112.5, multiplier: 0, charges: 7 }
      expect(await post('loot', { ...edit, chance: 105 })).toBe(400)
      expect(await post('loot', edit)).toBe(200)
      expect((await get('loot')).loot[0]).toMatchObject({ chance: 112.5, multiplier: 0, item_charges: 7 })
      const current = preview.state.inventories['loot:' + source.loottable_id]
      current.links.push({ lootdrop_id: 2886, probability: 100, multiplier: 1 })
      const broken = await get('loot')
      expect(await post('loot', {
        ...loot, revision: broken.revision, item_id: 8002, drop_id: 2886,
      })).toBe(409)
      expect(await get('loot')).toEqual(broken)
    } finally {
      await preview.close()
    }
  })

  test('requires a complete copy destination and rejects stale spawn settings before allocation', async ({ request }) => {
    const preview = createPreviewServer({ databaseBridge: null })
    try {
      await new Promise<void>(resolve => preview.server.listen(0, '127.0.0.1', resolve))
      const url = 'http://127.0.0.1:' + preview.server.address().port + '/api/v1/'
      const { state } = preview
      const source = await (await request.get(url + 'spawn_2/4001')).json()
      const snapshot = () => [state.nextSpawnId, state.nextSpawngroupId, state.spawns.length,
        state.spawngroups.length, state.spawnentries.length]
      const initial = snapshot()
      const pos = { x: 9, y: 1, z: 0, heading: 512 }
      const copy = async (position: any, mode = 'copy') => (await request.post(url + 'sage-edit/spawn_copy',
        { data: { mode, name: 'sentries', source, position, version: source.version } })).status()
      for (const bad of [undefined, null, {}, { ...pos, z: null }, { ...pos, x: '1' }, { ...pos, heading: 513 }]) {
        expect(await copy(bad)).toBe(400)
      }
      const row = state.spawns[0]
      for (const key of ['respawntime', 'variance', 'animation', '_condition', 'pathgrid', 'content_flags']) {
        const original = row[key]
        row[key] = key === 'content_flags' ? 'late' : 17
        expect(await copy(pos)).toBe(409)
        row[key] = original
      }
      expect(snapshot()).toEqual(initial)
      expect(await copy(pos, 'link')).toBe(200)
      expect(state.spawns.at(-1)).toMatchObject({ ...pos, spawngroup_id: source.spawngroup_id })
      // A point shared by all versions can be duplicated into a particular
      // version. An omitted destination must match the Go endpoint's zero.
      row.version = source.version = -1
      const destination = (version?: number) => request.post(url + 'sage-edit/spawn_copy', {
        data: { source, position: pos, mode: 'link', version },
      })
      const zone = state.zoneData.find((z: any) => z.short_name === source.zone && !z.version)
      state.zoneData.push({ ...zone, version: 3 })
      for (const version of [undefined, 3]) {
        const result = await destination(version)
        expect(result.ok()).toBe(true)
        const created = await result.json()
        expect(created.version).toBe(version ?? 0)
        expect(state.spawns.at(-1)).toMatchObject({ id: created.id, version: version ?? 0 })
      }
      const after = snapshot()
      for (const version of [32768, -32769, 1.5]) {
        expect((await destination(version)).status()).toBe(400)
      }
      state.zoneData = state.zoneData.filter((z: any) => z.short_name !== source.zone || z.version !== 3)
      expect((await destination(3)).status()).toBe(409)
      state.npcTypes = state.npcTypes.filter((n: any) => n.id !== source.spawnentries[0].npc_id)
      expect((await destination(0)).status()).toBe(409)
      expect(snapshot()).toEqual(after)
    } finally {
      await preview.close()
    }
  })

  test('keeps preview paths available for reattachment alongside database grids', async ({ request }) => {
    const zoneid = 183
    const source = { id: 3002, zoneid, type: 1, type_2: 1 }
    const point = { gridid: source.id, zoneid, number: 1, x: 4 }
    const untouched = { ...source, id: 51 }
    const grids = [untouched, source]
    const entries = [point, { ...point, gridid: 3003 }]
    const preview = createPreviewServer({ databaseBridge: {
      async loadGrids() { return grids },
      async loadGrid(id: number) { return grids.find(row => row.id === id) },
      async loadGridEntries() { return entries },
    } })
    try {
      await new Promise<void>(resolve => preview.server.listen(0, '127.0.0.1', resolve))
      const api = 'http://127.0.0.1:' + preview.server.address().port + '/api/v1/'
      const list = async (resource: string, order = 'id') =>
        (await request.get(api + resource + '?where=zoneid__183&orderBy=' + order)).json()
      const read = (id: number) => request.get(api + 'sage-edit/grid_entry/' + id + '?zoneid=183')
      const placement = await request.post(api + 'sage-edit/spawn_2', { data: {
        name: 'preview-spawn', npc_id: preview.state.npcTypes[0].id, spawn: { zone: 'tutorial', version: 0 },
      } })
      expect(placement.ok()).toBe(true)
      const spawn = await placement.json()
      const link = (from: number, to: number) => request.patch(api + 'sage-edit/spawn_2/' + spawn.id, {
        data: { expected: { pathgrid: from }, changes: { pathgrid: to } },
      })
      const created = await request.post(api + 'sage-edit/grid_entry', { data: {
        action: 'add', zoneid, gridid: 0, spawn_id: spawn.id, expected: [], point: { x: 9, y: 8, z: 7 },
      } })
      expect(created.ok()).toBe(true)
      const saved = await created.json()
      expect(saved.grid.id).toBe(3004)
      expect((await link(saved.grid.id, 0)).ok()).toBe(true)
      expect(await list('grids')).toEqual([untouched, source, saved.grid])
      expect(await list('grids/count')).toBe(3)
      expect(await list('grid_entries', 'gridid.number')).toEqual([...entries, saved.point])
      expect(await list('grid_entries/count')).toBe(3)
      expect((await link(0, saved.grid.id)).ok()).toBe(true)
      expect(await (await read(saved.grid.id)).json()).toEqual({
        grid: saved.grid, points: [saved.point], revision: saved.revision,
      })
      expect((await read(source.id)).ok()).toBe(true)
      expect((await request.patch(api + 'sage-edit/grid/' + source.id, { data: {
        expected: { zoneid, type: 1 }, changes: { type: 3 },
      } })).ok()).toBe(true)
      expect(await list('grids')).toEqual([untouched, { ...source, type: 3 }, saved.grid])
      const regular = api + 'grid/' + source.id + '?zoneid=183'
      expect((await request.delete(regular)).ok()).toBe(true)
      expect((await request.get(regular)).status()).toBe(404)
      expect((await read(source.id)).status()).toBe(404)
      expect(await list('grids')).toEqual([untouched, saved.grid])
      expect(await list('grid_entries', 'gridid.number')).toEqual([entries[1], saved.point])
      expect(source.type).toBe(1)
      grids.length = 0
      expect(await list('grids')).toEqual([saved.grid])
      expect(await list('grids/count')).toBe(1)
    } finally {
      await preview.close()
    }
  })

  test('lists and counts preview paths across zones when no single zone is requested', async ({ request }) => {
    const grids = [36, 37].map(zoneid => ({ id: 42, zoneid, type: 1, type_2: 0 }))
    const points = grids.map(({ id, zoneid }) => ({ gridid: id, zoneid, number: 1, x: zoneid }))
    const preview = createPreviewServer({ databaseBridge: {
      async loadGrids(zone: number | null) { return grids.filter(g => zone === null || g.zoneid === zone) },
      async loadGrid(id: number, zone: number) { return grids.find(g => g.id === id && g.zoneid === zone) },
      async loadGridEntries(zone: number | null) { return points.filter(p => zone === null || p.zoneid === zone) },
    } })
    try {
      await new Promise<void>(resolve => preview.server.listen(0, '127.0.0.1', resolve))
      const api = 'http://127.0.0.1:' + preview.server.address().port + '/api/v1/'
      const read = async (path: string) => {
        const response = await request.get(api + path)
        expect(response.ok()).toBe(true)
        return response.json()
      }
      expect(await read('grids')).toEqual(grids)
      expect(await read('grid_entries')).toEqual(points)
      expect((await request.patch(api + 'grid/42?zoneid=36', { data: { type: 3 } })).ok()).toBe(true)
      expect((await request.patch(api + 'grid_entry/42?zoneid=36&number=1', { data: { x: 8 } })).ok()).toBe(true)
      const editedGrid = { ...grids[0], type: 3 }
      const editedPoint = { ...points[0], x: 8 }
      expect(await read('grids?orderBy=zoneid')).toEqual([editedGrid, grids[1]])
      expect(await read('grid_entries?where=gridid__42&orderBy=zoneid')).toEqual([editedPoint, points[1]])
      expect(await read('grids/count')).toBe(2)
      expect(await read('grid_entries/count')).toBe(2)
      expect(await read('grid_entries/count?where=x__8')).toBe(1)
      expect(await read('grids?orderBy=zoneid&limit=1&page=1')).toEqual([grids[1]])
      expect(await read('grid_entries?where=zoneid__36')).toEqual([editedPoint])
      expect(await read('grids?where=zoneid__37')).toEqual([grids[1]])
      expect(await read('grids/count?where=zoneid__36&whereOr=zoneid__37')).toBe(2)
      expect((await request.delete(api + 'grid/42?zoneid=36')).ok()).toBe(true)
      expect(await read('grids')).toEqual([grids[1]])
      expect(await read('grid_entries')).toEqual([points[1]])
      expect(await read('grids/count')).toBe(1)
      expect(await read('grid_entries/count')).toBe(1)
    } finally {
      await preview.close()
    }
  })

  test('initializes a complete database path on the first regular grid or waypoint write', async ({ request }) => {
    const grids = [61, 62].map(id => ({ id, zoneid: 987, type: 1, type_2: 0 }))
    const points = grids.map(grid => ({ gridid: grid.id, zoneid: grid.zoneid, number: 1, x: 4 }))
    let entryReads = 0
    const preview = createPreviewServer({ databaseBridge: {
      async loadGrids() { return grids },
      async loadGrid(id: number) { return grids.find(row => row.id === id) },
      async loadGridEntries() { entryReads++; return points },
    } })
    try {
      await new Promise<void>(resolve => preview.server.listen(0, '127.0.0.1', resolve))
      const api = 'http://127.0.0.1:' + preview.server.address().port + '/api/v1/'
      const read = async (id: number) => {
        const result = await request.get(api + 'sage-edit/grid_entry/' + id + '?zoneid=987')
        expect(result.ok()).toBe(true)
        return result.json()
      }
      const edited = { ...grids[0], type: 3 }
      expect(await (await request.get(api + 'grid/61?zoneid=987')).json()).toEqual(grids[0])
      expect(entryReads).toBe(0)
      expect((await request.patch(api + 'grid/61?zoneid=987', { data: { type: 3 } })).ok()).toBe(true)
      const append = await request.put(api + 'grid_entry', { data: { ...points[1], number: 2 } })
      expect(append.ok()).toBe(true)
      const added = await append.json()
      const list = await request.get(api + 'grids?where=zoneid__987&orderBy=id')
      expect(await list.json()).toEqual([edited, grids[1]])
      expect(await read(61)).toMatchObject({ grid: edited, points: [points[0]] })
      expect(await read(62)).toMatchObject({ grid: grids[1], points: [points[1], added] })
      expect(entryReads).toBe(2)
      expect(grids[0].type).toBe(1)
      expect(points).toHaveLength(2)
    } finally {
      await preview.close()
    }
  })

  test('reserves different grids when two preview allocations finish their database reads together', async ({ request }) => {
    let reads = 0
    let release!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    const preview = createPreviewServer({ databaseBridge: {
      async loadGrids() { reads++; await blocked; return [] },
      async loadGridEntries() { reads++; await blocked; return [] },
    } })
    try {
      await new Promise<void>(resolve => preview.server.listen(0, '127.0.0.1', resolve))
      const api = 'http://127.0.0.1:' + preview.server.address().port + '/api/v1/'
      const spawns = await Promise.all([1, 2].map(async id =>
        (await request.put(api + 'spawn_2', { data: { zone: 'tutorial', x: id } })).json()))
      const pending = Promise.allSettled(spawns.map(spawn => request.post(api + 'sage-edit/grid_entry', { data: {
        action: 'add', zoneid: 183, gridid: 0, spawn_id: spawn.id, expected: [], point: { x: spawn.x },
      } })))
      try {
        await expect.poll(() => reads).toBe(4)
      } finally {
        release()
        await pending
      }
      const results = await Promise.all((await pending).map(response => {
        if (response.status === 'rejected') throw response.reason
        expect(response.value.ok()).toBe(true)
        return response.value.json()
      }))
      expect(results.map(row => row.grid.id).sort((a, b) => a - b)).toEqual([3002, 3003])
      for (const [index, { grid }] of results.entries()) {
        const saved = await request.get(api + 'sage-edit/grid_entry/' + grid.id + '?zoneid=183')
        expect(await saved.json()).toMatchObject({ grid, points: [{ x: spawns[index].x }] })
      }
    } finally {
      await preview.close()
    }
  })

  test('reads one scoped database path and keeps preview changes isolated across rereads', async ({ request }) => {
    const grid = { id: 64, zoneid: 987, type: 0, type_2: 1 }
    const row = { gridid: grid.id, zoneid: grid.zoneid, number: 1, x: 8, y: 5, z: 6 }
    const source = [row, { ...row, gridid: 65 }, { ...row, zoneid: 988 }]
    const loads: number[][] = []
    const preview = createPreviewServer({ databaseBridge: {
      async loadGrid(id: number, zone: number) {
        loads.push([id, zone])
        return id === grid.id && zone === grid.zoneid ? grid : null
      },
      async loadGridEntries() { return source },
    } })
    try {
      await new Promise<void>(resolve => preview.server.listen(0, '127.0.0.1', resolve))
      const url = 'http://127.0.0.1:' + preview.server.address().port + '/api/v1/sage-edit/grid_entry/64'
      expect((await request.get(url)).status()).toBe(400)
      const read = () => request.get(url + '?zoneid=987')
      const response = await read()
      expect(response.headers()['cache-control']).toContain('no-store')
      const snapshot = await response.json()
      expect(snapshot).toEqual({ grid, points: [row], revision: expect.any(String) })
      const update = await request.patch(url, { data: {
        expected_path: snapshot.points, revision: snapshot.revision,
        expected: { zoneid: grid.zoneid, number: 1, x: 8 }, changes: { x: 12 },
      } })
      expect(update.ok()).toBeTruthy()
      expect(await (await read()).json()).toEqual({ ...snapshot, points: [{ ...row, x: 12 }] })
      expect(row.x).toBe(8)
      expect(loads).toEqual([[64, 987]])
      expect((await request.get(url + '?zoneid=988')).status()).toBe(404)
    } finally {
      await preview.close()
    }
  })

  test('keeps edited fixture waypoints when a failed database read later recovers', async ({ request }) => {
    let reads = 0
    const preview = createPreviewServer({ databaseBridge: {
      async loadGrid(id: number, zoneid: number) {
        if (++reads === 1) throw new Error('temporary grid read failure')
        return { id, zoneid, type: 3, type_2: 1 }
      },
      async loadGridEntries() { return [] },
    } })
    try {
      await new Promise<void>(resolve => preview.server.listen(0, '127.0.0.1', resolve))
      const { pathgrid } = preview.state.spawns.find((s: any) => s.zone === 'tutorial')
      const url = 'http://127.0.0.1:' + preview.server.address().port + '/api/v1/sage-edit/grid_entry/' + pathgrid
      const read = async () => (await request.get(url + '?zoneid=183')).json()
      const before = await read()
      const { number, zoneid, x } = before.points[0]
      const saved = await request.patch(url, { data: {
        revision: before.revision, expected_path: before.points,
        expected: { zoneid, number, x }, changes: { x: x + 20 },
      } })
      expect(saved.ok()).toBe(true)
      const reopened = await read()
      expect(reopened).toEqual({ ...before, points: [{ ...before.points[0], x: x + 20 }, ...before.points.slice(1)] })
      expect(reads).toBe(1)
    } finally {
      await preview.close()
    }
  })

  test('repairs a zone point with a deleted source only when its new zone and number are valid', async ({ request }) => {
    const preview = createPreviewServer({ databaseBridge: null })
    try {
      await new Promise<void>(resolve => preview.server.listen(0, '127.0.0.1', resolve))
      const source = { id: 901, zone: 'gone', number: 711, version: 0, target_zone_id: 36 }
      preview.state.zonePoints.push(source, { ...source, id: 902, zone: 'tutorial' })
      const url = 'http://127.0.0.1:' + preview.server.address().port + '/api/v1/sage-edit/zone_point/901'
      const move = (zone: string, number: number) => request.patch(url, { data: {
        expected: { zone: 'gone', number: 711 }, changes: { zone, number },
      } })
      expect((await move('missing', 712)).status()).toBe(409)
      expect((await move('tutorial', 711)).status()).toBe(409)
      expect((await move('tutorial', 712)).status()).toBe(200)
      expect(source).toMatchObject({ zone: 'tutorial', number: 712 })
      expect((await move('tutorial', 713)).status()).toBe(409)
    } finally {
      await preview.close()
    }
  })

  test('protects a reused waypoint number and skips orphaned grid IDs in both allocation paths', async ({ request }) => {
    const preview = createPreviewServer({ databaseBridge: null })
    try {
      await new Promise<void>(resolve => preview.server.listen(0, '127.0.0.1', resolve))
      const url = 'http://127.0.0.1:' + preview.server.address().port + '/api/v1/sage-edit/grid_entry'
      const state = preview.state
      const zoneid = 183
      const spawn = state.spawns.find((row: any) => row.zone === 'tutorial')
      const gridid = spawn.pathgrid
      const points = state.gridEntries.filter((row: any) => row.zoneid === zoneid && row.gridid === gridid)
      expect(points).toHaveLength(2)
      const third = { ...points[1], number: 3, y: 87 }
      state.gridEntries.push(third)
      const read = async () => (await request.get(url + '/' + gridid + '?zoneid=' + zoneid)).json()
      const before = await read()
      const snapshot = before.points
      expect(snapshot).toEqual([...points, third])
      expect(before.revision).toBeTruthy()
      const patch = (expected_path?: any[], revision?: string) => request.patch(url + '/' + gridid, { data: {
        expected: { zoneid, number: 2, x: snapshot[1].x }, changes: { x: -101 }, expected_path, revision,
      } })
      expect((await patch(undefined, before.revision)).status()).toBe(400)
      expect((await patch(snapshot)).status()).toBe(400)
      const remove = { action: 'delete', zoneid, gridid, number: 2, expected: snapshot }
      expect((await request.post(url, { data: remove })).status()).toBe(400)
      const deletion = await request.post(url, { data: {
        ...remove, revision: before.revision,
      } })
      expect(deletion.ok()).toBeTruthy()
      const current = await deletion.json()
      expect(current.revision).not.toBe(before.revision)
      expect(await read()).toMatchObject(current)
      expect((await patch(snapshot, before.revision)).status()).toBe(409)
      expect((await patch(current.points, before.revision)).status()).toBe(409)
      expect((await patch(snapshot, current.revision)).status()).toBe(409)
      expect(third).toMatchObject({ number: 2, x: snapshot[1].x, y: 87 })
      third.pause = 12
      expect(await (await patch(current.points, current.revision)).json()).toMatchObject({ number: 2, x: -101, y: 87, pause: 12 })
      expect((await read()).revision).toBe(current.revision)

      for (const [max, orphan, expected] of [[4, 5, 6], [2147483647, 2, 3], [2147483646, 2, 3]]) {
        spawn.pathgrid = 0
        state.grids = [{ id: 1, zoneid }, { id: 3, zoneid: 99 }]
        if (max > 1) state.grids.push({ id: max, zoneid })
        state.gridEntries = [{ gridid: orphan, zoneid, number: 1 }, { gridid: expected, zoneid: 99, number: 1 },
          { gridid: 2147483647, zoneid, number: 1 }]
        const added = await request.post(url, { data: {
          action: 'add', zoneid, gridid: 0, spawn_id: spawn.id, expected: [], point: { x: 12, y: 13, z: 14 },
        } })
        expect(added.ok()).toBe(true)
        const saved = await added.json()
        expect(saved.point).toMatchObject({ gridid: expected, zoneid, x: 12 })
        expect(spawn.pathgrid).toBe(expected)
        expect(state.gridEntries).toHaveLength(4)
        const reopened = await request.get(url + '/' + expected + '?zoneid=' + zoneid)
        expect(reopened.ok()).toBe(true)
        expect(await reopened.json()).toEqual({
          grid: saved.grid, points: [saved.point], revision: saved.revision,
        })
      }
    } finally {
      await preview.close()
    }
  })

  test('validates the complete copy plan before allocating IDs or creating any preview rows', async ({ request }) => {
    const preview = createPreviewServer({ databaseBridge: null })
    try {
      await new Promise<void>(resolve => preview.server.listen(0, '127.0.0.1', resolve))
      const url = 'http://127.0.0.1:' + preview.server.address().port + '/api/v1/zone-editor/duplicate'
      const state = preview.state
      const source = state.tutorialZone
      const target = { source_id: source.id, zoneidnumber: 62001, short_name: 'copy_fixture', long_name: 'Copy' }
      const copy = (tables: string[]) => request.post(url, { data: { ...target, tables } })
      const before = JSON.stringify(state)
      for (const tables of [['unknown'], ['doors', 'doors'], ['grid_entries'], ['zone'], ['spawn_condition_values'],
        ['spawn_events'], ['spawngroup'], ['spawn2', 'spawnentry']]) {
        expect((await copy(tables)).status()).toBe(400)
        expect(JSON.stringify(state) === before).toBe(true)
      }
      const original = state.spawns.find((spawn: any) => spawn.zone === source.short_name)
      const another = { ...original, id: 910000, spawngroup_id: 810000 }
      state.spawns.push(another)
      const withMissingGroup = JSON.stringify(state)
      const tables = ['doors', 'grid', 'grid_entries', 'zone_points', 'spawn2', 'spawngroup']
      expect((await copy(tables)).status()).toBe(409)
      expect(JSON.stringify(state) === withMissingGroup).toBe(true)
      another.spawngroup_id = original.spawngroup_id
      const point = { zone: source.short_name, target_zone_id: source.zoneidnumber, version: -1, target_instance: 17 }
      state.zonePoints.push(point, { ...point, target_zone_id: 36, target_instance: 18 })
      const result = await copy(tables)
      expect(result.ok()).toBe(true)
      const { counts } = await result.json()
      expect(counts.grid).toBeGreaterThan(0)
      expect(counts.grid_entries).toBeGreaterThan(0)
      const copied = state.spawns.filter((row: any) => row.zone === target.short_name)
      expect(copied.at(-1).spawngroup_id).toBe(copied[0].spawngroup_id)
      expect(copied[0].spawngroup_id).not.toBe(original.spawngroup_id)
      expect(state.zonePoints.filter((row: any) => row.zone === target.short_name)).toMatchObject([
        { target_zone_id: target.zoneidnumber, target_instance: 0 },
        { target_zone_id: 36, target_instance: 18 },
      ])
    } finally {
      await preview.close()
    }
  })

  async function withClientCache(run: (root: string, url: (op: string, file: string, bridge?: string) => string) => Promise<void>) {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'spire-sage-eq-'))
    const preview = createPreviewServer({ databaseBridge: null, isolatedCache: true })
    try {
      await new Promise<void>(resolve => preview.server.listen(0, '127.0.0.1', resolve))
      const base = 'http://127.0.0.1:' + preview.server.address().port
      const url = (op: string, file: string, bridge = '/api/v1/app/sage-fs/') =>
        base + bridge + op + '?' + new URLSearchParams({ root, path: file })
      await fs.promises.writeFile(path.join(root, 'eqgame.exe'), '')
      await fs.promises.writeFile(path.join(root, 'tutorial.s3d'), 'data')
      await run(root, url)
    } finally {
      await preview.close()
      await fs.promises.rm(root, { force: true, recursive: true })
    }
  }

  test('keeps cache writes isolated when the selected client changes during a preview', async ({ request }) => {
    await withClientCache(async (root, url) => {
      const second = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'spire-sage-second-'))
      try {
        const file = (dir: string) => path.join(dir, 'eqsage', 'data', 'version.json')
        const endpoint = (dir: string, op: string, bridge?: string) => {
          const uri = new URL(url(op, file(dir), bridge))
          uri.searchParams.set('root', dir)
          return uri.href
        }
        for (const [dir, value] of [[root, 'first'], [second, 'second']]) {
          await fs.promises.writeFile(path.join(dir, 'eqgame.exe'), '')
          await fs.promises.writeFile(path.join(dir, 'tutorial.s3d'), 'archive')
          await fs.promises.mkdir(path.dirname(file(dir)), { recursive: true })
          await fs.promises.writeFile(file(dir), 'disk')
          expect((await request.post(endpoint(dir, 'write-file'), { data: value })).ok()).toBe(true)
        }
        for (const [dir, value] of [[root, 'first'], [second, 'second']]) {
          const read = await request.get(endpoint(dir, 'read-file', '/__sage-preview-fs/'))
          expect(await read.text()).toBe(value)
          expect(await fs.promises.readFile(file(dir), 'utf8')).toBe('disk')
          expect((await request.delete(endpoint(dir, 'delete-file'))).ok()).toBe(true)
          expect((await request.get(endpoint(dir, 'read-file'))).headers()['x-sage-preview-missing']).toBeTruthy()
          expect(await fs.promises.readFile(file(dir), 'utf8')).toBe('disk')
        }
      } finally {
        await fs.promises.rm(second, { recursive: true, force: true })
      }
    })
  })

  test('isolates local client cache updates per preview without touching the underlying files', async ({ request }) => {
    await withClientCache(async (root, url) => {
      const cache = path.join(root, 'eqsage', 'data')
      const original = path.join(cache, 'version.json')
      const other = path.join(cache, 'nested', 'preview.json')
      const contents = async (file: string) => {
        const response = await request.get(url('read-file', file, '/__sage-preview-fs/'))
        expect(response.ok()).toBe(true)
        return response.headers()['x-sage-preview-missing'] ? null : (await response.body()).toString()
      }
      const names = async () => (await (await request.get(url('readdir', cache))).json())
        .map((entry: { name: string }) => entry.name).sort()
      await fs.promises.mkdir(cache, { recursive: true })
      await fs.promises.writeFile(original, 'original')
      expect(await contents(original)).toBe('original')
      const second = createPreviewServer({ databaseBridge: null, isolatedCacheRoot: root })
      try {
        await new Promise<void>(resolve => second.server.listen(0, '127.0.0.1', resolve))
        const independent = new URL(url('read-file', original, '/__sage-preview-fs/'))
        independent.port = String(second.server.address().port)
        expect((await request.post(url('write-file', original), { data: 'changed' })).ok()).toBe(true)
        expect((await request.post(url('write-file', other), { data: 'temporary' })).ok()).toBe(true)
        expect(await contents(original)).toBe('changed')
        const response = await request.get(independent.href)
        expect(response.ok()).toBe(true)
        expect(await response.text()).toBe('original')
      } finally {
        await second.close()
      }
      expect(await names()).toEqual(['nested', 'version.json'])
      expect((await request.delete(url('delete-file', original))).ok()).toBe(true)
      expect(await contents(original)).toBeNull()
      expect(await contents(other)).toBe('temporary')
      expect(await names()).toEqual(['nested'])
      expect((await request.post(url('mkdir', original))).ok()).toBe(true)
      const replaced = await request.get(url('readdir', original))
      expect(replaced.ok()).toBe(true)
      expect(await replaced.json()).toEqual([])
      expect(await names()).toEqual(['nested', 'version.json'])
      expect((await request.delete(url('delete-folder', cache, '/__sage-preview-fs/'))).ok()).toBe(true)
      expect(await contents(original)).toBeNull()
      expect(await contents(other)).toBeNull()
      expect(await names()).toEqual([])
      expect((await request.post(url('mkdir', path.dirname(other)))).ok()).toBe(true)
      expect(await names()).toEqual(['nested'])
      expect((await request.post(url('write-file', other), { data: 'recreated' })).ok()).toBe(true)
      expect(await contents(other)).toBe('recreated')
      expect(await names()).toEqual(['nested'])
      expect(await fs.promises.readdir(cache)).toEqual(['version.json'])
      expect(await fs.promises.readFile(original, 'utf8')).toBe('original')
    })
  })

  test('serves original zone GLB bytes independently of texture cache edits', async ({ request }) => {
    await withClientCache(async (root, url) => {
      const texture = path.join(root, 'eqsage', 'textures', 'wall.png')
      const zone = path.join(root, 'eqsage', 'zones', 'test.glb')
      await fs.promises.mkdir(path.dirname(texture), { recursive: true })
      await fs.promises.writeFile(texture, 'disk pixels')
      const json = JSON.stringify({
        asset: { version: '2.0' },
        images: [{ name: 'Wall' }, { name: 'wall.png' }, { extras: { name: 'WALL' } }],
      })
      const size = Math.ceil(json.length / 4) * 4
      const glb = Buffer.alloc(20 + size, 32)
      for (const [i, n] of [0x46546c67, 2, glb.length, size, 0x4e4f534a].entries()) glb.writeUInt32LE(n, 4 * i)
      glb.write(json, 20)
      expect((await request.post(url('write-file', zone), { data: glb })).ok()).toBe(true)
      const read = async () => (await request.get(url('read-file', zone))).body()
      expect(await read()).toEqual(glb)
      expect((await request.post(url('write-file', texture), { data: 'new pixels' })).ok()).toBe(true)
      expect(await read()).toEqual(glb)
      expect((await request.delete(url('delete-file', texture))).ok()).toBe(true)
      expect(await read()).toEqual(glb)
      expect(await fs.promises.readFile(texture, 'utf8')).toBe('disk pixels')
    })
  })
})
