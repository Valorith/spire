<template>
  <div class="sage-container">
    <div ref="sage-root" class="sage-root"></div>
    <sage-item-tooltip ref="itemTooltip"/>
    <div v-if="!startupUiVisible" class="sage-loading-overlay">
      <div v-if="loadError" class="sage-loading-window" role="alert">
        {{ loadError }}
        <a class="sage-retry" :href="retryHref">Retry</a>
        <router-link class="sage-retry" to="/">Spire home</router-link>
      </div>
      <div v-else class="sage-loading-window">
        <div class="sage-loading-label"><p>{{ startupStage }}</p></div>
        <div class="sage-gauge" role="progressbar" :aria-label="startupStage"></div>
      </div>
    </div>
  </div>
</template>

<script>
import { AppEnv } from "@/app/env/app-env";
import { getSageLiveAccess } from "@/app/user/server-admin-access";
import { createLiveSession } from "./live-session";
import * as SpireApiTypes from "@/app/api";
import { TrapApi } from "@/app/api/api/trap-api";
import { SpireApi } from "../../app/api/spire-api";
import { SpireQueryBuilder } from "@/app/api/spire-query-builder";
import { Navbar } from "../../app/navbar";
import { Zones } from "../../app/zones";
import { Spawn } from "../../app/spawn";
import { Npcs } from "../../app/npcs";
import { Grid } from "../../app/grid";
import { createEqSageLoader, isEditorAssetLoadError, isLoopbackSageHost, releaseEqSageEmbed } from "./eqsage-loader";
import SageItemTooltip from "./SageItemTooltip.vue";

export default {
  components: { SageItemTooltip },
  data() {
    return {
      loadError: "",
      retryHref: "",
      mountAttempt: 0,
      tornDown: false,
      unmount: null,
      canLeaveEditor: null,
      startupStage: "Opening Game Editor",
      startupUiVisible: false,
      startupTimeout: null,
    }
  },

  async beforeRouteLeave(to, from, next) {
    // A history change inside Spire does not fire the browser's beforeunload.
    let allowed = true
    try {
      if (this.canLeaveEditor) {
        allowed = await this.canLeaveEditor()
      }
    } catch (error) {
      console.error("Failed to finish Sage edits", error)
      allowed = false
    }
    next(allowed ? undefined : false)
  },

  beforeDestroy() {
    this.tornDown = true
    this.mountAttempt += 1
    if (this.startupTimeout) {
      window.clearTimeout(this.startupTimeout)
      this.startupTimeout = null
    }
    this.teardownSage()
    releaseEqSageEmbed()
  },

  methods: {
    getSpireBridge(liveAccess, liveSession) {
      // A zone ID is only meaningful on the active game server. Give this
      // mount its own catalog, including the lookup tables used by 3D edits.
      class EditorZones extends Zones {
        static zones = []
        static zonesByShortName = Object.create(null)
        static zonesById = Object.create(null)
      }
      return {
        // Let beforeRouteLeave finish or cancel outstanding editor work.
        // The callback form also permits the user to decline leaving.
        goHome: () => this.$router.push("/", () => {}),
        previewItem: (anchor, item) => this.$refs.itemTooltip?.show(anchor, item),
        dismissItemPreview: (anchor) => this.$refs.itemTooltip?.dismiss(anchor),
        registerRouteLeaveGuard: (guard) => {
          this.canLeaveEditor = guard
          return () => {
            if (this.canLeaveEditor === guard) this.canLeaveEditor = null
          }
        },
        mayViewLivePositions: () => liveAccess.view && liveSession.isCurrent(),
        mayManageLiveEntities: () => liveAccess.manage && liveSession.isCurrent(),
        mayReadZoneData: resource => liveSession.isCurrent() &&
          (!liveAccess.readPrefixes || liveAccess.readPrefixes.includes(resource)),
        liveApi: liveSession,
        signIn: liveSession.signIn,
        SpireApi,
        SpireApiTypes: { ...SpireApiTypes, TrapApi },
        SpireQueryBuilder,
        Grid,
        Zones: EditorZones,
        Spawn,
        Npcs,
      }
    },

    teardownSage() {
      if (this.unmount) {
        this.unmount()
        this.unmount = null
      }
      Navbar.expand()
    },

    handleSageStage(state) {
      if (this.tornDown || !state) {
        return
      }

      if (state.uiVisible) {
        this.startupUiVisible = true
        if (this.startupTimeout) {
          window.clearTimeout(this.startupTimeout)
          this.startupTimeout = null
        }
      }
    },
  },

  async mounted() {
    const mountAttempt = ++this.mountAttempt
    const isCurrent = () => !this.tornDown && mountAttempt === this.mountAttempt
    Navbar.collapse()
    this.startupUiVisible = false
    this.startupTimeout = window.setTimeout(() => {
      if (!this.tornDown && !this.startupUiVisible && !this.loadError) {
        this.startupStage = "Still opening Game Editor…"
      }
    }, 8000)

    try {
      // Wait for the shared startup read before selecting a file source and
      // capturing the session. A failed read must leave only the browser picker.
      if (typeof AppEnv.getEnv() === "undefined") {
        await AppEnv.waitForStartup()
        if (!isCurrent()) return
      }
      if (AppEnv.isSpireInitialized() === false) {
        AppEnv.routeCheckSpireInitialized(this.$route, this.$router)
        return
      }
      const liveSession = createLiveSession()
      const container = this.$refs["sage-root"]
      if (!(container instanceof HTMLElement)) {
        return
      }

      const load = createEqSageLoader(isCurrent)
      const access = getSageLiveAccess(isLoopbackSageHost())
      const mount = async (fresh) => {
        const [loaded, liveAccess] = await Promise.all([load(fresh), access])
        if (!isCurrent() || !loaded) return
        const { embed, markReady } = loaded
        this.unmount = () => embed.unmountSpireZoneEditor(container)
        await embed.mountSpireZoneEditor(container, {
          spireBridge: this.getSpireBridge(liveAccess, liveSession),
          onStageChange: this.handleSageStage,
        })
        if (isCurrent()) markReady()
        else embed.unmountSpireZoneEditor(container)
      }
      try {
        await mount(false)
      } catch (error) {
        // A deploy can retire either the entry's imports or a chunk requested
        // during mount. Recover once before the editor has become interactive.
        if (!isCurrent()) return
        if (this.startupUiVisible || !isEditorAssetLoadError(error)) throw error
        this.unmount?.()
        this.unmount = null
        await mount(true)
      }
    } catch (error) {
      if (!isCurrent()) {
        return
      }
      console.error("Failed to mount EQ Sage embed", error)
      const retry = new URL(window.location.href)
      retry.searchParams.set("sageCacheBust", Date.now().toString(36))
      this.retryHref = retry.href
      this.loadError = "Unable to load Game Editor."
      this.startupUiVisible = false
      Navbar.expand()
    }
  },
}
</script>

