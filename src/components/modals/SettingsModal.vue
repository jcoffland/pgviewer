<script>
import BaseModal from './BaseModal.vue'
import {COLORINGS} from '../../color/colorings.js'
import {MAP_PROVIDERS, MAP_PROVIDERS_LIST} from '../GlobeViewer.vue'

// SettingsModal mutates two parent-owned reactive objects directly:
//   display  = {shadow, onlySelected, onlyCores, dot, thermalTraces,
//               trailMode, trailWindowS}
//   coloring = {primary, scope}
// Vue propagates property-level mutations through the same reactive
// proxy, so parent localStorage watchers fire as expected. Primitive
// settings (flightSort, mapType, thermalModel) use v-model with
// emit-back computeds.
export default {
  name: 'SettingsModal',
  components: {BaseModal},
  props: {
    display:                {type: Object, required: true},
    coloring:               {type: Object, required: true},
    flightSort:             String,
    mapType:                String,
    thermalModel:           String,
    availableThermalModels: {type: Array, default: () => []},
  },
  emits: ['close', 'reset',
          'update:flightSort', 'update:mapType', 'update:thermalModel'],
  data() {
    return {COLORINGS, MAP_PROVIDERS, MAP_PROVIDERS_LIST}
  },
  computed: {
    localFlightSort: {
      get() { return this.flightSort },
      set(v) { this.$emit('update:flightSort', v) },
    },
    localMapType: {
      get() { return this.mapType },
      set(v) { this.$emit('update:mapType', v) },
    },
    localThermalModel: {
      get() { return this.thermalModel },
      set(v) { this.$emit('update:thermalModel', v) },
    },
    // Single slider drives both display.trailMode and display.trailWindowS:
    // 0 = off (preserves the last non-zero window so toggling back on
    // restores the prior value), > 0 = on at that window.
    trailValue: {
      get() {
        return this.display.trailMode ? this.display.trailWindowS : 0
      },
      set(v) {
        const n = Number(v)
        if (n <= 0) this.display.trailMode = false
        else {
          this.display.trailWindowS = n
          this.display.trailMode    = true
        }
      },
    },
  },
}
</script>


<template lang="pug">
base-modal(modal-class='settings-modal', @close='$emit("close")')
  .modal-title {{ $t('Settings') }}

  section
    h3 {{ $t('Sort tracks by') }}
    select(
      v-model='localFlightSort',
      :title='$t("tip.flightSort")')
      option(value='start')    {{ $t('Start time') }}
      option(value='points')   {{ $t('Points') }}
      option(value='airtime')  {{ $t('Airtime') }}
      option(value='filename') {{ $t('Filename') }}

  section
    h3 {{ $t('Track coloring') }}
    .coloring-row
      select(
        v-model='coloring.scope',
        :title='$t("tip.coloringScope")')
        option(value='selected') {{ $t('Selected') }}
        option(value='all')      {{ $t('All') }}
      select(
        v-model='coloring.primary',
        :title='$t("tip.coloringPrimary")')
        option(
          v-for='c in COLORINGS',
          :key='c.key',
          :value='c.key',
          :title='$t(c.help)')
          | {{ $t(c.label) }}

  section
    h3 {{ $t('Map') }}
    select(
      v-model='localMapType',
      :title='$t("tip.mapProvider")')
      option(v-for='id in MAP_PROVIDERS_LIST', :key='id', :value='id')
        | {{ MAP_PROVIDERS[id].label }}

  section
    .options
      label.option(:title='$t("tip.shadow")')
        input(type='checkbox', v-model='display.shadow')
        span.lbl {{ $t('Shadow') }}
        kbd.key S
      label.option(:title='$t("tip.onlySelected")')
        input(type='checkbox', v-model='display.onlySelected')
        span.lbl {{ $t('Show only selected') }}
        kbd.key O
      label.option(:title='$t("tip.onlyCores")')
        input(type='checkbox', v-model='display.onlyCores')
        span.lbl {{ $t('Show only cores') }}
        kbd.key C
      label.option(:title='$t("tip.pilotDot")')
        input(type='checkbox', v-model='display.dot')
        span.lbl {{ $t('Show pilot dot') }}
        kbd.key D
      label.option(:title='$t("tip.thermalTraces")')
        input(type='checkbox', v-model='display.thermalTraces')
        span.lbl {{ $t('Show thermal traces') }}
        kbd.key T
      .trail-option(:title='$t("tip.trackTrail")')
        span.lbl {{ $t('Track trail') }}
        input(type='range', min='0', max='900', step='5', v-model.number='trailValue')
        span.val {{ trailValue ? trailValue + 's' : $t('Off') }}

  section
    h3 {{ $t('Thermal model') }}
    .model-row
      select(
        v-model='localThermalModel',
        :title='$t("tip.thermalModel")')
        option(v-for='name in availableThermalModels', :value='name', :key='name')
          | {{ name }}
      .keys
        kbd.key(
          v-for='(name, i) in availableThermalModels',
          :key='name',
          :title='$t("tip.thermalModelKey").replace("{n}", i + 1).replace("{name}", name)')
          | {{ i + 1 }}

  .modal-actions
    button.reset(@click='$emit("reset")') {{ $t('Reset to defaults') }}
    button(@click='$emit("close")') {{ $t('Close') }}
</template>


<style lang="stylus">
.modal.settings-modal
  .modal-title
    font-size 16px
    font-weight 600
    margin-bottom 4px

  .modal-actions .reset
    margin-right auto       // push to far left, Close stays at right

  .key
    font-family monospace
    font-size 11px
    color #aaa
    background #2a2a2a
    border 1px solid #444
    border-radius 3px
    padding 1px 5px
    min-width 14px
    text-align center

  section
    h3
      margin 0 0 8px 0
      font-size 11px
      text-transform uppercase
      letter-spacing 0.5px
      color #888

    .options
      display flex
      flex-direction column
      gap 4px

    .option
      display flex
      align-items center
      gap 6px
      font-size 13px
      cursor pointer

      input
        cursor pointer

      .lbl
        flex 1

  .model-row
    display flex
    align-items center
    gap 6px

    .keys
      display flex
      gap 3px
      margin-left auto

  .coloring-row
    display flex
    align-items center
    gap 6px

  .trail-option
    display flex
    align-items center
    gap 6px
    font-size 13px

    .lbl
      flex 0 0 auto

    input[type=range]
      flex 1

    .val
      flex 0 0 auto
      font-size 12px
      color #aaa
      min-width 36px
      text-align right
</style>
