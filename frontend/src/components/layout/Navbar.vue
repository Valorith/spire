<template>
  <nav
    class="navbar navbar-vertical fade-in fixed-left navbar-expand-md navbar-dark navbar-vibrant"
    style="overflow-y: overlay"
    id="sidebar"
    @click.self="expandNavbar()"
    v-if="!hideNavbar && !isSageRoute"
  >
    <div
      style="position: inherit; top: 50%; left: 10px; display: none"
      @click="expandNavbar()"
      id="collapse-nav-chevron"
    >
      <i
        class="fa fa-chevron-right navbar-chevron"
        style="font-size: 40px; color: white; position: relative;"
      ></i>
    </div>

    <div class="container-fluid navbar-contents">

      <!-- Toggler -->
      <button
        class="navbar-toggler" type="button" data-toggle="collapse" data-target="#sidebarCollapse"
        aria-controls="sidebarCollapse" aria-expanded="false"
        :aria-label="supportPending > 0 ? 'Toggle navigation, ' + supportPendingLabel : 'Toggle navigation'"
      >
        <span class="navbar-toggler-icon"></span>
        <!-- On a phone the menu is closed: the Player Support count still shows on its button. -->
        <span v-if="supportPending > 0" class="navbar-toggler-count" aria-hidden="true">{{ supportPending > 99 ? '99+' : supportPending }}</span>
      </button>

      <router-link
        class="spire-brand-link ml-3 mt-3"
        data-testid="spire-brand"
        to="/"
        :aria-label="spireBrandLabel"
      >
        <h1 class="spire-brand-title text-center eq-header small-mobile">
          <span class="spire-logo-mark" data-testid="spire-logo-mark">
            Spire
            <span
              v-if="showBetaRelease"
              class="spire-beta-stamp"
              data-testid="spire-beta-stamp"
              aria-label="Beta release"
            >Beta</span>
          </span>
          <span
            data-testid="spire-logo-version"
            style="font-size: 12px; color: #e8c56d; opacity: 0.6; vertical-align: super; margin-left: 4px;"
          >v2.5</span>
          <!--          <h3 class="text-center eq-header small-mobile d-inline" style="font-size: 40px">-->
          <!--            [Admin]-->
          <!--          </h3>-->
        </h1>
      </router-link>

      <div class="navbar-user d-md-none">
        <div class="dropdown">
          <a
            href="#" id="sidebarIcon" class="dropdown-toggle" role="button" data-toggle="dropdown" aria-haspopup="true"
            aria-expanded="false"
          >
            <div :class="'avatar avatar-sm ' + (isUserLoggedIn() ? 'avatar-online' : '')">
              <img
                :src="getUserAvatar()"
                class="avatar-img rounded-circle" alt="..."
              >
            </div>
          </a>
          <navbar-dropdown-menu menu-right="1"/>
        </div>
      </div>

      <div class="collapse navbar-collapse" id="sidebarCollapse">
        <div v-if="isAppLocal() && canAccessServerAdmin()">
          <h6 class="navbar-heading mt-3">
            Admin
          </h6>

          <ul class="navbar-nav mb-md-3">
            <li class="nav-item" v-if="!isInAdmin()">
              <router-link class="nav-link" :to="ROUTE.ADMIN_ROOT" exact>
                <i class="ra ra-eye-shield mr-1"></i> Server Admin
              </router-link>
            </li>

            <template v-if="isInAdmin()">
              <nav-section-component
                v-for="nav in permittedAdminNavs"
                :key="nav.label"
                :config="nav"
              />
            </template>

          </ul>

          <h6 class="navbar-heading" v-if="isInAdmin()">
            Content Tools
          </h6>

          <ul class="navbar-nav mb-md-3" v-if="isInAdmin()">
            <li class="nav-item" >
              <router-link class="nav-link" :to="ROUTE.HOME" exact>
                <i class="ra ra-relic-blade mr-1"></i> Editing Tools Home
              </router-link>
            </li>
          </ul>
        </div>

        <div v-if="!isInAdmin()">
          <h6 class="navbar-heading">
            Content Tools
          </h6>

          <ul class="navbar-nav mb-md-3">
            <nav-section-component :config="botNav"/>
            <nav-section-component :config="calculatorNav"/>

            <li class="nav-item">
              <router-link class="nav-link" to="/client-files">
                <i class="ra ra-cycle mr-1"></i> Client File
              </router-link>
            </li>

            <nav-section-component :config="itemNav"/>

            <nav-section-component :config="npcNav"/>

            <nav-section-component :config="permittedWorldDataNav"/>

            <li class="nav-item">
              <router-link class="nav-link " to="/quest-api-explorer">
                <i class="ra ra-compass mr-1"></i> Quest API Explorer
              </router-link>
            </li>

            <li class="nav-item">
              <router-link class="nav-link" :to="ROUTE.GAME_EDITOR">
                <i class="ra ra-crystal-ball mr-1" aria-hidden="true"></i> Game Editor
              </router-link>
            </li>

            <nav-section-component :config="spellsAbilitiesNav"/>
            <nav-section-component :config="viewerNav"/>

          </ul>

          <!-- Heading -->
          <h6 class="navbar-heading">
            Spire Docs
          </h6>

          <!-- Navigation -->
          <ul class="navbar-nav mb-md-3">

            <nav-section-component :config="spireApiNav"/>

            <!-- Components -->
            <li class="nav-item">
              <a
                :class="'nav-link collapse ' + (hasRoute('components') ? 'active' : 'collapsed')"
                href="#sidebarComponents" data-toggle="collapse" role="button"
                aria-expanded="false" aria-controls="sidebarComponents"
              >
                <i class="ra ra-burst-blob mr-1"></i> Components
              </a>
              <div :class="'collapse ' + (hasRoute('components') ? 'show' : '')" id="sidebarComponents">
                <ul class="nav nav-sm flex-column">
                  <li v-for="nav in componentNavs" :key="nav.to">
                    <router-link class="nav-link" :to="nav.to">{{ nav.title }}</router-link>
                  </li>
                </ul>
              </div>
            </li>

          </ul>
        </div>

        <h6 class="navbar-heading" v-if="appVersion">
          Version ({{ appEnv }}) {{ appVersion }}
        </h6>

        <ul class="navbar-nav mb-md-3">
          <li class="nav-item" v-if="hasUpdate">
            <a
              id="spire-update-available"
              href="#"
              style="color: yellow"
              class="nav-link pulsate-highlight-white"
              data-toggle="modal"
              @click="checkForSpireUpdate()"
            >
              <i class="fe fe-check-circle mr-2"></i>
              Spire {{ offeredUpdateType }} Update Available
            </a>
            <b-tooltip
              target="spire-update-available"
              triggers="hover focus"
              placement="right"
              variant="dark"
            >
              Spire v{{ latestAppVersion }} ({{ offeredUpdateType }}) is available on the {{ updateChannelLabel }} channel
            </b-tooltip>
          </li>
          <li class="nav-item" v-if="!hasUpdate">
            <a href="#" class="nav-link" data-toggle="modal" @click="checkForSpireUpdate()">
              <i class="fe fe-check-circle mr-2"></i>
              Spire Update Check ({{ updateChannelLabel }})
            </a>
          </li>
          <li class="nav-item">
            <a href="#" class="nav-link" data-toggle="modal" @click="openSearch()">
              <i class="fe fe-search mr-2"></i>
              Nav Search (Ctrl + K)
            </a>
          </li>
        </ul>

        <!-- Push content down -->
        <div class="mt-auto"></div>

        <a
          class="sidebar-feedback"
          href="https://github.com/Valorith/spire/issues/new"
          target="_blank"
          rel="noopener noreferrer"
          title="Share feedback on GitHub (opens in a new tab)"
        >
          <i class="fe fe-message-square" aria-hidden="true"></i>
          <span>Feedback</span>
          <i class="fe fe-external-link sidebar-feedback-external" aria-hidden="true"></i>
          <span class="sr-only">on GitHub (opens in a new tab)</span>
        </a>

        <!-- User (md) -->
        <div class="navbar-user d-none d-md-flex" id="sidebarUser">
          <navbar-user-settings-cog/>

          <!-- Dropup -->
          <div class="dropup">

            <!-- Toggle -->
            <a
              href="#" id="sidebarIconCopy" class="dropdown-toggle" role="button" data-toggle="dropdown"
              aria-haspopup="true" aria-expanded="false"
            >
              <div class="avatar avatar-sm avatar-online">
                <img
                  :src="getUserAvatar()"
                  class="avatar-img rounded-circle" alt="..."
                >
              </div>
            </a>

            <!-- Menu -->
            <navbar-dropdown-menu/>

          </div>

          <!-- Icon -->
          <a
            href="javascript:void(0)"
            class="navbar-user-link"
            @click="collapseNavbar"
          >
              <span class="icon">
                <i class="fe fe-menu"></i>
              </span>
          </a>

        </div>

        <!-- Active Database Connection Status -->
        <db-connection-status-pill :app-version="appVersion"/>

      </div> <!-- / .navbar-collapse -->
    </div>
  </nav>
