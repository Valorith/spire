import { SpireApi } from '@/app/api/spire-api'
import UserContext from '@/app/user/UserContext'
import { ROUTE } from '@/routes'

// A stream, its renewals and its GM requests must use the same sign-in.
// Switching accounts requires reopening Sage and checking grants again.
export function createLiveSession () {
  const token = UserContext.getAccessToken()
  const config = SpireApi.getAxiosConfig()
  const client = SpireApi.newAxiosWithConfig({ redirectOnUnauthorized: false })
  const isCurrent = () => token === UserContext.getAccessToken()
  return {
    isCurrent,
    getAxiosConfig: () => config,
    v1: () => client,
    signIn () {
      if (!isCurrent()) {
        window.location.reload()
        return
      }
      UserContext.deleteAccessToken()
      UserContext.reset()
      SpireApi.reloadAxios()
      window.location.href = ROUTE.LOGIN
    },
  }
}
