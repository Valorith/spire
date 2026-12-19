<template>
  <div class="sage-container">
    <div ref="sage-root" class="sage-root"></div>
    <sage-item-tooltip ref="itemTooltip"/>
    <div v-if="showStartupOverlay" class="sage-startup-overlay">
      <div class="sage-startup-card">
        <div class="sage-startup-title">Preparing Sage</div>
        <div class="sage-startup-stage">{{ startupStage }}</div>
        <div v-if="startupDetail" class="sage-startup-detail">
          {{ startupDetail }}
        </div>
      </div>
    </div>
    <div v-if="loadError" class="sage-error">
      {{ loadError }}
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
import { isLoopbackSageHost, loadEqSageEmbed, releaseEqSageEmbed } from "./eqsage-loader";
import SageItemTooltip from "./SageItemTooltip.vue";

export default {
  components: { SageItemTooltip },
  data() {
    return {
      loadError: "",
      mountAttempt: 0,
      tornDown: false,
      unmount: null,
      canLeaveEditor: null,
      startupStage: "Loading EQ Sage shell...",
      startupDetail: "",
      startupUiVisible: false,
      startupTimeout: null,
    }
  },

  computed: {
    showStartupOverlay() {
      return !this.loadError && !this.startupUiVisible
    },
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
      return {
        previewItem: (anchor, item) => this.$refs.itemTooltip?.show(anchor, item),
        dismissItemPreview: (anchor) => this.$refs.itemTooltip?.dismiss(anchor),
        registerRouteLeaveGuard: (guard) => {
          this.canLeaveEditor = guard
          return () => {
            if (this.canLeaveEditor === guard) this.canLeaveEditor = null
          }
        },
        mayViewLivePositions: () => liveAccess.view && liveSession.isCurrent(),
        mayManageLiveEntities: () => liveAccess.manage,
        liveApi: liveSession,
        signIn: liveSession.signIn,
        SpireApi,
        SpireApiTypes: { ...SpireApiTypes, TrapApi },
        SpireQueryBuilder,
        Grid,
        Zones,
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

      const stageLabels = {
        "embed:mount": "Starting EQ Sage...",
        "embed:config": "Loading Sage configuration...",
        "embed:loading": "Loading EQ Sage shell...",
        "embed:imports": "Loading EQ Sage modules...",
        "embed:render": "Rendering EQ Sage...",
        "embed:painted": "Waiting for startup UI...",
        "embed:mounted": "EQ Sage mounted.",
        "boot:blank": "Waiting for startup UI...",
        "boot:status-dialog": "Waiting for EverQuest directory access",
        "boot:zone-dialog": "Waiting for zone selection",
        "boot:controller-loading": "Loading viewer controller",
        "boot:zone-active": "Launching zone editor",
      }

      this.startupStage = stageLabels[state.stage] || state.detail || this.startupStage
      this.startupDetail = state.detail || ""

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
    this.startupStage = "Loading EQ Sage shell..."
    this.startupDetail = "Fetching embed bundle and startup state."
    this.startupUiVisible = false
    this.startupTimeout = window.setTimeout(() => {
      if (!this.tornDown && !this.startupUiVisible && !this.loadError) {
        this.startupStage = "Sage startup is taking longer than expected"
        this.startupDetail = "Waiting for the startup UI to become interactive."
      }
    }, 8000)

    try {
      this.startupStage = "Loading Sage loader..."
      this.startupDetail = "Resolving the embedded zone editor module."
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
      const [embed, liveAccess] = await Promise.all([
        loadEqSageEmbed(isCurrent),
        getSageLiveAccess(isLoopbackSageHost()),
      ])
      if (!isCurrent() || !embed) {
        return
      }
      const { mountSpireZoneEditor, unmountSpireZoneEditor } = embed

      const container = this.$refs["sage-root"]
      if (!(container instanceof HTMLElement)) {
        return
      }

      this.startupStage = "Mounting EQ Sage..."
      this.startupDetail = "Creating the embedded zone editor shell."
      this.unmount = () => unmountSpireZoneEditor(container)
      await mountSpireZoneEditor(container, {
        spireBridge: this.getSpireBridge(liveAccess, liveSession),
        onStageChange: this.handleSageStage,
      })
      if (!isCurrent()) {
        unmountSpireZoneEditor(container)
      }
    } catch (error) {
      if (!isCurrent()) {
        return
      }
      console.error("Failed to mount EQ Sage embed", error)
      this.loadError = "Unable to load the EQ Sage zone editor bundle."
      this.startupUiVisible = false
      this.startupStage = "Failed to load EQ Sage"
      this.startupDetail = error?.message || "The embedded zone editor failed to initialize."
      Navbar.expand()
    }
  },
}
</script>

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

.sage-startup-overlay {
  position: fixed;
  inset: 0;
  z-index: 2500;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  padding: 24px;
}

.sage-startup-card {
  min-width: 320px;
  max-width: 520px;
  padding: 24px;
  border: 1px solid rgba(221, 208, 160, 0.7);
  border-radius: 6px;
  background: linear-gradient(180deg, rgba(17, 24, 34, 0.98), rgba(9, 13, 19, 0.98));
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55);
  color: #e8dcc0;
  text-align: center;
}

.sage-startup-title {
  font-size: 24px;
  margin-bottom: 8px;
}

.sage-startup-stage {
  font-size: 16px;
}

.sage-startup-detail {
  margin-top: 12px;
  font-size: 14px;
  color: rgba(232, 220, 192, 0.78);
}

.sage-error {
  color: #f8d7da;
  background: rgba(55, 10, 10, 0.9);
  border: 1px solid rgba(248, 215, 218, 0.4);
  margin: 24px;
  padding: 16px;
}
</style>