</template>

<script>

import {App}                  from "@/constants/app";
import NavbarDropdownMenu     from "@/components/layout/NavbarDropdownMenu";
import NavbarUserSettingsCog  from "@/components/layout/NavbarUserSettingsCog";
import UserContext            from "@/app/user/UserContext";
import {canAccessServerAdmin, canAccessAdminRoute, refreshServerAdminAccess, resolveServerAdminLandingRoute, serverAdminAccess, serverAdminLandingRoute} from "@/app/user/server-admin-access";
import {achievementAccess, setAchievementConnection} from "@/app/achievement-schema";
import NavSectionComponent    from "@/components/layout/NavSectionComponent";
import {isGameEditorPath, ROUTE} from "@/routes";
import {EventBus}             from "@/app/event-bus/event-bus";
import {AppEnv}               from "@/app/env/app-env";
import {Navbar}               from "@/app/navbar";
import DbConnectionStatusPill from "@/components/DbConnectionStatusPill";
import {SpireApi}             from "@/app/api/spire-api";
import {LocalSettings}        from "@/app/local-settings/localsettings";
import semver                 from "semver";

export default {
  computed: {
    supportPendingLabel () {
      return this.supportPending === 1 ? '1 petition pending GM action' : this.supportPending + ' petitions pending GM action'
    },
    permittedWorldDataNav() {
      const navs = this.worldDataNav.navs.filter(nav => nav.to !== ROUTE.ACHIEVEMENTS || achievementAccess.content)
      return { ...this.worldDataNav, navs }
    },
    permittedAdminNavs() {
      return this.adminNavs.map(nav => {
        if (nav.to === ROUTE.ADMIN_ROOT) {
          const to = serverAdminLandingRoute()
          return to ? { ...nav, to } : null
        }
        if (nav.to === ROUTE.ADMIN_PLAYER_SUPPORT && canAccessAdminRoute(nav.to)) {
          return { ...nav, badge: this.supportPending, badgeLabel: this.supportPendingLabel }
        }
        if (nav.to) return canAccessAdminRoute(nav.to) ? nav : null
        const navs = nav.navs.filter(child => canAccessAdminRoute(child.to) &&
          (child.to !== ROUTE.ADMIN_CHARACTER_ACHIEVEMENTS || achievementAccess.character))
        return navs.length ? { ...nav, navs } : null
      }).filter(Boolean)
    },
    ROUTE() {
      return ROUTE
    },
    isSageRoute() {
      return isGameEditorPath(this.$route.path)
    },
    showBetaRelease() {
      return this.betaReleasePreview === null ? this.isBetaRelease : this.betaReleasePreview
    },
    spireBrandLabel() {
      if (this.betaReleasePreview !== null) {
        return this.betaReleasePreview ? "Spire home, beta release preview" : "Spire home, stable release preview"
      }
      return this.isBetaRelease ? "Spire home, beta release" : "Spire home"
    },
    hasUpdate() {
      if (!this.latestAppVersion) {
        return false
      }

      if (!this.appVersion) {
        return false
      }

      return semver.gt(this.latestAppVersion, this.appVersion)
    },
    updateChannelLabel() {
      return this.updateChannel === "beta" ? "Beta" : "Stable"
    },
    offeredUpdateType() {
      try {
        const release = JSON.parse(LocalSettings.getLatestReleasePayload() || "{}")
        return release.prerelease === true ? "Beta" : "Stable"
      } catch (e) {
        return "Stable"
      }
    }
  },
  components: { DbConnectionStatusPill, NavSectionComponent, NavbarDropdownMenu, NavbarUserSettingsCog },
  data() {
    return {
      // Petitions pending GM action, for the Player Support badge.
      supportPending: 0,
      supportPendingTimer: null,

      // state
      lastPartition: "default",

      backendBaseUrl: "",
      user: null,
      hideNavbar: false,
      appEnv: AppEnv.getEnv(),
      appVersion: AppEnv.getVersion(),
      isBetaRelease: AppEnv.isBetaRelease(),
      betaReleasePreview: null,
      updateChannel: AppEnv.getUpdateChannel(),
      latestAppVersion: LocalSettings.getLatestUpdateVersion(),
      appFeatures: AppEnv.getFeatures(),
      botNav: {
        label: "Bots",
        labelIcon: "ra ra-reactor mr-1",
        routePrefixMatches: ["bot"],
        navs: [
          {
            title: "Spells",
            to: ROUTE.BOT_SPELLS_EDIT,
            icon: "ra ra-regeneration mr-1",
            routes: ['bot-spells']
          },
        ]
      },
      itemNav: {
        label: "Items",
        labelIcon: "ra ra-relic-blade mr-1",
        routePrefixMatches: ["/items", "/item/", "/tradeskills", "/alternate-currencies"],
        navs: [
          {
            title: "Items",
            to: ROUTE.ITEMS_LIST,
            icon: "ra ra-relic-blade mr-1",
            routes: ['/items', '/item/']
          },
          {
            title: "Evolving",
            to: ROUTE.ITEMS_EVOLVING,
            icon: "fa fa-level-up mr-1",
            isNew: true,
            isAlpha: true,
            routes: ['/items/evolving']
          },
          {
            title: "Alt. Currencies",
            to: ROUTE.ALTERNATE_CURRENCIES,
            icon: "fa fa-money mr-1",
            isNew: true,
            isAlpha: true,
            routes: ['/alternate-currencies']
          },
          {
            title: "Tradeskills",
            to: ROUTE.TRADESKILLS,
            icon: "ra ra-anvil mr-1",
            isNew: true,
            isAlpha: true,
            routes: ['/tradeskills']
          },
        ]
      },
      npcNav: {
        label: "NPCs",
        labelIcon: "ra ra-dragon mr-1",
        routePrefixMatches: ["npc", "merchant", "mercen", "loot", "spawn", "faction"],
        navs: [
          {
            title: "NPC Editor",
            to: ROUTE.NPC_ROOT,
            icon: "ra ra-dragon mr-1",
            isNew: true,
            isAlpha: true,
            routes: ['npc']
          },
          {
            title: "Spawns",
            to: ROUTE.SPAWN_EDITOR,
            icon: "fa fa-map-marker mr-1",
            isNew: true,
            isAlpha: true,
            routes: ['spawns']
          },
          {
            title: "Emotes",
            to: ROUTE.NPC_EMOTES_EDIT,
            icon: "ra ra-death-skull mr-1",
            routes: ['npc-emotes']
          },
          {
            title: "Merchants",
            to: ROUTE.MERCHANTS,
            icon: "ra ra-emerald mr-1",
            routes: ['merchant', 'merchants']
          },
          {
            title: "Mercenaries",
            to: ROUTE.MERCENARIES,
            icon: "ra ra-shield mr-1",
            isNew: true,
            isAlpha: true,
            routes: ['mercenaries']
          },
          {
            title: "Spells",
            to: ROUTE.NPC_SPELLS_EDIT,
            icon: "ra ra-flame-symbol mr-1",
            routes: ['npc-spells']
          },
          // {
          {
            title: "Loot",
            to: ROUTE.LOOT,
            icon: "ra ra-gold-bar mr-1",
            isNew: true,
            isAlpha: true,
            routes: ['loot']
          },
          {
            title: "Factions",
            to: ROUTE.FACTIONS,
            icon: "ra ra-double-team mr-1",
            isNew: true,
            isAlpha: true,
            routes: ['factions']
          },
        ]
      },
      worldDataNav: {
        label: "World Data",
        labelIcon: "ra ra-compass mr-1",
        routePrefixMatches: ["/achievements", "content-flags", "data-buckets", "qglobals", "tasks", "strings-database", "titles", "zones"],
        navs: [
          {
            title: "Achievements",
            to: ROUTE.ACHIEVEMENTS,
            icon: "ra ra-trophy mr-1",
            isNew: true,
            isAlpha: true,
            routes: ["/achievements"]
          },
          {
            title: "Content Flags",
            to: ROUTE.CONTENT_FLAGS,
            icon: "fa fa-flag mr-1",
            isNew: true,
            isAlpha: true,
            routes: ['content-flags']
          },
          {
            title: "Data Buckets",
            to: ROUTE.DATA_BUCKETS,
            icon: "fa fa-database mr-1",
            isNew: true,
            isAlpha: true,
            routes: ['data-buckets']
          },
          {
            title: "QGlobals",
            to: ROUTE.QGLOBALS,
            icon: "fa fa-globe mr-1",
            isNew: true,
            isAlpha: true,
            routes: ['qglobals']
          },
          {
            title: "Tasks",
            to: ROUTE.TASKS,
            icon: "ra ra-zebra-shield mr-1",
            routes: ['tasks']
          },
          {
            title: "Strings DB",
            to: ROUTE.STRINGS_DATABASE,
            icon: "ra ra-scroll-unfurled mr-1",
            routes: ['strings-database']
          },
          {
            title: "Titles",
            to: ROUTE.TITLES,
            icon: "ra ra-crown mr-1",
            isNew: true,
            isAlpha: true,
            routes: ['titles']
          },
          {
            title: "Zones",
            to: ROUTE.ZONES,
            icon: "ra ra-wooden-sign mr-1",
            isNew: true,
            isAlpha: true,
            routes: ['zones']
          },
        ]
      },
      adminNavs: [
        { label: "Server Admin", labelIcon: "ra ra-eye-shield mr-1", to: ROUTE.ADMIN_ROOT, exact: true },
        { label: "Players Online", labelIcon: "ra ra-double-team mr-1", to: ROUTE.ADMIN_PLAYERS_ONLINE },
        { label: "Player Support", labelIcon: "fe fe-inbox mr-1", to: ROUTE.ADMIN_PLAYER_SUPPORT },
        {
          label: "Player Operations",
          labelIcon: "ra ra-player mr-1",
          routePrefixMatches: ["admin/player-operations", "admin/character-achievements", "admin/mail-parcels", "admin/inventory-keyring"],
          navs: [
            {
              title: "Characters",
              to: ROUTE.ADMIN_PLAYER_OPERATIONS + "?mode=characters",
              icon: "ra ra-player mr-1",
              isNew: true,
              isAlpha: true
            },
            {
              title: "Accounts",
              to: ROUTE.ADMIN_PLAYER_OPERATIONS + "?mode=accounts",
              icon: "fa fa-id-card mr-1",
              isNew: true,
              isAlpha: true
            },
            {
              title: "Character Achievements",
              to: ROUTE.ADMIN_CHARACTER_ACHIEVEMENTS,
              icon: "ra ra-trophy mr-1",
              isNew: true,
              isAlpha: true
            },
            {
              title: "Guilds",
              to: ROUTE.ADMIN_PLAYER_OPERATIONS + "?mode=guilds",
              icon: "ra ra-double-team mr-1",
              isNew: true,
              isAlpha: true
            },
            {
              title: "Mail & Parcels",
              to: ROUTE.ADMIN_MAIL_PARCELS,
              icon: "fa fa-envelope mr-1",
              isNew: true,
              isAlpha: true
            },
            {
              title: "Inventory & Keyring",
              to: ROUTE.ADMIN_INVENTORY_KEYRING,
              icon: "ra ra-three-keys mr-1",
              isNew: true,
              isAlpha: true
            },
          ]
        },
        { label: "Zone Servers", labelIcon: "ra ra-tower mr-1", to: ROUTE.ADMIN_ZONE_SERVERS },
        { label: "Backups", labelIcon: "fa fa-download mr-1", to: ROUTE.ADMIN_BACKUPS },
        { label: "Client Files", labelIcon: "fa fa-download mr-1", to: ROUTE.ADMIN_CLIENT_FILE_DOWNLOADS },
        {
          label: "Configuration",
          labelIcon: "fa fa-cog mr-1",
          routePrefixMatch: "admin/configuration",
          routePrefixMatches: ["admin/chat-administration"],
          navs: [
            { title: "Server Config", to: ROUTE.ADMIN_SERVER_CONFIG, icon: "fa fa-cog mr-1" },
            {
              title: "Crash Webhooks",
              to: ROUTE.ADMIN_CONFIG_DISCORD_CRASH_WEBHOOK,
              icon: "ra ra-fire mr-1"
            },
            { title: "MOTD", to: ROUTE.ADMIN_CONFIG_MOTD, icon: "ra ra-wooden-sign mr-1" },
            {
              title: "Quest Hot Reload",
              to: ROUTE.ADMIN_CONFIG_QUEST_HOT_RELOAD,
              icon: "ra ra-alien-fire mr-1"
            },
            { title: "Server Rules", to: ROUTE.ADMIN_CONFIG_SERVER_RULES, icon: "ra ra-interdiction mr-1" },
            { title: "UCS", to: ROUTE.ADMIN_SERVER_CONFIG + '?s=UCS', icon: "ra ra-speech-bubbles mr-1", exact: true },
            {
              title: "Chat",
              to: ROUTE.ADMIN_CHAT_ADMINISTRATION,
              icon: "fa fa-comments mr-1",
              isNew: true,
              isAlpha: true
            },
            {
              title: "World Server",
              to: ROUTE.ADMIN_SERVER_CONFIG + '?s=World+Server',
              icon: "ra ra-double-team mr-1",
              exact: true
            },
            {
              title: "Zone Server",
              to: ROUTE.ADMIN_SERVER_CONFIG + '?s=Zone+Server',
              icon: "ra ra-player mr-1",
              exact: true
            },
          ]
        },
        {
          label: "Database", labelIcon: "fa fa-database mr-1", routePrefixMatch: "admin/database",
          navs: [
            {
              title: "Database Config",
              to: ROUTE.ADMIN_SERVER_CONFIG + '?s=Database',
              icon: "fa fa-cog mr-1",
              exact: true
            },
            { title: "Database Backups", to: ROUTE.ADMIN_DATABASE_BACKUP, icon: "fa fa-download mr-1" },
          ]
        },
        {
          label: "Logs",
          labelIcon: "ra ra-telescope mr-1",
          routePrefixMatch: "admin/tools/player",
          navs: [
            { title: "Discord Webhooks", to: ROUTE.ADMIN_DISCORD_WEBHOOK_SETTINGS, icon: "fa fa-cog mr-1" },
            { title: "File Logs", to: ROUTE.ADMIN_FILE_LOGS, icon: "fe fe-book mr-1" },
            { title: "Log Settings", to: ROUTE.ADMIN_LOG_SETTINGS, icon: "ra ra-scroll-unfurled mr-1" },
            { title: "Player Event Settings", to: ROUTE.ADMIN_CONFIG_PLAYER_EVENT_LOGS, icon: "fa fa-cog mr-1" },
            { title: "Player Event Log Viewer", to: ROUTE.ADMIN_TOOL_PLAYER_EVENT_LOGS, icon: "ra ra-telescope mr-1" },
          ]
        },
        {
          label: "Reloading (Global)",
          labelIcon: "fa fa-refresh mr-1",
          routePrefixMatch: "admin/tools/player",
          to: ROUTE.ADMIN_RELOAD
        },
        { label: "Server Update", labelIcon: "fa fa-upload mr-1", to: ROUTE.ADMIN_SERVER_UPDATE },
        { label: "Restart Schedules", labelIcon: "fe fe-clock mr-1", to: ROUTE.ADMIN_RESTART_SCHEDULES },

      ],
      spellsAbilitiesNav: {
        label: "Spells/Abilities",
        labelIcon: "ra ra-book mr-1",
        routePrefixMatches: ["spells", "auras", "aa"],
        navs: [
          {
            title: "Spell Editor",
            to: "/spells",
            icon: "ra ra-book mr-1",
            routes: ['spells']
          },
          {
            title: "Auras",
            to: ROUTE.AURAS,
            icon: "ra ra-burning-embers mr-1",
            isNew: true,
            isAlpha: true,
            routes: ['auras']
          },
          {
            title: "AA Editor",
            to: ROUTE.AA_EDITOR,
            icon: "ra ra-book mr-1",
            isNew: true,
            isAlpha: true,
            routes: ['aa']
          },
        ]
      },
      viewerNav: {
        label: "Viewers",
        labelIcon: "ra ra-bleeding-eye mr-1",
        routePrefixMatch: "viewer",
        navs: [
          { title: "Race Viewer", to: ROUTE.RACE_VIEWER, icon: "ra ra-monster-skull mr-1" },
          { title: "Item Model Viewer", to: ROUTE.ITEM_VIEWER, icon: "ra ra-crossed-swords mr-1" },
          { title: "Item Icon Viewer", to: ROUTE.ITEM_ICON_VIEWER, icon: "ra ra-burning-eye mr-1" },
          {
            title: "Player Animations",
            to: ROUTE.PLAYER_ANIMATION_VIEWER,
            icon: "ra ra-player-dodge mr-1",
          },
          { title: "Emitter Viewer", to: ROUTE.EMITTER_VIEWER, icon: "ra ra-droplet-splash mr-1" },
          { title: "Spell Animations", to: ROUTE.SPELL_ANIMATION_VIEWER, icon: "ra ra-dragon mr-1" },
        ]
      },
      spireApiNav: {
        label: "Spire API Docs",
        labelIcon: "ra ra-book mr-1",
        routePrefixMatches: ["swagger", "model-viewer"],
        navs: [
          {
            title: "Swagger API",
            to: SpireApi.getBasePath() + '/swagger/index.html',
            icon: "ra ra-monster-skull mr-1"
          },
          {
            title: "Model Relationship Explorer",
            to: ROUTE.API_MODEL_RELATIONSHIP_EXPLORER,
            icon: "ra ra-kaleidoscope mr-1"
          },
        ]
      },
      componentNavs: [
        { title: "Facial Appearance", to: "/components#facial-appearance" },
        { title: "Progress Bars", to: "/components#progress-bars" },
        { title: "Page Headers", to: "/components#page-headers" },
        { title: "Range Visual", to: "/components#range-visual" },
        { title: "Item Preview", to: "/components#item-preview" },
        { title: "Spell Icons", to: "/components#spell-icons" },
        { title: "Spell Preview", to: "/components#spell-preview" },
        { title: "NPC Card Preview", to: "/components#npc-card-preview" },
        { title: "NPC Special Abilities", to: "/components#npc-special-abilities" },
        { title: "Table", to: "/components#table" },
        { title: "Tabs", to: "/components#tabs" },
        { title: "Form Elements", to: "/components#form-elements" },
        { title: "Windows", to: "/components#windows" }
      ],
      calculatorNav: {
        label: "Calculators",
        labelIcon: "ra ra-cog mr-1",
        routePrefixMatch: "calculator",
        navs: [
          { title: "Race Calculator", to: "/calculators#race-bitmask-calculator", icon: "ra ra-eye-monster mr-1" },
          { title: "Class Calculator", to: "/calculators#class-bitmask-calculator", icon: "ra ra-lion mr-1" },
          { title: "Deity Calculator", to: "/calculators#deity-bitmask-calculator", icon: "ra ra-venomous-snake mr-1" },
          {
            title: "Client Version Calculator",
            to: "/calculators#client-version-calculator",
            icon: "ra ra-lever mr-1"
          },
          {
            title: "Expansions Calculator",
            to: "/calculators#expansions-bitmask-calculator",
            icon: "ra ra-lever mr-1"
          },
          { title: "Augment Type Calculator", to: "/calculators#augment-type-calculator", icon: "ra ra-sapphire mr-1" },
          {
            title: "Inventory Slot Calculator",
            to: "/calculators#inventory-slot-calculator",
            icon: "ra ra-eye-shield mr-1"
          },
          { title: "Special Abilities Calculator", to: "/calculators#npc-special-abilities", icon: "ra ra-lion mr-1" },
        ]
      },


    }
  },
  created() {
    EventBus.$on("HIDE_NAVBAR", this.toggleNavbarCollapse);
    EventBus.$on("APP_ENV_LOADED", this.handleAppEnvLoaded);
    EventBus.$on("APP_BETA_RELEASE_CHANGED", this.handleBetaReleaseChanged);
    EventBus.$on("APP_BETA_RELEASE_PREVIEW_CHANGED", this.handleBetaReleasePreviewChanged);
    EventBus.$on("APP_UPDATE_CHANNEL_CHANGED", this.handleUpdateChannelChanged);
    EventBus.$on("ROUTE_CHANGE", this.handleRouteChange);
    EventBus.$on("DB_CONNECTION_CHANGE", this.handleConnectionChange);
    EventBus.$on('PLAYER_SUPPORT_PENDING', this.setSupportPending)
  },
  destroyed() {
    EventBus.$off('PLAYER_SUPPORT_PENDING', this.setSupportPending)
    clearInterval(this.supportPendingTimer)
    document.removeEventListener('visibilitychange', this.loadSupportPending)
    EventBus.$off("HIDE_NAVBAR", this.toggleNavbarCollapse);
    EventBus.$off("APP_ENV_LOADED", this.handleAppEnvLoaded);
    EventBus.$off("APP_BETA_RELEASE_CHANGED", this.handleBetaReleaseChanged);
    EventBus.$off("APP_BETA_RELEASE_PREVIEW_CHANGED", this.handleBetaReleasePreviewChanged);
    EventBus.$off("APP_UPDATE_CHANNEL_CHANGED", this.handleUpdateChannelChanged);
    EventBus.$off("ROUTE_CHANGE", this.handleRouteChange);
    EventBus.$off("DB_CONNECTION_CHANGE", this.handleConnectionChange);
  },

  async mounted() {
    this.backendBaseUrl = App.BACKEND_BASE_URL
    this.user           = await UserContext.getUser()

    // sidebar
    this.setSidebarStyle()

    this.parseNinjaKeys()

    setTimeout(() => {
      this.latestAppVersion = LocalSettings.getLatestUpdateVersion()
      this.$forceUpdate()
    }, 1000)

    // The Player Support badge: about once a minute, only while the admin
    // navigation is shown, the tab is visible and the user may see the queue.
    this.supportPendingTimer = setInterval(this.loadSupportPending, 60000)
    document.addEventListener('visibilitychange', this.loadSupportPending)
    setTimeout(this.loadSupportPending, 1500)
  },

  methods: {

    canSeeSupportPending () {
      return this.isAppLocal() && this.isInAdmin() && canAccessServerAdmin() && canAccessAdminRoute(ROUTE.ADMIN_PLAYER_SUPPORT)
    },

    // A failure only hides the badge; the navigation never waits for it.
    async loadSupportPending () {
      if (document.hidden || !this.canSeeSupportPending()) return
      try {
        const { data } = await SpireApi.v1().get('player-support/pending', { timeout: 8000 })
        this.setSupportPending(data && data.pending)
      } catch (e) {
        this.supportPending = 0
      }
    },

    // The Player Support page shares its fresher count.
    setSupportPending (count) {
      const value = Number(count)
      this.supportPending = Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
    },

    updateSpire() {
      this.$bvModal.show('app-update-modal')
    },

    openSearch() {
      const ninja = document.querySelector('ninja-keys')
      setTimeout(() => {
        ninja.open();
      }, 1)
    },

    parseNinjaNav(nav) {
      let keys = []
      for (let n of nav) {
        if (n.label && n.to) {
          let adminPanelRouteEnabled = false
          if (n.to.includes(ROUTE.ADMIN_ROOT)) {
            if (!canAccessAdminRoute(n.to)) {
              continue;
            }
            adminPanelRouteEnabled = true
          }

          keys.push({
            id: n.label,
            title: (adminPanelRouteEnabled ? '[Admin] ' : '') + n.label,
            handler: () => {
              this.$router.push(n.to).catch((e) => {
              })
            }
          })
        }

        // children
        if (n.navs) {
          for (let c of n.navs) {
            let adminPanelRouteEnabled = false
            if (c.to.includes(ROUTE.ADMIN_ROOT)) {
              if (!canAccessAdminRoute(c.to)) {
                continue;
              }
              adminPanelRouteEnabled = true
            }

            keys.push({
              id: `[${n.label}] ${c.title}`,
              title: (adminPanelRouteEnabled ? '[Admin] ' : '') + `[${n.label}] ${c.title}`,
              handler: () => {
                this.$router.push(c.to).catch((e) => {
                })
              }
            })
          }
        }
      }

      return keys
    },

    parseNinjaKeys() {
      let keys = []

      let navs = [
        this.permittedAdminNavs,
        [this.botNav],
        [this.itemNav],
        [this.npcNav],
        [this.permittedWorldDataNav],
        [this.viewerNav],
        [this.spireApiNav],
        [this.componentNavs],
        [this.calculatorNav],
      ]

      for (let n of navs) {
        keys = keys.concat(this.parseNinjaNav(n))
      }

      let manualRoutes = [
        { name: "Coffee", route: ROUTE.COFFEE },
        { name: "Spire Changelog Editor", route: ROUTE.SPIRE_CHANGELOG, keywords: "change log changelog release notes" },
        { name: "Spells", route: ROUTE.SPELLS_LIST },
        { name: "[Quest API] Explorer", route: ROUTE.QUEST_API_EXPLORER },
        { name: "[Quest API] Explorer (Perl)", route: `${ROUTE.QUEST_API_EXPLORER}?lang=perl` },
        { name: "[Quest API] Explorer (Lua)", route: `${ROUTE.QUEST_API_EXPLORER}?lang=lua` },
      ]

      for (let m of manualRoutes) {
        keys.push({
          id: m.name, title: m.name, keywords: m.keywords, handler: () => {
            this.$router.push(m.route).catch((e) => {
            })
          }
        })
      }

      keys = keys.sort((a, b) => {
        return a.title.localeCompare(b.title);
      });


      const ninja = document.querySelector('ninja-keys')
      if (ninja) ninja.data = keys
    },

    isInAdmin() {
      return this.$route.matched.some(route => route.path === ROUTE.ADMIN_ROOT)
    },

    getPartitionName() {
      if (this.isInAdmin()) {
        return "admin"
      }

      return "default"
    },

    isAppLocal() {
      return AppEnv.isAppLocal()
    },

    isUserAdmin() {
      return this.user && this.user.is_admin
    },

    canAccessServerAdmin() {
      return canAccessServerAdmin()
    },

    isLocalHost() {
      const h = window.location.hostname;
      return h === 'localhost' || h === '127.0.0.1' || h.startsWith('192.168.') || h.startsWith('10.');
    },

    isAuthEnabled() {
      return AppEnv.isLocalAuthEnabled() || AppEnv.isGithubAuthEnabled()
    },

    isUserLoggedIn() {
      return this.user && this.user.avatar && this.user.avatar.length > 0
    },

    getUserAvatar() {
      if (this.user && this.user.avatar && this.user.avatar.length > 0) {
        return this.user.avatar
      }

      return require('@/assets/img/spire.png')
    },

    setSidebarStyle() {
      setTimeout(() => {
        if (this.lastPartition !== this.getPartitionName()) {
          const sidebar = document.getElementById("sidebar")

          if (sidebar) {
            // remove all classes
            sidebar.classList.remove("sidebar-admin")
            sidebar.classList.remove("sidebar-normal")

            // trigger reset class
            // this tricks color animation to bring opacity down before transitioning back
            // up with the other sidebar classes
            sidebar.classList.add("sidebar-reset")

            setTimeout(() => {
              if (this.isInAdmin()) {
                sidebar.classList.remove("sidebar-reset")
                sidebar.classList.add("sidebar-admin")
              } else {
                sidebar.classList.remove("sidebar-reset")
                sidebar.classList.add("sidebar-normal")
              }
            }, 300)
          }

          this.lastPartition = this.getPartitionName()
        }
      }, 10)
    },

    handleRouteChange() {
      this.setSidebarStyle()
    },
    async handleConnectionChange() {
      // Stop displaying the previous connection's tools while the new ACL loads.
      serverAdminAccess.grants = null
      setAchievementConnection(null, false, false)
      await refreshServerAdminAccess()
      if (this.isInAdmin() && !canAccessAdminRoute(this.$route.path)) {
        this.$router.replace(await resolveServerAdminLandingRoute() || '/').catch(() => {})
      }
    },
    handleAppEnvLoaded() {
      this.appEnv      = AppEnv.getEnv();
      this.appVersion  = AppEnv.getVersion();
      this.isBetaRelease = AppEnv.isBetaRelease();
      this.updateChannel = AppEnv.getUpdateChannel();
      this.appFeatures = AppEnv.getFeatures();
      this.parseNinjaKeys();
    },
    handleBetaReleaseChanged(isBetaRelease) {
      this.isBetaRelease = isBetaRelease === true;
      this.betaReleasePreview = null;
    },
    handleBetaReleasePreviewChanged(isBetaRelease) {
      this.betaReleasePreview = typeof isBetaRelease === "boolean" ? isBetaRelease : null;
    },
    expandNavbar() {
      Navbar.expand()
    },
    collapseNavbar() {
      Navbar.collapse()
    },
    toggleNavbarCollapse() {
      Navbar.toggleCollapse()
    },
    hideNavBar() {
      this.hideNavbar = !this.hideNavbar
    },
    hasRoute: function (partial) {
      return (this.$route.path.indexOf(partial) > -1)
    },
    hideNavbarAfterClick() {
      const sidebar = document.getElementById("sidebarCollapse")
      if (sidebar) {
        sidebar.classList.remove("show");
      }
    },
    checkForSpireUpdate() {
      EventBus.$emit("CHECK_SPIRE_UPDATE", true)
    },
    handleUpdateChannelChanged(channel) {
      this.updateChannel = channel === "beta" ? "beta" : "stable"
      this.latestAppVersion = LocalSettings.getLatestUpdateVersion()
      this.$forceUpdate()
    }
  },
  watch: {
    permittedWorldDataNav() {
      this.parseNinjaKeys()
    },
    permittedAdminNavs() {
      this.parseNinjaKeys()
    },
    $route(to, from) {
      this.hideNavbarAfterClick()
      // Entering the admin area shows the badge at once.
      if (to.path.startsWith(ROUTE.ADMIN_ROOT) && !from.path.startsWith(ROUTE.ADMIN_ROOT)) this.loadSupportPending()
    }
  }
}
</script>

