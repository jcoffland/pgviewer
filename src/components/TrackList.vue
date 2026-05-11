<script>
// Scrollable list of loaded tracks (one row per flight) with show/hide
// and remove controls, plus the Share / Clear action buttons. Rendered
// inside TrackControls when at least one flight is loaded.
import {Share2, Eye, EyeOff, X, Trash2} from 'lucide-vue-next'
import {legendFor, legendTitle} from '../util/trackFormat.js'


export default {
  name: 'TrackList',
  components: {Share2, Eye, EyeOff, X, Trash2},
  props: {
    flights:    {type: Array, required: true},
    selectedId: {default: null},
  },
  emits: ['select', 'toggle-hidden', 'remove', 'share', 'clear'],
  methods: {
    legendFor, legendTitle,
    onRowClick(id) {
      this.$emit('select', id == this.selectedId ? null : id)
    },
  },
}
</script>


<template lang="pug">
section.tracks-section
  h3 {{ $t('Tracks') }}

  .track-list
    .track-row(
      v-for='f in flights',
      :key='f.id',
      :class='{selected: f.id == selectedId, dim: f.hidden}',
      @click='onRowClick(f.id)')
      .swatch(:style='{background: f.color}')
      .name(:title='legendTitle(f)') {{ legendFor(f) }}
      button.icon.row-btn(
        :title='f.hidden ? $t("Show track") : $t("Hide track")',
        @click.stop='$emit("toggle-hidden", f.id)')
        eye-off(v-if='f.hidden', :size='14')
        eye(v-else, :size='14')
      button.icon.row-btn(
        :title='$t("Remove track")',
        @click.stop='$emit("remove", f.id)')
        x(:size='14')

  .action-row
    button.action-btn(@click='$emit("share")')
      share2(:size='14')
      | {{ $t('Share') }}
    button.action-btn(@click='$emit("clear")')
      trash-2(:size='14')
      | {{ $t('Clear') }}
</template>


<style lang="stylus">
.tracks-section
  display flex
  flex-direction column
  min-height 0
  flex 0 1 auto
  margin 0

  h3
    flex-shrink 0
    margin 0 0 6px 0
    font-size 11px
    text-transform uppercase
    letter-spacing 0.5px
    color #888

  .track-list
    display flex
    flex-direction column
    flex 1 1 auto
    min-height 0
    overflow-y auto
    scrollbar-width thin
    scrollbar-color #444 transparent

    &::-webkit-scrollbar
      width 6px

    &::-webkit-scrollbar-thumb
      background #444
      border-radius 3px

    &::-webkit-scrollbar-track
      background transparent

  .track-row
    display flex
    align-items center
    gap 6px
    padding 4px 6px
    cursor pointer
    border-radius 3px
    font-size 12px

    &:hover
      background #2a2a2a

    &.selected
      background #2d3a55

    &.dim .name
      color #777
      font-style italic

    .swatch
      width 14px
      height 14px
      border-radius 2px
      flex-shrink 0

    .name
      flex 1
      overflow hidden
      text-overflow ellipsis
      white-space nowrap

    .row-btn
      padding 0
      margin 0
      line-height 1
      flex-shrink 0
      min-width 14px
      display flex
      align-items center
      justify-content center

      &.active
        color #4af

    .row-btn + .row-btn
      margin-left -2px

  .action-row
    display flex
    gap 6px
    margin-top 8px
    flex-shrink 0

    .action-btn
      flex 1
      padding 6px 10px
      font-size 12px
      display flex
      align-items center
      justify-content center
      gap 6px

      &:disabled
        opacity 0.4
        cursor not-allowed
</style>
