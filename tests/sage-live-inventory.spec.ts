import { expect, test } from '@playwright/test'
import * as fs from 'node:fs'
import * as https from 'node:https'
import * as path from 'node:path'

const { createPreviewServer } = require('../scripts/serve-sage-preview.js')
const client = process.env.SPIRE_SAGE_EQ_DIR || 'C:/EQEmuCW-Live'
const archives = ['befallen.s3d', 'befallen_obj.s3d', 'globalhuf_chr.s3d', 'globalelf_chr.s3d']
const hostname = 'spire.test'
const token = 'hosted-live-inv-session'

let selfsigned: string | undefined
try {
  selfsigned = require.resolve('selfsigned', { paths: [path.resolve(__dirname, '../frontend')] })
} catch {}

test.use({
  channel: process.env.SPIRE_SAGE_BROWSER_CHANNEL || 'chromium',
  ignoreHTTPSErrors: true,
  launchOptions: { args: [`--host-resolver-rules=MAP ${hostname} 127.0.0.1`, '--enable-unsafe-swiftshader'] },
})

test('Player inventory validates whole item IDs, stack sizes and retained unlimited charges', async () => {
  const { initialItemCharges, parseLiveItemId, liveItemCharges } =
    await import('../frontend/eqsage-embed/src/components/spire/live-inventory-helpers.js')

  for (const id of ['', '0', '-1', '1005.5', '1005x', '1e3', '4294967296']) {
    expect(parseLiveItemId(id), `Item ID "${id}"`).toBeNull()
  }
  expect(parseLiveItemId('4294967295')).toBe(4294967295)
  expect(initialItemCharges({stackable: false, maxcharges: 65535})).toBe(1)
  expect(initialItemCharges({stackable: false, maxcharges: 8})).toBe(8)
  for (const count of ['', ' ', '-1', '1.5', '32767', '65535']) {
    expect(liveItemCharges(count, null).value, `Direct item charges "${count}"`).toBeNull()
  }
  expect(liveItemCharges('0', null).value).toBe(0)
  expect(liveItemCharges('32766', null).value).toBe(32766)

  for (const stack of [{stackable: true, stacksize: 7}, {stackable: true, stack_size: 7}]) {
    expect(liveItemCharges('0', stack).value).toBeNull()
    expect(liveItemCharges('7', stack).value).toBe(7)
    expect(liveItemCharges('8', stack).value).toBeNull()
    expect(liveItemCharges('-1', stack, -1).value).toBeNull()
  }
  expect(liveItemCharges('32767', {stackable: true, stacksize: 65535}).value).toBeNull()
  const wand = {stackable: false, charges: -1}
  expect(liveItemCharges('-1', wand).value).toBeNull()
  expect(liveItemCharges('-1', wand, wand.charges).value).toBe(-1)
  expect(liveItemCharges('-1', {stackable: false}, 4).value).toBeNull()
})

