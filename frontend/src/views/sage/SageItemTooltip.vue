<template>
  <div id="sage-item-tooltip" role="tooltip" class="sage-item-tooltip">
    <eq-window v-if="item">
      <eq-item-card-preview v-if="hasStats" :key="item.id" :item-data="item"/>
      <div v-else class="sage-simple-item">
        <span v-if="item.icon" :class="'item-' + item.icon"/>
        <strong class="eq-header">{{ item.name }}</strong>
        <span>#{{ item.id }}</span>
      </div>
    </eq-window>
  </div>
</template>

<script>
import EqItemCardPreview from "@/components/preview/EQItemCardPreview"
import EqWindow from "@/components/eq-ui/EQWindow"
import { ItemApi } from "@/app/api"
import { SpireApi } from "@/app/api/spire-api"
import { SpireQueryBuilder } from "@/app/api/spire-query-builder"

const hasStats = item => item?.ac != null && item.heroic_str != null && item.weight != null
const gap = 12

// One card per editor. Search and ground items already have full records.
// Loot and merchant lists contain only summaries, so fetch those on demand.
export default {
  name: "SageItemTooltip",
  components: { EqItemCardPreview, EqWindow },
  data: () => ({ item: null }),
  computed: {
    hasStats() { return hasStats(this.item) }
  },
  mounted() {
    // The key dialog and option lists are portals outside the Sage root.
    document.body.appendChild(this.$el)
    this.cache = new Map()
    this.sizing = new ResizeObserver(this.place)
    window.addEventListener("resize", this.place)
    window.addEventListener("blur", this.hide)
    document.addEventListener("scroll", this.onScroll, true)
    document.addEventListener("pointerdown", this.hide, true)
    document.addEventListener("wheel", this.hide, { capture: true, passive: true })
    document.addEventListener("keydown", this.hide, true)
  },
  beforeDestroy() {
    this.hide()
    this.$el.remove()
    window.removeEventListener("resize", this.place)
    window.removeEventListener("blur", this.hide)
    document.removeEventListener("scroll", this.onScroll, true)
    document.removeEventListener("pointerdown", this.hide, true)
    document.removeEventListener("wheel", this.hide, true)
    document.removeEventListener("keydown", this.hide, true)
  },
  methods: {
    async details(item, timer) {
      if (hasStats(item)) return item
      const cached = this.cache.get(item.id)
      if (cached && cached.until > Date.now()) return cached.item
      const api = new ItemApi(...SpireApi.cfg())
      const query = new SpireQueryBuilder().where("id", "=", item.id).limit(1).get()
      const { data } = await api.listItems(query)
      const full = data?.find(row => row.id === item.id)
      // A slower earlier hover must not replace the cache for a newer one.
      if (full && this.timer === timer) {
        if (this.cache.size >= 64) this.cache.delete(this.cache.keys().next().value)
        this.cache.set(item.id, { item: full, until: Date.now() + 60000 })
      }
      return full
    },
    show(anchor, summary) {
      if (this.anchor === anchor && this.itemId === summary?.id) return
      this.hide()
      if (!anchor || !summary?.id || summary.missing) return
      this.anchor = anchor
      this.itemId = summary.id
      const timer = this.timer = setTimeout(async () => {
        if (!anchor.isConnected) return this.hide()
        let record
        try {
          record = await this.details(summary, timer)
        } catch {
          // The list and edit controls still work if item access is restricted.
        }
        if (timer !== this.timer) return
        if (!record || !anchor.isConnected) return this.hide()
        this.item = Object.freeze({ ...record, idfile: record.idfile || "IT63" })
        await this.$nextTick()
        if (timer !== this.timer) return
        this.sizing.observe(anchor)
        this.sizing.observe(this.$el)
        this.place()
      }, 180)
    },
    dismiss(anchor) {
      if (!anchor || anchor === this.anchor) this.hide()
    },
    onScroll(event) {
      // Autocomplete scrolls a newly highlighted option into view after
      // Home, End or an arrow key. Let its pending preview finish.
      if (!this.item && this.anchor?.id &&
          document.activeElement?.getAttribute("aria-activedescendant") === this.anchor.id &&
          this.anchor.closest('[role="listbox"]') === event.target) return
      this.hide()
    },
    hide() {
      if (!this.timer && !this.anchor) return
      clearTimeout(this.timer)
      this.timer = null
      this.sizing.disconnect()
      this.$el.style.visibility = "hidden"
      if (this.anchor?.getAttribute("aria-describedby") === this.$el.id) {
        this.anchor.removeAttribute("aria-describedby")
      }
      this.anchor = null
      this.itemId = null
      this.item = null
    },
    place() {
      if (!this.item) return
      if (!this.anchor?.isConnected || !this.anchor.getClientRects().length) return this.hide()
      // The preview describes only the item, but must also clear its action button.
      const row = this.anchor.closest("[data-sage-item-row]") || this.anchor
      const rect = row.getBoundingClientRect()
      const el = this.$el
      const w = el.offsetWidth
      const h = el.offsetHeight
      if (!w || !h) return
      const width = window.innerWidth
      const height = window.innerHeight
      const full = Math.min(1, (width - 2 * gap) / w, (height - 2 * gap) / h)
      const fit = (bounds, inset) => {
        const left = bounds.left
        const right = width - bounds.right
        const above = bounds.top
        const below = height - bounds.bottom
        const side = (Math.max(left, right) - gap - inset) / w
        const vertical = (Math.max(above, below) - 2 * gap) / h
        const scale = Math.min(full, Math.max(side, vertical))
        let x = rect.left + (rect.width - w * scale) / 2
        let y = rect.top + (rect.height - h * scale) / 2
        if (side >= scale) x = left > right ? left - inset - w * scale : bounds.right + inset
        else y = above >= below ? above - gap - h * scale : bounds.bottom + gap
        return { x, y, scale }
      }
      let placement = fit(rect, 2 * gap)
      const panel = row.closest('aside, [role="dialog"], [role="complementary"]')
      if (panel) {
        // Keep search and edit controls visible when the card fits nearby.
        const outside = fit(panel.getBoundingClientRect(), gap)
        if (outside.scale >= placement.scale * 0.8) placement = outside
      }
      const { x, y, scale } = placement
      if (scale <= 0) return this.hide()
      el.style.left = Math.max(gap, Math.min(width - w * scale - gap, x)) + "px"
      el.style.top = Math.max(gap, Math.min(height - h * scale - gap, y)) + "px"
      el.style.transform = `scale(${scale})`
      // MUI hides existing body siblings when it opens a portal. The card
      // describes the active control in that portal.
      el.removeAttribute("aria-hidden")
      el.style.visibility = "visible"
      if (!this.anchor.hasAttribute("aria-describedby")) this.anchor.setAttribute("aria-describedby", el.id)
    }
  }
}
</script>

