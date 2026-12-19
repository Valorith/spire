<template>
  <div></div>
</template>

<script>
import UserContext from '@/app/user/UserContext'
import {SpireApi} from "@/app/api/spire-api";
export default {
  name: 'AuthCallback',
  mounted() {
    // The fragment is local to the popup. Still accept a callback from an
    // older server during a rolling upgrade, then clear the address bar.
    const jwt = new URLSearchParams(this.$route.hash.slice(1)).get("jwt") || this.$route.query.jwt
    window.history.replaceState(null, "", window.location.pathname)
    if (typeof jwt !== "string" || !jwt) return
    UserContext.reset()
    UserContext.storeAccessToken(jwt)
    SpireApi.reloadAxios()
    window.close()
  }
}
</script>
