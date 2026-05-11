<script>
// Left-rail track controls. Owns the outer collapsible shell — the
// dropzone for adding IGCs, parse-error display, optional thermal-model
// debug line — and composes TrackList + TrackDetail below them.

import FileDropzone from './FileDropzone.vue'
import TrackList    from './TrackList.vue'
import TrackDetail  from './TrackDetail.vue'
import {ChevronLeft, ChevronRight} from 'lucide-vue-next'


export default {
  components: {FileDropzone, TrackList, TrackDetail, ChevronLeft, ChevronRight},

  props: {
    flights:      {type: Array, required: true},
    selectedId:   {default: null},
    collapsed:    Boolean,
    parseErrors:  {type: Array, default: () => []},
    thermalModel: {type: String, default: ''},
  },

  emits: [
    'update:collapsed', 'select', 'remove', 'toggle-hidden',
    'files', 'share', 'clear',
  ],

  computed: {
    selectedFlight() {
      return this.flights.find(f => f.id == this.selectedId) || null
    },
  },
}
</script>


<template lang="pug">
.track-controls(:class='{collapsed}')
  .strip(v-if='collapsed', @click='$emit("update:collapsed", false)')
    button.icon(:title='$t("Expand")')
      chevron-right(:size='16')

  template(v-else)
    .body
      section
        .dropzone-row
          file-dropzone(@files='$emit("files", $event)')
          button.icon.collapse-btn(
            :title='$t("Collapse")',
            @click='$emit("update:collapsed", true)')
            chevron-left(:size='16')
        .errors(v-if='parseErrors.length')
          .error(v-for='e in parseErrors', :key='e.name')
            | {{ e.name }}: {{ e.msg }}
        .debug(v-if='thermalModel')
          | thermal: {{ thermalModel }}

      track-list(
        v-if='flights.length',
        :flights='flights',
        :selected-id='selectedId',
        @select='$emit("select", $event)',
        @toggle-hidden='$emit("toggle-hidden", $event)',
        @remove='$emit("remove", $event)',
        @share='$emit("share")',
        @clear='$emit("clear")')

      track-detail(v-if='selectedFlight', :flight='selectedFlight')
</template>


<style lang="stylus">
.track-controls
  width 240px
  background #1f1f1f
  border-right 1px solid #333
  flex-shrink 0
  display flex
  flex-direction column
  min-height 0

  &.collapsed
    width 24px

  .strip
    flex 1
    display flex
    align-items flex-start
    justify-content center
    padding-top 8px
    cursor pointer

    &:hover
      background #2a2a2a

  .body
    flex 1
    min-height 0
    display flex
    flex-direction column
    padding 12px
    gap 12px
    overflow hidden

    > section
      flex-shrink 0
      margin 0

  .dropzone-row
    display flex
    align-items stretch
    gap 6px

    .dropzone
      flex 1

    .collapse-btn
      flex-shrink 0
      padding 4px 6px

  .errors
    margin-top 6px
    color #f88
    font-size 12px

    .error
      margin-top 2px

  .debug
    margin-top 6px
    color #888
    font-size 11px
    font-family monospace

  // Base style for the icon-only buttons used in this rail (collapse,
  // row show/hide/remove, etc.). Specific variants live with their
  // owning subcomponent.
  button.icon
    background transparent
    border 1px solid transparent
    padding 2px 6px
    font-size 14px
    line-height 1
    color #aaa

    &:hover
      background #333
      color #eee
</style>