<style scoped lang="scss">
.sage-item-tooltip {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 200170;
  visibility: hidden;
  pointer-events: none;
  transform-origin: top left;
  color: #f7eedb;
  font-size: 15px;
  line-height: 1.28;
}
.sage-item-tooltip .eq-window-simple {
  width: max-content;
  margin: 0;
  box-shadow: 0 10px 32px #000b;
}
// Keys and other items with a single stat column need no empty columns.
// Keep the standard card width for object art and multi-column equipment.
.sage-item-tooltip ::v-deep .item-bg:not(:has(> span, .stat-section ~ .stat-section td)) {
  min-width: 0 !important;
  width: clamp(250px, calc(100vw - 68px), 288px);
  .col-8, .stat-section {
    flex: 1;
    max-width: none;
  }
  .mt-3 { margin-top: .5rem !important; }
  .stat-section:not(:has(td)) { display: none; }
}
// Balance long stat lists across the available columns before shrinking the
// card. Keep the item icon and use the large model artwork's space for text.
@media (max-width: 560px), (max-height: 480px) {
  .sage-item-tooltip ::v-deep .item-bg:has(> span, .stat-section ~ .stat-section td) {
    min-width: 0 !important;
    width: clamp(280px, calc(100vw - 68px), 424px);
    @media (max-height: 480px) and (orientation: landscape) {
      width: clamp(280px, 50vw, 424px);
    }
    font-size: 13px;
    line-height: 1.2;
    > span { display: none; }
    .eq-header { margin-bottom: 0 !important; font-size: 20px; }
    .mt-3, .mt-4 { margin-top: 6px !important; }
    .col-8 {
      flex: 1;
      max-width: none;
      tr, td { display: inline; }
      td { margin-right: 8px; }
    }
    .col-12:has(.stat-section) {
      columns: 128px 3;
      column-gap: 16px;
      margin-top: 8px;
      padding: 0;
      .row, .stat-section, table, tbody { display: contents; }
      tr { display: flex; break-inside: avoid; gap: 3px; }
      td { min-width: 0 !important; font-size: 13px; line-height: 1.2; }
      td:first-child { flex: 1; overflow-wrap: anywhere; }
    }
  }
}
.sage-simple-item {
  display: flex;
  align-items: center;
  gap: 12px;
}
</style>