<style src="../../../eqsage-embed/src/components/spire/sage-loading.css"></style>
<style>
.sage-container {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  min-height: 100vh;
  margin: 0;
  overflow: hidden;
  transform: none !important;
  zoom: 1 !important;
  z-index: 2000;
  background: #000;
}

.sage-root {
  width: 100%;
  height: 100%;
  min-height: 100vh;
  overflow: hidden;
  transform: none !important;
  zoom: 1 !important;
}

.sage-root > * {
  width: 100vw !important;
  height: 100vh !important;
  min-width: 100vw !important;
  min-height: 100vh !important;
}

html.sage-fullscreen-route,
body.sage-fullscreen-route {
  width: 100vw !important;
  height: 100vh !important;
  margin: 0 !important;
  overflow: hidden !important;
  transform: none !important;
  zoom: 1 !important;
}

body.sage-fullscreen-route .main-content,
body.sage-fullscreen-route .main-content > .content-area,
body.sage-fullscreen-route .main-content > .content-area > .panel-body,
body.sage-fullscreen-route .main-content > .content-area > .panel-body > .panel,
body.sage-fullscreen-route .main-content > .content-area > .panel-body > .panel > .row,
body.sage-fullscreen-route .main-content > .content-area > .panel-body > .panel > .row > .col-12,
body.sage-fullscreen-route #app,
body.sage-fullscreen-route #app > div {
  width: 100vw !important;
  max-width: none !important;
  height: 100vh !important;
  min-height: 100vh !important;
  margin: 0 !important;
  padding: 0 !important;
  overflow: hidden !important;
  transform: none !important;
  zoom: 1 !important;
}

body.sage-fullscreen-route .dashboard-footer,
body.sage-fullscreen-route footer,
body.sage-fullscreen-route .btn-to-top {
  display: none !important;
}

.sage-retry {
  display: block;
  margin-top: 12px;
  color: #ffe194;
  text-decoration: underline;
}
</style>
