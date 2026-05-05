<script>
import {ChevronUp, ChevronDown} from 'lucide-vue-next'
import AltitudeChart from './AltitudeChart.vue'
import ThermalsPanel from './ThermalsPanel.vue'


// Tabbed bottom panel hosting the altitude chart and the thermals panel.
// Owns the panel's collapse state and tab selection; delegates body
// rendering to the per-tab components, which expose only their content
// (no header, no collapse logic).
export default {
  components: {ChevronUp, ChevronDown, AltitudeChart, ThermalsPanel},

  props: {
    flights:    {type: Array, required: true},
    selectedId:           {default: null},
    collapsed:            Boolean,
    hoverTime:            {type: Number, default: null},
    activeTab:            {type: String, default: 'altitude'},
    selectedThermalIndex: {type: Number, default: 0},
  },

  emits: ['hover', 'update:collapsed', 'update:activeTab',
          'update:selectedThermalIndex',
          'zoom-to-fit', 'fly-to-thermal', 'select-thermal'],

  methods: {
    onHover(t)  {this.$emit('hover', t)},
    onZoom()    {this.$emit('zoom-to-fit')},
    setTab(tab) {this.$emit('update:activeTab', tab)},
  },
}
</script>


<template lang="pug">
.bottom-panel(:class='{collapsed}')
  .header
    .tabs
      button.tab(
        :class='{active: activeTab == "altitude"}',
        @click='setTab("altitude")') {{ $t('Altitude') }}
      button.tab(
        :class='{active: activeTab == "thermals"}',
        @click='setTab("thermals")') {{ $t('Thermals') }}
    button.icon(
      :title='collapsed ? $t("Expand") : $t("Collapse")',
      @click='$emit("update:collapsed", !collapsed)')
      chevron-up(v-if='collapsed', :size='16')
      chevron-down(v-else, :size='16')
  .body(v-show='!collapsed')
    altitude-chart(
      v-show='activeTab == "altitude"',
      :flights='flights',
      :selected-id='selectedId',
      :hover-time='hoverTime',
      :active='activeTab == "altitude" && !collapsed',
      @hover='onHover',
      @zoom-to-fit='onZoom')
    thermals-panel(
      v-show='activeTab == "thermals"',
      :flights='flights',
      :selected-id='selectedId',
      :hover-time='hoverTime',
      :active='activeTab == "thermals" && !collapsed',
      :selected-index='selectedThermalIndex',
      @update:selected-index='$emit("update:selectedThermalIndex", $event)',
      @hover='onHover',
      @fly-to-thermal='$emit("fly-to-thermal", $event)',
      @select-thermal='$emit("select-thermal", $event)')
</template>


<style lang="stylus">
.bottom-panel
  display flex
  flex-direction column
  background #181818
  border-top 1px solid #333
  flex-shrink 0
  height 220px

  &.collapsed
    height 24px

  .header
    display flex
    align-items center
    gap 4px
    padding 0 8px
    background #1f1f1f
    border-bottom 1px solid #333
    flex-shrink 0
    height 24px

    .tabs
      display flex
      gap 0
      flex 1
      height 100%

      .tab
        background transparent
        border none
        border-radius 0
        border-bottom 2px solid transparent
        padding 0 12px
        font-size 11px
        text-transform uppercase
        letter-spacing 0.5px
        color #888
        cursor pointer
        height 100%

        &:hover
          color #ccc

        &.active
          color #eee
          border-bottom-color #4af

  .body
    flex 1
    display flex
    min-height 0

    > *
      min-height 0

  button.icon
    background transparent
    border 1px solid transparent
    padding 2px 6px
    font-size 12px
    line-height 1
    color #aaa
    cursor pointer

    &:hover
      background #333
      color #eee
</style>
