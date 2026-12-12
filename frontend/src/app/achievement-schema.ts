import Vue from 'vue'
import { SpireApi } from '@/app/api/spire-api'

type Editor = 'content' | 'character'
interface Schema {
  connection_id: number;
  ready: boolean;
  content: { ready: boolean };
  character: { ready: boolean };
}

export const achievementAccess = Vue.observable({ content: false, character: false })
let connectionID: number | null = null
let scope = ''
let canReadContent = false
let canReadCharacter = false
let probes = new Map<Editor, { expires: number; result: Promise<Schema> }>()

// The two endpoints have separate grants. A character probe also checks
// content, so the sidebar needs at most one request per connection.
export function setAchievementConnection (id: number | null, content: boolean, character: boolean) {
  const next = id === null ? '' : [id, content, character].join('/')
  if (next !== scope) {
    scope = next
    connectionID = id
    canReadContent = content
    canReadCharacter = character
    probes = new Map()
    achievementAccess.content = false
    achievementAccess.character = false
  }
  if (!content && !character) return
  // Never block navigation or require an achievement patch to use Spire.
  const current = probes
  loadAchievementSchema(character ? 'character' : 'content').catch(() => {
    if (current === probes && character && content) {
      loadAchievementSchema('content').catch(() => {})
    }
  })
}

// Only the admin landing redirect for a character-only user needs to
// wait for a schema result. Unrelated routes must never wait on discovery.
export async function waitForCharacterSchema () {
  const probe = probes.get('character')
  if (probe) await probe.result.catch(() => {})
}

// Use a private Spire client so the connection header cannot leak to
// unrelated requests or be replaced by a different editor.
export function achievementApi (schema: Schema) {
  if (!schema || !Number.isSafeInteger(schema.connection_id) ||
    (connectionID !== null && connectionID !== schema.connection_id)) {
    throw new Error('Server connection changed. Switch back to the original connection before continuing.')
  }
  const api = SpireApi.newAxiosWithConfig()
  api.defaults.headers.common['X-Spire-Connection-ID'] = String(schema.connection_id)
  return api
}

export function loadAchievementSchema (editor: Editor, refresh = false): Promise<Schema> {
  const cached = probes.get(editor)
  if (!refresh && cached && cached.expires > Date.now()) return cached.result
  const endpoint = editor === 'character' ? 'character-achievement-editor' : 'achievement-editor'
  const result = SpireApi.v1().get('/' + endpoint + '/schema', {
    headers: connectionID === null ? {} : { 'X-Spire-Connection-ID': String(connectionID) },
    params: refresh ? { refresh: 1 } : {}, timeout: 10000
  }).then(({ data }) => {
    // Ignore a late response after a connection switch or a newer recheck.
    if (probes.get(editor)?.result !== result) throw new Error('The active connection changed.')
    const schema: Schema = data && data.data ? data.data : data
    if (schema && connectionID !== null && schema.connection_id !== connectionID) {
      throw new Error('The active connection changed.')
    }
    const contentReady = Boolean(schema && schema.content && schema.content.ready === true)
    achievementAccess.content = canReadContent && contentReady && (editor === 'character' || schema.ready === true)
    if (editor === 'character') {
      achievementAccess.character = canReadCharacter && contentReady && schema.ready === true && schema.character?.ready === true
    }
    return schema
  }).catch(error => {
    if (probes.get(editor)?.result === result) {
      probes.delete(editor)
      if (editor === 'character') achievementAccess.character = false
      else achievementAccess.content = false
    }
    throw error
  })
  probes.set(editor, { expires: Date.now() + 30000, result })
  return result
}
