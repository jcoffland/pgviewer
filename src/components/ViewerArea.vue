<script>
// ViewerArea — the right-hand pane of the main row. Bundles the 3D
// GlobeViewer with its floating button strip (language picker,
// fullscreen, snap-to-view, 2D/3D toggle, settings, about). Owns
// langOpen / isFullscreen local state plus the fullscreen-change
// listener. Method calls that target the viewer (flyToAll, flyToHover,
// orbitBy, flyToItem, rebuildThermals) are forwarded to the inner
// GlobeViewer via $refs.

import {markRaw}   from 'vue'
import GlobeViewer from './GlobeViewer.vue'
import {Maximize, Minimize, Crosshair, Settings, Info}
  from 'lucide-vue-next'
import {LANGUAGES, setLang} from '../i18n/index.js'


export default {
  name: 'ViewerArea',
  components: {
    GlobeViewer, Maximize, Minimize, Crosshair, Settings, Info,
  },
  props: {
    flights:    {type: Array, required: true},
    selectedId: {default: null},
    selected:   {type: Object, default: () => ({})},
    display:    {type: Object, required: true},
    coloring:   {type: Object, required: true},
    tabLayers:  {type: Object, required: true},
    hoverTime:  {type: Number, default: null},
    showEmpty:  {type: Boolean, default: true},
    mode2D:     Boolean,
    mapType:    {type: String, default: 'satellite'},
  },
  emits: [
    'terrain-ready', 'item-clicked', 'item-double-clicked',
    'update:mode2D', 'open-settings', 'open-about',
  ],
  data() {
    return {
      langOpen:     false,
      isFullscreen: false,
      LANGUAGES,
    }
  },
  computed: {
    // Solo the selected flight when display.onlySelected is on: every
    // other flight is force-hidden so the 3D view shows only one. The
    // raw `flights` prop is left alone so caller-side UI panels keep
    // reflecting user-chosen `hidden` state.
    effectiveFlights() {
      if (!this.display.onlySelected || this.selectedId == null)
        return this.flights
      const sel = this.selectedId
      return this.flights.map(f => markRaw({...f, hidden: f.id != sel}))
    },
  },
  mounted() {
    document.addEventListener('fullscreenchange', this.onFullscreenChange)
  },
  beforeUnmount() {
    document.removeEventListener('fullscreenchange', this.onFullscreenChange)
  },
  methods: {
    // Forwarders so the parent can address the viewer as one logical
    // unit (this.$refs.viewerArea.flyToAll() etc.) without reaching
    // through to the inner globe ref.
    flyToAll()                       { this.$refs.globe?.flyToAll() },
    flyToHover()                     { this.$refs.globe?.flyToHover() },
    orbitBy(rad)                     { this.$refs.globe?.orbitBy(rad) },
    flyToItem(flight, kind, idx)     { this.$refs.globe?.flyToItem(flight, kind, idx) },
    rebuildThermals()                { this.$refs.globe?.rebuildThermals() },

    toggleFullscreen() {
      if (document.fullscreenElement) document.exitFullscreen()
      else document.documentElement.requestFullscreen()
    },

    onFullscreenChange() {
      this.isFullscreen = !!document.fullscreenElement
    },

    pickLang(code) {
      setLang(code)
      this.langOpen = false
    },
  },
}
</script>


<template lang="pug">
.viewer-area
  globe-viewer.viewer(
    ref='globe',
    :flights='effectiveFlights',
    :selected-id='selectedId',
    :selected='selected',
    :display='display',
    :coloring='coloring',
    :tab-layers='tabLayers',
    :hover-time='hoverTime',
    :show-empty='showEmpty',
    :mode2-d='mode2D',
    :map-type='mapType',
    @update:mode2-d='$emit("update:mode2D", $event)',
    @terrain-ready='$emit("terrain-ready", $event)',
    @item-clicked='$emit("item-clicked", $event)',
    @item-double-clicked='$emit("item-double-clicked", $event)')

  .viewer-buttons
    .lang-selector
      button.icon(:title='"Language"', @click='langOpen = !langOpen')
        | {{ $lang.value.toUpperCase() }}
      .lang-menu(v-if='langOpen')
        button.lang-option(
          v-for='code in LANGUAGES',
          :key='code',
          :class='{active: $lang.value == code}',
          @click='pickLang(code)')
          | {{ code.toUpperCase() }}
    button.icon(
      :title='isFullscreen ? $t("Exit fullscreen") : $t("Fullscreen")',
      @click='toggleFullscreen')
      minimize(v-if='isFullscreen', :size='16')
      maximize(v-else, :size='16')
    button.icon(
      :disabled='!flights.length',
      :title='$t("Snap to view")',
      @click='flyToAll')
      crosshair(:size='16')
    button.icon.mode-toggle(
      :title='mode2D ? $t("Switch to 3D") : $t("Switch to 2D")',
      @click='$emit("update:mode2D", !mode2D)')
      | {{ mode2D ? '2D' : '3D' }}
    button.icon(
      :title='$t("Settings")',
      @click='$emit("open-settings")')
      settings(:size='16')
    button.icon(
      :title='$t("About")',
      @click='$emit("open-about")')
      info(:size='16')
</template>


<style lang="stylus">
.viewer-area
  flex 1
  min-width 0
  position relative

  .viewer
    position absolute
    inset 0

  .viewer-buttons
    position absolute
    top 8px
    right 8px
    z-index 10
    display flex
    flex-direction column
    gap 6px

    button
      display flex
      align-items center
      justify-content center
      min-width 30px
      min-height 26px
      background rgba(0, 0, 0, 0.6)
      border 1px solid #555
      color #eee
      font-size 16px
      line-height 1
      padding 4px 8px
      cursor pointer
      border-radius 3px

      &:hover:not(:disabled)
        background rgba(40, 40, 40, 0.85)
        border-color #888

      &:disabled
        opacity 0.4
        cursor not-allowed

    button.mode-toggle
      font-size 12px
      font-weight 600

    .lang-selector
      position relative

      .lang-menu
        position absolute
        top 0
        right calc(100% + 4px)
        display flex
        flex-direction row
        gap 4px

        .lang-option
          font-size 13px

          &.active
            background rgba(80, 80, 100, 0.85)
            border-color #aaa
</style>