<style scoped>
.navbar-toggler {
  position: relative;
}

.navbar-toggler-count {
  position: absolute;
  top: -2px;
  right: -6px;
  min-width: 1.5em;
  padding: 0 .4em;
  border-radius: 999px;
  background: #dfb976;
  color: #1f1910;
  font-size: .7rem;
  font-weight: 700;
  line-height: 1.5em;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.sidebar-feedback {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  flex-shrink: 0;
  width: 100%;
  min-height: 44px;
  margin: 12px 0 18px;
  padding: 10px 14px;
  border: 1px solid #9b7b3e;
  border-radius: 5px;
  background: rgba(20, 17, 12, .86);
  color: #e8c56d;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  text-decoration: none;
  box-shadow: inset 0 1px 0 rgba(232, 197, 109, .12);
  transition: background-color .15s ease, border-color .15s ease, color .15s ease;
}

.sidebar-feedback:hover,
.sidebar-feedback:focus-visible {
  background: #322818;
  border-color: #e8c56d;
  color: #ffe5a3;
  text-decoration: none;
}

.sidebar-feedback:focus-visible {
  box-shadow: 0 0 0 2px #14110c, 0 0 0 4px #e8c56d;
}

.sidebar-feedback-external {
  font-size: 11px;
  opacity: .75;
}

.spire-brand-link {
  display: inline-block;
}

.spire-brand-title {
  white-space: nowrap;
}

.spire-logo-mark {
  display: inline-block;
  position: relative;
}

.spire-beta-stamp {
  bottom: .04em;
  color: #ff6f7d;
  font-family: "Cerebri Sans", sans-serif;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: .1em;
  line-height: 1;
  pointer-events: none;
  position: absolute;
  right: 0;
  text-shadow: 0 1px 1px rgba(0, 0, 0, .8);
  text-transform: uppercase;
  transform: rotate(-11deg);
  transform-origin: center;
  transition: opacity .16s ease, transform .16s ease;
  user-select: none;
  z-index: 1;
}

@media (prefers-reduced-motion: reduce) {
  .sidebar-feedback,
  .spire-beta-stamp {
    transition: none;
  }
}
</style>