test('Live mode inspects and edits actual spawned NPC loot and live player EQ paperdoll with openable bags', async ({ page }) => {
  test.skip(!selfsigned || !archives.every(name => fs.existsSync(path.join(client, name))),
    'requires frontend dependencies and local Befallen + player archives')
  // The initial software-rendered zone load can take up to 90s on its own.
  test.setTimeout(150000)

  const cert = require(selfsigned!).generate([{ name: 'commonName', value: hostname }], {
    keySize: 2048, algorithm: 'sha256', days: 1,
  })
  const preview = createPreviewServer({ databaseBridge: null, isolatedCache: true })
  const errors: string[] = []
  const edits: any[] = []

  // Stateful mock of live NPC actual loot & live player inventory
  let npcLoot: any = {
    status: 'ok',
    kind: 1,
    editable: true,
    busy: false,
    loottable_id: 4102,
    coin: { platinum: 1, gold: 4, silver: 2, copper: 9 },
    items: [
      {
        index: 0, item_id: 1001, name: 'Cloth Cap', icon: 523, charges: 65535,
        equip_slot: 2, equipped: true, attuned: false,
        augments: [0, 0, 0, 0, 0, 0], augment_names: ['', '', '', '', '', ''], augment_icons: [0, 0, 0, 0, 0, 0],
        stackable: false, stack_size: 1, max_charges: 0, slots: 4,
      },
    ],
  }

  let playerInv: any = {
    status: 'ok',
    kind: 0,
    editable: true,
    busy: false,
    staff: false,
    cursor_locked: true,
    character: {
      name: 'Mirae', level: 25, class_id: 1, race_id: 1, gender: 1, deity: 396,
      hp: 840, max_hp: 920, mana: 0, max_mana: 0, endurance: 410, max_endurance: 450,
      ac: 312, atk: 208, weight: 385, haste: 28,
      str: 105, sta: 98, agi: 92, dex: 88, wis: 75, int: 70, cha: 80,
      max_str: 255, max_sta: 255, max_agi: 255, max_dex: 255, max_wis: 255, max_int: 255, max_cha: 255,
      pr: 45, mr: 62, dr: 40, fr: 55, cr: 52, cor: 0,
      mods: { hp_regen: 18, hp_regen_cap: 35, shielding: 12, spell_shield: 5, avoidance: 10 },
      general_slots: 10, possessions_mask: String(0x00000003ffffffffn),
    },
    coin: { platinum: 42, gold: 7, silver: 5, copper: 1 },
    slots: [
      {
        slot_id: 13, item_id: 5001, name: 'Short Sword', icon: 519, charges: -1,
        attuned: true, attuneable: true, color: 0x112233, augments: [10101, 0, 0, 0, 0, 0],
        augment_names: ['', '', '', '', '', ''], augment_icons: [0, 0, 0, 0, 0, 0],
        is_bag: false, bag_slots: 0, stackable: false, stack_size: 1, item_slots: 1 << 13, item_size: 2,
      },
      {
        slot_id: 23, item_id: 17005, name: 'Backpack', icon: 503, charges: 1,
        attuned: false, color: 0, augments: [0, 0, 0, 0, 0, 0],
        augment_names: ['', '', '', '', '', ''], augment_icons: [0, 0, 0, 0, 0, 0],
        is_bag: true, bag_slots: 8, bag_size: 3, bag_wr: 0, bag_slot_base: 251,
        stackable: false, stack_size: 1, item_slots: 0, item_size: 2,
      },
      {
        slot_id: 24, item_id: 13006, name: 'Water Flask', icon: 817, charges: 3,
        attuned: false, color: 0, augments: [0, 0, 0, 0, 0, 0],
        augment_names: ['', '', '', '', '', ''], augment_icons: [0, 0, 0, 0, 0, 0],
        is_bag: false, bag_slots: 0, bag_size: 0, bag_wr: 0,
        stackable: true, stack_size: 20, item_slots: 0, item_size: 1,
      },
    ],
    bags: {
      '23': [
        {
          slot_id: 251, bag_index: 0, item_id: 13005, name: 'Iron Ration', icon: 816, charges: 5,
          attuned: false, color: 0, augments: [0, 0, 0, 0, 0, 0],
          augment_names: ['', '', '', '', '', ''], augment_icons: [0, 0, 0, 0, 0, 0],
          is_bag: false, bag_slots: 0, stackable: true, stack_size: 20, item_slots: 0, item_size: 1,
        },
        {
          slot_id: 252, bag_index: 1, item_id: 5002, name: 'Wooden Shield', icon: 542, charges: 1,
          attuned: false, color: 0, augments: [0, 0, 0, 0, 0, 0],
          augment_names: ['', '', '', '', '', ''], augment_icons: [0, 0, 0, 0, 0, 0],
          is_bag: false, bag_slots: 0, stackable: false, stack_size: 1, item_slots: 1 << 14, item_size: 3,
        },
      ],
    },
  }

  let changeLootActions!: (actions: number) => void
  playerInv.slots.push({...playerInv.slots[2], slot_id: 33, name: 'Queued Flask'})
  const server = https.createServer({ key: cert.private, cert: cert.cert }, (req, res) => {
    const url = new URL(req.url!, `https://${hostname}`)
    const api = url.pathname.replace(/^\/api\/v1\//, '')
    const json = (data: unknown) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    if (api === 'app/env') {
      return json({
        data: {
          env: 'production', version: '5.11.0', os: 'linux', settings: [],
          is_spire_initialized: true, features: { github_auth_enabled: true },
        },
      })
    }
    if (api === 'me') return json({ id: 7, is_admin: false, user_name: 'Operator', provider: 'github' })
    if (api === 'permissions/me') {
      return json({
        connection_id: 8, read_all: false, write_all: false,
        read: ['eqemuserver/live-positions', 'eqemuserver/live-inspect', 'item', 'items'],
        write: ['eqemuserver/live-action', 'eqemuserver/live-inventory'],
      })
    }
    if (api === 'items') {
      return json([
        { id: 1005, name: 'Rusty Dagger', icon: 518, stackable: false, maxcharges: 0, slots: (1 << 13) | (1 << 14), size: 1, itemclass: 0 },
        { id: 1006, name: 'Endless Wand', icon: 518, stackable: false, maxcharges: 65535 },
        { id: 13006, name: 'Water Flask', icon: 817, stackable: true, stacksize: 20, maxcharges: 0, slots: 0, size: 1, itemclass: 0 },
      ])
    }
    if (api === 'eqemuserver/live-positions') {
      if (url.searchParams.get('action') === 'atlas') {
        return json({ status: 'enabled', zones: [{ zone: 36, version: 0, instance: 0, players: 1 }] })
      }
      if (url.searchParams.get('action') === 'check') return json({ status: 'enabled' })
      if (url.searchParams.get('action') === 'instances') return json({ status: 'ok', instances: [0], actions: true })
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'X-Spire-Live-Actions': 'true' })
      const player = [7, 0, 0, -81, 3.75, 256, 'Mirae', 0, 0, 1, 1, 0, 6, 3.75, 25, 102, 1143]
      const npc = [9, 1, 8, -81, 3.75, 128, 'a_skeleton00', 36001, 7024, 1, 1, 0, 6, 3.75, 8, 204, 527]
      res.write(JSON.stringify({ status: 'ok', full: true, removed: [], changes: [player, npc] }) + '\n')
      changeLootActions = actions => {
        res.write(JSON.stringify({ status: 'ok', removed: [], changes: [[...npc.slice(0, 16), actions]] }) + '\n')
      }
      const timer = setInterval(() => res.write(JSON.stringify({ status: 'ok', removed: [], changes: [] }) + '\n'), 2000)
      res.once('close', () => clearInterval(timer))
      return
    }
    if (api === 'eqemuserver/live-inspect') {
      const kind = Number(url.searchParams.get('kind'))
      return json(kind === 0 ? playerInv : npcLoot)
    }
    if (api === 'eqemuserver/live-inventory') {
      let body = ''
      req.on('data', chunk => { body += chunk })
      req.once('end', () => {
        const parsed = JSON.parse(body)
        edits.push(parsed)
        if (parsed.kind === 1) {
          if (parsed.op === 'add') {
            npcLoot = {
              ...npcLoot,
              items: [...npcLoot.items, {
                index: npcLoot.items.length, item_id: parsed.item_id, name: 'Rusty Dagger', icon: 518,
                charges: parsed.charges ?? 1, equip_slot: parsed.equip ? 13 : -1, equipped: !!parsed.equip,
                attuned: false, augments: [0, 0, 0, 0, 0, 0], augment_names: ['', '', '', '', '', ''],
                augment_icons: [0, 0, 0, 0, 0, 0], stackable: false, stack_size: 1, max_charges: 0, slots: 8192,
              }],
            }
          } else if (parsed.op === 'update') {
            npcLoot.items[parsed.index].charges = parsed.charges
          } else if (parsed.op === 'remove') {
            npcLoot = {
              ...npcLoot,
              items: npcLoot.items.filter((i: any) => i.index !== parsed.index).map((i: any, idx: number) => ({ ...i, index: idx })),
            }
          } else if (parsed.op === 'coin') {
            npcLoot = { ...npcLoot, coin: { platinum: parsed.platinum, gold: parsed.gold, silver: parsed.silver, copper: parsed.copper } }
          }
          return json(npcLoot)
        }
        if (parsed.kind === 0) {
          if (parsed.op === 'set_item' && parsed.slot_id === 13) {
            Object.assign(playerInv.slots[0], {
              item_id: parsed.item_id, name: 'Rusty Dagger', charges: parsed.charges,
              color: parsed.color ?? 0, augments: parsed.augments ?? [0, 0, 0, 0, 0, 0],
            })
          } else if (parsed.op === 'update_item' && parsed.slot_id === 251) {
            playerInv = {
              ...playerInv,
              bags: {
                ...playerInv.bags,
                '23': playerInv.bags['23'].map((it: any) => it.slot_id === 251 ? { ...it, charges: parsed.charges } : it),
              },
            }
          } else if (parsed.op === 'move_item' && parsed.from_slot === 252 && parsed.to_slot === 14) {
            const shield = playerInv.bags['23'].find((it: any) => it.slot_id === 252)
            playerInv = {
              ...playerInv,
              slots: [...playerInv.slots, { ...shield, slot_id: 14, bag_index: undefined }],
              bags: { ...playerInv.bags, '23': playerInv.bags['23'].filter((it: any) => it.slot_id !== 252) },
            }
          }
          return json(playerInv)
        }
        return json({ status: 'invalid' })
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
      ;(window as any).showDirectoryPicker = async () =>
        (await navigator.storage.getDirectory()).getDirectoryHandle('EverQuest', { create: true })
    }, token)

    await page.goto(origin + '/sage')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const atlas = page.getByRole('main', { name: 'Game Editor', exact: true })
    await expect(atlas.getByRole('region', { name: 'Norrath' })).toBeVisible({ timeout: 30000 })
    await button('Game Editor menu').click()
    await button('Link EQ Directory').click()
    await expect(button('Select EQ Directory')).toBeVisible()
    for (const name of ['eqclient.ini', ...archives]) {
      const data = name === 'eqclient.ini' ? '' : (await fs.promises.readFile(path.join(client, name))).toString('base64')
      await page.evaluate(async ({ name, data }) => {
        const root = await (window as any).showDirectoryPicker()
        const stream = await (await root.getFileHandle(name, { create: true })).createWritable()
        await stream.write(Uint8Array.from(atob(data), c => c.charCodeAt(0)))
        await stream.close()
      }, { name, data })
    }

    await button('Select EQ Directory').click()
    await atlas.getByRole('combobox', { name: 'Zone', exact: true }).fill('befallen')
    await atlas.getByRole('option', { name: 'Befallen - befallen', exact: true }).click()
    await button('Open 3D editor').click()
    await expect(button('Live')).toBeVisible({ timeout: 90000 })
    await button('Live').click()

    // 1. Select Live Player Mirae and open EQ Paperdoll + Equipped Bag
    await button('Go to Mirae').click({ timeout: 20000 })
    const targetCard = page.getByRole('complementary', { name: 'Live target' })
    await expect(targetCard).toContainText('Mirae')
    await targetCard.getByRole('button', { name: 'Equipment & bags' }).click()

    const paperdoll = page.getByTestId('live-player-inventory-window')
    const clearOfToolbar = async (panel: typeof paperdoll) => {
      await expect(targetCard).toHaveCount(0)
      await expect.poll(() => panel.evaluate(node =>
        node.getBoundingClientRect().top - document.querySelector('.sage-live')!.getBoundingClientRect().bottom
      )).toBeGreaterThanOrEqual(6)
    }
    await expect(paperdoll).toBeVisible()
    await clearOfToolbar(paperdoll)
    await expect(paperdoll).toContainText('Lv. 25 Human Warrior')
    await expect(paperdoll.locator('[data-slot-id="13"]')).toHaveAttribute('aria-label', 'Primary: Short Sword')
    await paperdoll.locator('[data-slot-id="13"]').click()
    const inspector = page.getByTestId('eq-slot-inspector')
    const bound = inspector.getByLabel('Attuned', {exact: true})
    await expect(bound).toBeChecked()
    await expect(bound).toBeDisabled()

    // Switch to Stats tab and verify live stats/modifiers, then switch back to Inventory
    await paperdoll.getByRole('tab', { name: 'Stats', exact: true }).click()
    const statsPage = page.getByTestId('eq-stats-page')
    await expect(statsPage).toBeVisible()
    await expect(statsPage).toContainText('28%')
    await expect(statsPage).toContainText('Shielding')
    await paperdoll.getByRole('tab', { name: 'Inventory', exact: true }).click()
    await expect(paperdoll.locator('[data-slot-id="13"]')).toBeVisible()

    // A queue shares storage with cursor bag contents. Inspect without offering destructive edits.
    await paperdoll.locator('[data-slot-id="33"]').click()
    await expect(page.getByTestId('eq-slot-inspector')).toContainText('Queued Flask')
    await expect(page.getByTestId('eq-slot-inspector').getByRole('button', {name: 'Save Changes'})).toHaveCount(0)
    await expect(paperdoll.getByRole('button', {name: 'Destroy', exact: true})).toBeDisabled()

    // Clicking a non-bag item in General 2 opens the slot inspector, never a bag popup
    await expect(paperdoll.locator('[data-slot-id="24"]')).not.toHaveClass(/is-bag/)
    await expect(paperdoll.locator('[data-slot-id="25"]')).toHaveText('')
    await paperdoll.locator('[data-slot-id="24"]').click()
    await expect(page.getByTestId('eq-bag-window-24')).toHaveCount(0)
    await expect(page.getByTestId('eq-slot-inspector')).toContainText('Water Flask')

    // Use an empty general slot so equipment rules cannot mask a quantity error.
    await paperdoll.locator('[data-slot-id="25"]').click()
    const id = inspector.getByPlaceholder('Direct Item ID')
    const placeQuantity = inspector.getByLabel('Charges / Qty')
    const place = inspector.getByRole('button', {name: 'Place Item', exact: true})
    await inspector.getByRole('combobox').fill('Wand')
    await page.getByRole('option', {name: /Endless Wand/}).click()
    await expect(id).toHaveValue('1006')
    await expect(placeQuantity).toHaveValue('1')
    await expect(place).toBeEnabled()
    await inspector.getByRole('combobox').fill('Flask')
    await page.getByRole('option', {name: /Water Flask/}).click()
    await expect(id).toHaveValue('13006')
    await placeQuantity.fill('20')
    await expect(place).toBeEnabled()
    await placeQuantity.fill('21')
    await expect(placeQuantity).toHaveValue('21')
    await expect(place).toBeDisabled()
    // Bypass native validation to exercise the submit handler. The refresh below checks for zero writes.
    await inspector.locator('form').dispatchEvent('submit')

    // Open equipped Backpack in General 1 (slot 23) as a floating popup container,
    // verify clicking the bag slot again toggles it closed, then reopen it.
    await paperdoll.locator('[data-slot-id="23"]').click()
    const bagWindow = page.getByTestId('eq-bag-window-23')
    await expect(bagWindow).toBeVisible()
    await expect(bagWindow).toContainText('Backpack')
    await paperdoll.locator('[data-slot-id="23"]').click()
    await expect(bagWindow).toHaveCount(0)
    await paperdoll.locator('[data-slot-id="23"]').click()
    await expect(bagWindow).toBeVisible()
    await expect(bagWindow.locator('[data-slot-id="251"]')).toHaveAttribute('aria-label', /Iron Ration/)

    // Edit Iron Ration quantity inside bag
    await bagWindow.locator('[data-slot-id="251"]').click()
    await expect(inspector).toContainText('Iron Ration')
    // The inventory in an in-flight refresh predates any subsequent write.
    let finishRefresh!: () => void
    const gate = new Promise<void>(resolve => { finishRefresh = resolve })
    await page.route('**/eqemuserver/live-inspect?*', async route => {
      await gate
      await route.continue()
    }, { times: 1 })
    const refreshing = page.waitForRequest('**/eqemuserver/live-inspect?*')
    const save = inspector.getByRole('button', {name: 'Save Changes'})
    await paperdoll.getByRole('button', {name: 'Refresh player inventory'}).click()
    await refreshing
    try {
      await expect(save).toBeDisabled()
      expect(edits).toHaveLength(0)
    } finally {
      finishRefresh()
    }
    await expect(save).toBeEnabled()
    const rationQuantity = inspector.getByRole('spinbutton', {name: /^Quantity/})
    await rationQuantity.fill('0')
    await expect(save).toBeDisabled()
    await inspector.locator('form').dispatchEvent('submit')
    await rationQuantity.fill('12')
    await save.click()
    await expect(bagWindow.locator('[data-slot-id="251"] .eq-slot-qty')).toHaveText('12')
    expect(edits[0]).toMatchObject({op: 'update_item', slot_id: 251, expected_item_id: 13005, charges: 12})

    // Move Wooden Shield from Bag slot 252 into Secondary equipment slot 14
    await bagWindow.locator('[data-slot-id="252"]').click()
    await inspector.getByRole('button', { name: 'Move', exact: true }).click()
    await paperdoll.locator('[data-slot-id="14"]').click()
    await expect(paperdoll.locator('[data-slot-id="14"]')).toHaveAttribute('aria-label', 'Secondary: Wooden Shield')

    // Saving an unlimited item must not silently turn it into a depleted one.
    await paperdoll.locator('[data-slot-id="13"]').click()
    const charges = inspector.getByRole('spinbutton', {name: 'Charges', exact: true})
    await expect(charges).toHaveValue('-1')
    await save.click()
    await expect.poll(() => edits.length).toBe(3)
    expect(edits.at(-1)).toMatchObject({op: 'update_item', slot_id: 13, charges: -1, color: 0x112233})
    await expect(save).toBeEnabled()

    // Replacing gear must not apply the previous item's tint and augments.
    await charges.fill('4')
    const replace = inspector.getByRole('button', {name: 'Replace', exact: true})
    await replace.click()
    await placeQuantity.fill('9')
    await inspector.getByRole('button', {name: 'Cancel'}).click()
    await expect(charges).toHaveValue('4')
    await replace.click()
    const replaceItem = inspector.getByRole('button', {name: 'Replace Item', exact: true})
    await inspector.getByRole('combobox').fill('Dagger')
    await page.getByRole('option', {name: /Rusty Dagger/}).click()
    await expect(id).toHaveValue('1005')
    await inspector.getByRole('button', {name: 'Clear', exact: true}).click()
    await expect(id).toHaveValue('')
    await expect(replaceItem).toBeDisabled()
    await id.fill('1005.5')
    await expect(id).toHaveValue('1005.5')
    await expect(replaceItem).toBeDisabled()
    await inspector.locator('form').dispatchEvent('submit')
    await id.fill('1005')
    await expect(replaceItem).toBeEnabled()
    await placeQuantity.fill('-1')
    await expect(replaceItem).toBeDisabled()
    await placeQuantity.fill('')
    await expect(replaceItem).toBeDisabled()
    await placeQuantity.fill('0')
    await replaceItem.click()
    await expect(paperdoll.locator('[data-slot-id="13"]')).toHaveAttribute('aria-label', 'Primary: Rusty Dagger')
    expect(edits.at(-1)).toMatchObject({op: 'set_item', slot_id: 13, expected_item_id: 5001, item_id: 1005, charges: 0})
    expect(edits.at(-1).color ?? 0).toBe(0)
    expect((edits.at(-1).augments ?? []).some(Boolean)).toBe(false)
    await expect(charges).toHaveValue('0')
    await expect(save).toBeEnabled()
    await charges.fill('-1')
    await expect(save).toBeDisabled()

    await paperdoll.getByRole('button', { name: 'Close player inventory' }).click()
    await expect(paperdoll).toHaveCount(0)
    await expect(targetCard).toContainText('Mirae')

    // 2. Select Live Spawned NPC a_skeleton00 via Follow dropdown & open Actual Loot
    await page.getByRole('combobox', { name: 'Follow entity' }).selectOption('9')
    await expect(targetCard).toContainText('a skeleton')
    await targetCard.getByRole('button', { name: 'Actual loot' }).click()

    const lootPanel = page.getByTestId('live-npc-loot-panel')
    await expect(lootPanel).toBeVisible()
    await clearOfToolbar(lootPanel)
    const initialViewport = page.viewportSize()!
    await page.setViewportSize({width: 740, height: 660})
    await clearOfToolbar(lootPanel)
    await page.setViewportSize(initialViewport)
    await expect(lootPanel).toContainText('Actual Loot')
    await expect(lootPanel).toContainText('Cloth Cap')
    await expect(lootPanel).toContainText('Equipped · Head')

    // An unlimited count must survive opening the editor until explicitly replaced.
    const quantity = lootPanel.getByLabel('Charges / Qty')
    const saveLoot = lootPanel.getByRole('button', {name: 'Save', exact: true})
    await expect(lootPanel).toContainText('Unlimited')
    await lootPanel.getByRole('button', {name: /^Cloth Cap/}).click()
    await expect(quantity).toHaveValue('65535')
    await expect(saveLoot).toBeDisabled()
    await quantity.fill('0')
    await saveLoot.click()
    await expect(quantity).toHaveCount(0)
    expect(edits.at(-1)).toMatchObject({op: 'update', index: 0, item_id: 1001, charges: 0})

    // Known items use finite defaults and stack bounds. A direct ID has no stack metadata.
    await lootPanel.getByRole('button', { name: 'Add Item' }).click()
    const addLoot = lootPanel.getByRole('button', {name: 'Add Loot'})
    await lootPanel.getByRole('combobox').fill('Wand')
    await page.getByRole('option', {name: /Endless Wand/}).click()
    await expect(quantity).toHaveValue('1')
    await lootPanel.getByRole('combobox').fill('Flask')
    await page.getByRole('option', {name: /Water Flask/}).click()
    await expect(lootPanel.getByPlaceholder('Direct Item ID')).toHaveValue('13006')
    await quantity.fill('0')
    await expect(addLoot).toBeDisabled()
    await quantity.fill('20')
    await expect(addLoot).toBeEnabled()
    await quantity.fill('21')
    await expect(addLoot).toBeDisabled()
    await lootPanel.getByRole('combobox').focus()
    await lootPanel.getByRole('button', {name: 'Clear', exact: true}).click()
    await expect(lootPanel.getByPlaceholder('Direct Item ID')).toHaveValue('')
    await lootPanel.getByPlaceholder('Direct Item ID').fill('1005')
    await expect(quantity).toHaveValue('1')
    for (const invalid of ['', '-1', '1.5', '32767', '65535']) {
      await quantity.fill(invalid)
      await expect(addLoot).toBeDisabled()
    }
    await expect(quantity).toHaveValue('65535')
    await quantity.fill('32766')
    await addLoot.click()
    await expect(lootPanel).toContainText('Rusty Dagger')
    expect(edits.at(-1)).toMatchObject({op: 'add', item_id: 1005, charges: 32766})

    // Remove Cloth Cap
    await lootPanel.getByRole('button', { name: 'Remove Cloth Cap' }).click()
    await expect(lootPanel).not.toContainText('Cloth Cap')

    // Refresh the same item in place. Saving a stale draft would undo the
    // live quantity, equipment or augment change, even with the right ID.
    const refreshLoot = lootPanel.getByRole('button', { name: 'Refresh actual loot' })
    // A filter must stay clearable when the number of carried items shrinks.
    for (let i = 1; i < 5; i++) {
      npcLoot.items.push({...npcLoot.items[0], index: i, item_id: 2000 + i, name: `Ration ${i}`})
    }
    await refreshLoot.click()
    const filter = lootPanel.getByLabel('Filter carried loot')
    await filter.fill('Ration')
    await expect(lootPanel.getByRole('button', {name: /^Ration/})).toHaveCount(4)
    npcLoot.items.splice(1)
    await refreshLoot.click()
    await expect(lootPanel).toContainText('No carried items match')
    await filter.clear()
    await expect(lootPanel.getByRole('button', {name: /^Rusty Dagger/})).toBeVisible()
    await lootPanel.getByRole('button', { name: /^Rusty Dagger/ }).click()
    await expect(quantity).toHaveValue('32766')
    npcLoot.items[0].charges = -1
    await refreshLoot.click()
    await expect(quantity).toHaveValue('-1')
    await expect(saveLoot).toBeDisabled()
    Object.assign(npcLoot.items[0], {
      charges: 14, equipped: false, equip_slot: -1, augments: [10101, 0, 0, 0, 0, 0],
    })
    await refreshLoot.click()
    await expect(quantity).toHaveValue('14')
    await expect(lootPanel.getByLabel('Equip on NPC')).not.toBeChecked()
    await expect(lootPanel.getByLabel('Aug 1', { exact: true })).toHaveValue('10101')

    // An unrelated update must not discard a local quantity draft.
    await quantity.fill('8')
    await lootPanel.getByLabel('Aug 2', { exact: true }).fill('11011')
    npcLoot.items[0].augments[0] = 10102
    await refreshLoot.click()
    await expect(lootPanel.getByLabel('Aug 1', { exact: true })).toHaveValue('10102')
    await expect(quantity).toHaveValue('8')
    await expect(lootPanel.getByLabel('Aug 2', {exact: true})).toHaveValue('11011')
    // An edit rejected by the zone is never replayed, and the reason remains
    // visible after the automatic inspection refreshes the affected fields.
    await page.route('**/eqemuserver/live-inventory*', route => route.fulfill({json: {status: 'stale'}}), {times: 1})
    npcLoot.items[0].charges = 11
    await saveLoot.click()
    await expect(quantity).toHaveValue('11')
    await expect(lootPanel).toContainText('The target or item changed')
    changeLootActions(15)
    await expect(quantity).toHaveCount(0)
    await expect(lootPanel.getByRole('button', {name: 'Add Item'})).toHaveCount(0)
    changeLootActions(527)
    await lootPanel.getByRole('button', {name: /^Rusty Dagger/}).click()
    npcLoot.busy = true
    await refreshLoot.click()
    await expect(lootPanel).toContainText('Busy')
    await expect(quantity).toHaveCount(0)
    await expect(lootPanel.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0)

    expect(edits.map(e => `${e.kind}:${e.op}`)).toEqual([
      '0:update_item',
      '0:move_item',
      '0:update_item',
      '0:set_item',
      '1:update',
      '1:add',
      '1:remove',
    ])
    expect(errors).toEqual([])
  } finally {
    await page.close()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
