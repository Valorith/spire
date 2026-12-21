import Vue from 'vue'
import Router from 'vue-router'
import {isGameEditorPath, ROUTE} from "@/routes";
import * as util from "util";
import {AppEnv} from "@/app/env/app-env";
import {EventBus} from "@/app/event-bus/event-bus";
import qs from "qs";
import {scrollToHash} from "@/app/utility/scrollToTarget";
import {canAccessAdminRoute, refreshServerAdminAccess, resolveServerAdminLandingRoute} from "@/app/user/server-admin-access";

Vue.use(Router)

const router = new Router({
  mode: 'history',
  linkActiveClass: 'active',
  linkExactActiveClass: 'active',
  stringifyQuery: query => {
    let result = qs.stringify(query, {format: 'RFC1738'})
    return result ? ('?' + result) : ''
  },
  scrollBehavior(to, from, savedPosition) {
    // console.log("[scrollBehavior] to, from, savedPosition", to, from, savedPosition)

    // if title is passed
    if (to.meta && to.meta.title) {
      document.title = "[Spire] " + to.meta.title || "Spire"
    }

    // if link contains a hash target
    if (to.hash) {
      // for initial loads
      if (to.fullPath === from.fullPath) {
        setTimeout(() => {
          scrollToHash(to)
        }, 1000);
      }
      else if (to.fullPath !== from.fullPath) {
        return null;
      }
    }

    // The Game Editor fills the viewport. A delayed jump to the top can undo the
    // first wheel gesture after Back, even after the editor has unmounted.
    const leavingEditor = isGameEditorPath(from.path)
    if (isGameEditorPath(to.path) || (leavingEditor && (!savedPosition || (!savedPosition.x && !savedPosition.y)))) {
      return {x: 0, y: 0}
    }

    const {scrollX, scrollY} = window
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        // A saved offset can require the page to finish laying out. Respect
        // any scrolling the user has already done during that interval.
        if (leavingEditor && (window.scrollX !== scrollX || window.scrollY !== scrollY)) {
          resolve({x: window.scrollX, y: window.scrollY})
        } else if (savedPosition) {
          resolve(savedPosition)
        } else {
          if (Object.keys(to.query).length === 0) {
            resolve({x: 0, y: 0})
          }
        }
      }, 400)
    })
  },
  routes: [
    {
      path: ROUTE.GAME_EDITOR,
      alias: ROUTE.SAGE,
      component: () => import('./views/sage/Sage.vue'),
      meta: {title: "Game Editor"},
    },
    {
      path: '/',
      component: () => import('./components/layout/MainLayout.vue'),
      children: [
        {
          path: '/',
          component: () => import('./views/Home.vue'),
          meta: {title: "Home"},
        },
        {
          path: ROUTE.RACE_VIEWER,
          component: () => import('./views/asset-viewers/RaceViewer.vue'),
          meta: {title: "Race Viewer"},
        },
        {
          path: ROUTE.COFFEE,
          component: () => import('./views/Coffee.vue'),
          meta: {title: "Coffee"},
        },
        {
          path: ROUTE.ITEM_VIEWER,
          component: () => import('./views/asset-viewers/ItemViewer.vue'),
          meta: {title: "Item Viewer"},
        },
        {
          path: ROUTE.ITEM_ICON_VIEWER,
          component: () => import('./views/asset-viewers/ItemIconViewer.vue'),
          meta: {title: "Item Icon Viewer"},
        },
        {
          path: ROUTE.SPELL_ANIMATION_VIEWER,
          component: () => import('./views/asset-viewers/SpellAnimationViewer.vue'),
          meta: {title: "Spell Animations"},
        },
        {
          path: ROUTE.PLAYER_ANIMATION_VIEWER,
          component: () => import('./views/asset-viewers/PlayerAnimationViewer.vue'),
          meta: {title: "Player Animation Viewer"},
        },
        {
          path: ROUTE.CLIENT_FILES,
          component: () => import('./views/client-files/ClientFiles.vue'),
          meta: {title: "Client Files"},
        },
        {
          path: ROUTE.STRINGS_DATABASE,
          component: () => import('./views/strings-database/StringsDatabase.vue'),
          meta: {title: "Strings Database (dbstr)"},
        },
        {
          path: ROUTE.EMITTER_VIEWER,
          component: () => import('./views/asset-viewers/EmitterViewer.vue'),
          meta: {title: "Emitter Viewer"},
        },
        {
          path: '/test',
          component: () => import('./views/Test.vue'),
          meta: {title: "Test"},
        },
        {
          path: '/components',
          component: () => import('./views/Components.vue'),
          meta: {title: "Component Documentation"},
        },
        {
          path: ROUTE.TASKS,
          component: () => import('./views/tasks/TaskEditor.vue'),
          meta: {title: "Task Editor"},
        },
        {
          path: '/tasks/:id',
          component: () => import('./views/tasks/TaskEditor.vue'),
          meta: {title: "Task Editor"},
        },
        {
          path: ROUTE.SPELLS_LIST,
          component: () => import('./views/spells/Spells.vue'),
          meta: {title: "Spells Browser"},
        },
        {
          path: ROUTE.AURAS,
          component: () => import('./views/auras/AuraEditor.vue'),
          meta: {title: "Aura Editor"},
        },
        {
          path: ROUTE.TITLES,
          component: () => import('./views/titles/TitleEditor.vue'),
          meta: {title: "Title Editor"},
        },
        {
          path: ROUTE.AA_EDITOR,
          alias: ['/aa/editor', '/aa-editor'],
          component: () => import('./views/aa/AaEditor.vue'),
          meta: {title: "AA Editor"},
        },
        {
          path: util.format(ROUTE.SPELL_EDIT, ":id"),
          component: () => import('./views/spells/SpellEditor.vue'),
          meta: {title: "Spell Edit"},
        },
        {
          path: ROUTE.ITEMS_LIST,
          component: () => import('./views/items/Items.vue'),
          meta: {title: "Items Browser"},
        },
        {
          path: ROUTE.ITEMS_EVOLVING,
          component: () => import('./views/items/EvolvingItemsEditor.vue'),
          meta: {title: "Evolving Items"},
        },
        {
          path: ROUTE.ALTERNATE_CURRENCIES,
          component: () => import('./views/alternate-currencies/AlternateCurrencyEditor.vue'),
          meta: {title: "Alternate Currency Editor"},
        },
        {
          path: util.format(ROUTE.ITEM_EDIT, ":id"),
          component: () => import('./views/items/ItemEditor.vue'),
          meta: {title: "Item Edit"},
        },
        {
          path: ROUTE.LOOT,
          component: () => import('./views/loot/Loot.vue'),
          meta: {title: "Loot Edit"},
        },
        {
          path: ROUTE.FACTIONS,
          component: () => import('./views/factions/FactionEditor.vue'),
          meta: {title: "Faction Editor"},
        },
        {
          path: ROUTE.MERCENARIES,
          component: () => import('./views/mercenaries/MercenaryEditor.vue'),
          meta: {title: "Mercenary Editor"},
        },
        {
          path: ROUTE.CONTENT_FLAGS,
          component: () => import('./views/content-flags/ContentFlagEditor.vue'),
          meta: {title: "Content Flag Editor"},
        },
        {
          path: ROUTE.ACHIEVEMENTS,
          component: () => import('./views/achievements/AchievementEditor.vue'),
          meta: {title: "Achievement Editor"},
        },
        {
          path: ROUTE.DATA_BUCKETS,
          component: () => import('./views/data-buckets/DataBucketEditor.vue'),
          meta: {title: "Data Buckets"},
        },
        {
          path: ROUTE.QGLOBALS,
          component: () => import('./views/qglobals/QGlobalEditor.vue'),
          meta: {title: "QGlobals"},
        },
        {
          path: ROUTE.ZONES,
          component: () => import('./views/zone/Zones.vue'),
          meta: {title: "Zones"},
        },
        {
          path: ROUTE.RELEASES,
          component: () => import('./views/server-developer/Releases.vue'),
          meta: {title: "Releases"},
        },
        {
          path: util.format(ROUTE.RELEASE, ":version"),
          component: () => import('./views/server-developer/Release.vue'),
          meta: {title: "Release"},
        },
        {
          path: ROUTE.CHANGELOG,
          component: () => import('./views/server-developer/Changelog.vue'),
          meta: {title: "Changelog"},
        },
        {
          path: ROUTE.SPIRE_CHANGELOG,
          component: () => import('./views/server-developer/SpireChangelog.vue'),
          meta: {title: "Spire Changelog"},
        },
        {
          path: ROUTE.TRADESKILLS,
          component: () => import('./views/tradeskills/TradeskillList.vue'),
          meta: {title: "Tradeskills"},
        },
        {
          path: ROUTE.TRADESKILL_VIEW,
          component: () => import('./views/tradeskills/Tradeskills.vue'),
          meta: {title: "Tradeskill Recipes"},
        },
        {
          path: ROUTE.TRADESKILL_RECIPE_EDIT,
          component: () => import('./views/tradeskills/TradeskillRecipeEdit.vue'),
          meta: {title: "Recipe Editor"},
        },
        {
          path: ROUTE.MERCHANTS,
          component: () => import('./views/merchants/Merchants.vue'),
          meta: {title: "Merchants"},
        },
        {
          path: util.format(ROUTE.MERCHANT_EDIT, ":id"),
          component: () => import('./views/merchants/MerchantEdit.vue'),
          meta: {title: "Merchant Edit"},
        },
        {
          path: ROUTE.NPC_SEARCH,
          component: () => import('./views/npcs/NpcSearch.vue'),
          meta: {title: "NPC Search"},
        },
        {
          path: ROUTE.NPCS_EDIT,
          component: () => import('./views/npcs/NPCs.vue'),
          meta: {title: "NPC Grid Editor"},
        },
        {
          path: ROUTE.NPC_ROOT,
          component: () => import('./views/npcs/NpcSearch.vue'),
          meta: {title: "NPC Search"},
        },
        {
          path: ROUTE.NPC_EDIT,
          component: () => import('./views/npcs/NpcEditor.vue'),
          meta: {title: "NPC Editor"},
        },
        {
          path: ROUTE.NPC_EMOTES_EDIT,
          component: () => import('./views/npcs/NpcEmotesEditor.vue'),
          meta: {title: "NPC Emotes Editor"},
        },
        {
          path: ROUTE.NPC_SPELLS_EDIT,
          component: () => import('./views/npcs/NpcSpellsEditor.vue'),
          meta: {title: "NPC Spells Editor"},
        },
        {
          path: util.format(ROUTE.NPC_SPELL_EDIT, ":id"),
          component: () => import('./views/npcs/NpcSpellListEditor.vue'),
          meta: {title: "NPC Spells List Editor"},
        },
        {
          path: ROUTE.SPAWN_EDITOR_NPC,
          component: () => import('./views/npcs/SpawnEditor.vue'),
          meta: {title: "Spawn Editor"},
        },
        {
          path: ROUTE.SPAWN_EDITOR,
          component: () => import('./views/npcs/SpawnEditor.vue'),
          meta: {title: "Spawn Editor"},
        },
        {
          path: '/zone/:zone',
          component: () => import('./views/zone/Zone.vue'),
          meta: {title: "Zone"},
        },
        {
          path: '/connections',
          component: () => import('./views/connections/Connections.vue'),
          meta: {title: "Manage Database Connections"},
        },
        {
          path: ROUTE.USER_MANAGEMENT,
          component: () => import('./views/user/UserManagement.vue'),
          meta: {title: "Manage Spire Users"},
        },
        {
          path: util.format(ROUTE.DATABASE_CONNECTION_AUDIT_LOG, ":connection"),
          component: () => import('./views/connections/AuditLog.vue'),
          meta: {title: "Audit Log"},
        },
        {
          path: ROUTE.QUEST_API_EXPLORER,
          component: () => import('./views/quest-api-explorer/QuestApiExplorer.vue'),
          meta: {title: "Quest API Explorer"},
        },
        {
          path: '/calculators',
          component: () => import('./views/Calculators.vue'),
          meta: {title: "Calculators"},
        },
        {
          path: ROUTE.API_MODEL_RELATIONSHIP_EXPLORER,
          component: () => import('./views/api/ModelRelationshipExplorer.vue'),
          meta: {title: "API Model Relationship Explorer"},
        },
        {
          path: '/expansions',
          component: () => import('./views/Expansion.vue'),
          meta: {title: "Expansions"},
        },
        {
          path: ROUTE.BOT_SPELLS_EDIT,
          component: () => import('./views/bots/BotSpellsEditor.vue'),
          meta: {title: "Bot Spells List Editor"},
        },
        {
          path: util.format(ROUTE.BOT_SPELL_EDIT, ":id"),
          component: () => import('./views/bots/BotSpellListEditor.vue'),
          meta: {title: "Bot Spells List Editor"},
        },
      ]
    },

    // Admin
    {
      path: ROUTE.ADMIN_ROOT,
      component: () => import('./views/admin/layout/AdminLayout.vue'),
      children: [
        {
          path: '/',
          component: () => import('./views/admin/Dashboard.vue'),
          meta: {title: "Dashboard"},
        },
        {
          path: 'players-online',
          component: () => import('./views/admin/PlayersOnline.vue'),
          meta: {title: "Players Online"},
        },
        {
          path: 'mail-parcels',
          component: () => import('./views/admin/mail-parcels/MailParcelsEditor.vue'),
          meta: {title: "Mail & Parcels"},
        },
        {
          path: 'player-operations',
          component: () => import('./views/admin/player-operations/PlayerOperations.vue'),
          meta: {title: "Player Operations"},
        },
        {
          path: 'character-achievements',
          component: () => import('./views/admin/character-achievements/CharacterAchievementEditor.vue'),
          meta: {title: "Character Achievements"},
        },
        {
          path: 'player-support',
          component: () => import('./views/admin/player-support/PlayerSupport.vue'),
          meta: {title: "Player Support"},
        },
        {
          path: 'inventory-keyring',
          component: () => import('./views/admin/inventory-keyring/InventoryKeyringEditor.vue'),
          meta: {title: "Inventory & Keyring"},
        },
        {
          path: 'chat-administration',
          component: () => import('./views/admin/chat-administration/ChatAdministration.vue'),
          meta: {title: "Chat Administration"},
        },
        {
          path: 'zones',
          component: () => import('./views/admin/ZoneServers.vue'),
          meta: {title: "Zone Servers"},
        },
        {
          path: 'zoneservers/:port/logs',
          component: () => import('./views/admin/ZoneLogs.vue'),
          meta: {title: "Zone Logs"},
        },
        {
          path: ROUTE.ADMIN_CONFIG_DISCORD_CRASH_WEBHOOK,
          component: () => import('./views/admin/configuration/DiscordCrashWebhook.vue'),
          meta: {title: "Discord Crash Webhook"},
        },
        {
          path: ROUTE.ADMIN_DISCORD_WEBHOOK_SETTINGS,
          component: () => import('./views/admin/configuration/DiscordWebhooks.vue'),
          meta: {title: "Discord Webhook Settings"},
        },
        {
          path: ROUTE.ADMIN_CONFIG_SERVER_RULES,
          component: () => import('./views/admin/configuration/ServerRules.vue'),
          meta: {title: "Server Rules"},
        },
        {
          path: ROUTE.ADMIN_CONFIG_QUEST_HOT_RELOAD,
          component: () => import('./views/admin/configuration/QuestHotReload.vue'),
          meta: {title: "Quest Hot Reload Settings"},
        },
        {
          path: ROUTE.ADMIN_DATABASE_BACKUP,
          component: () => import('./views/admin/tools/DatabaseBackup.vue'),
          meta: {title: "Database Backup"},
        },
        {
          path: ROUTE.ADMIN_RELOAD,
          component: () => import('./views/admin/tools/ServerReload.vue'),
          meta: {title: "Server Reload API"},
        },
        {
          path: ROUTE.ADMIN_CONFIG_MOTD,
          component: () => import('./views/admin/configuration/Motd.vue'),
          meta: {title: "Message of the Day"},
        },
        {
          path: ROUTE.ADMIN_LOG_SETTINGS,
          component: () => import('./views/admin/configuration/LogSettings.vue'),
          meta: {title: "Log Settings"},
        },
        {
          path: ROUTE.ADMIN_CONFIG_PLAYER_EVENT_LOGS,
          component: () => import('./views/admin/player-event-logs/PlayerEventLogSettings.vue'),
          meta: {title: "Player Event Log Settings"},
        },
        {
          path: ROUTE.ADMIN_SERVER_CONFIG,
          component: () => import('./views/admin/configuration/ServerConfig.vue'),
          meta: {title: "Server Configuration"},
        },

        // tools
        {
          path: ROUTE.ADMIN_FILE_LOGS,
          component: () => import('./views/admin/FileLogs.vue'),
          meta: {title: "Server Logs"},
        },

        {
          path: ROUTE.ADMIN_BACKUPS,
          component: () => import('./views/admin/Backups.vue'),
          meta: {title: "Manual Backups"},
        },
        {
          path: ROUTE.ADMIN_SERVER_UPDATE,
          component: () => import('./views/admin/server-update/ServerUpdate.vue'),
          meta: {title: "Server Update"},
        },
        {
          path: ROUTE.ADMIN_RESTART_SCHEDULES,
          component: () => import('./views/admin/RestartSchedules.vue'),
          meta: {title: "Restart Schedules"},
        },
        {
          path: ROUTE.ADMIN_CLIENT_FILE_DOWNLOADS,
          component: () => import('./views/admin/tools/ClientAssets.vue'),
          meta: {title: "Client Asset Management"},
        },

        {
          path: ROUTE.ADMIN_TOOL_PLAYER_EVENT_LOGS,
          component: () => import('./views/admin/player-event-logs/PlayerEventLogs.vue'),
          meta: {title: "Player Event Logs Explorer"},
        },
        {
          path: ROUTE.ADMIN_TOOL_PLAYER_EVENT_LOGS,
          component: () => import('./views/admin/player-event-logs/PlayerEventLogs.vue'),
          meta: {title: "Player Event Logs Explorer"},
        },
        {
          path: '/admin/ws-poc',
          redirect: ROUTE.ADMIN_ROOT,
        },
      ]
    },

    {
      path: '/break/',
      component: () => import('./views/Break.vue')
    },
    {
      path: '/docs',
      component: () => import('./components/layout/docs/DocLayout.vue'),
      children: [
        {
          path: '/doc/:doc*',
          component: () => import('./views/Doc.vue'),
          meta: {title: "Doc"},
        },
      ]
    },
    {
      path: '/logout',
      component: () => import('./views/Logout.vue')
    },
    {
      path: '/login',
      component: () => import('./views/Login.vue'),
      meta: {title: "Login"},
    },
    {
      path: ROUTE.SPIRE_INITIALIZE,
      component: () => import('./views/SpireInitialize.vue'),
      meta: {title: "Spire Setup"},
    },
    {
      path: '/fe-auth-callback',
      component: () => import('./views/AuthCallback.vue'),
      meta: {title: "Authentication Callback"},
    },
  ]
})

// router middleware
router.beforeEach(async (to, from, next) => {
  // console.log("Middleware from [%s] to [%s]", from, to)
  // console.log(from)
  // console.log(to)

  if (typeof AppEnv.getEnv() !== 'undefined') {
    AppEnv.routeCheckSpireInitialized(to, router)
  }

  await refreshServerAdminAccess();
  // Vue Router matches paths case-insensitively; use the matched route record
  // so differently cased URLs cannot bypass the admin boundary.
  if (to.matched.some(route => route.path === ROUTE.ADMIN_ROOT) && !canAccessAdminRoute(to.path)) {
    next({ path: await resolveServerAdminLandingRoute() || '/', replace: true });
    return;
  }

  EventBus.$emit('ROUTE_CHANGE', to);

  next()
})

router.afterEach(async (to, from) => {
  setTimeout(() => {
    const inputs = document.getElementsByTagName("input");
    for (let i = 0; i < inputs.length; i++) {
      if (inputs[i].getAttribute("autofocus")) {
        inputs[i].focus();
        break;
      }
    }
  }, 1)
})

export default router;
