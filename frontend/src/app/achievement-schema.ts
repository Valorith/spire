import Vue from 'vue'
import { SpireApi } from '@/app/api/spire-api'

type Editor = 'content' | 'character'
interface Schema {
  ready: boolean;
  content: { ready: boolean };
  character: { ready: boolean };
}

export const achievementAccess = Vue.observable({ content: false, character: false })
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
    canReadContent = content
    canReadCharacter = character
    probes = new Map()
    achievementAccess.content = false
    achievementAccess.character = false
  }
  if (!content && !character) return
  // Never block navigation or require an achievement patch to use Spire.
  loadAchievementSchema(character ? 'character' : 'content').catch(() => {})
}

export function loadAchievementSchema (editor: Editor, refresh = false): Promise<Schema> {
  const cached = probes.get(editor)
  if (!refresh && cached && cached.expires > Date.now()) return cached.result
  const endpoint = editor === 'character' ? 'character-achievement-editor' : 'achievement-editor'
  const result = SpireApi.v1().get('/' + endpoint + '/schema', {
    params: refresh ? { refresh: 1 } : {}, timeout: 10000
  }).then(({ data }) => {
    // Ignore a late response after a connection switch or a newer recheck.
    if (probes.get(editor)?.result !== result) throw new Error('The active connection changed.')
    const schema: Schema = data && data.data ? data.data : data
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
