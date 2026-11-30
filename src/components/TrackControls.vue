<script>
// Floating left-side panel. Two visual states share the same anchor
// point (top: 8px, left: 8px inside `.main`):
//
//   collapsed  — only a lone hamburger menu button is rendered, no
//                panel chrome behind it.
//   expanded   — full panel: header row with "TRACKS" + X close
//                button, then the dropzone (full-width), errors, and
//                the track list with its Share/Clear buttons.
//
// Toggling never shifts the anchor: the panel opens in the same
// position where the menu button sat, covering it.

import FileDropzone        from './FileDropzone.vue'
import TrackList           from './TrackList.vue'
import {Menu as MenuIcon,
        X    as XIcon}     from 'lucide-vue-next'


export default {
  components: {FileDropzone, TrackList, MenuIcon, XIcon},

  props: {
    flights:      {type: Array, required: true},
    selectedId:   {default: null},
    collapsed:    Boolean,
    parseErrors:  {type: Array, default: () => []},
  },

  emits: ['update:collapsed', 'select', 'remove', 'toggle-hidden',
          'files', 'share', 'clear'],
}
</script>


<template lang="pug">
.track-controls(:class='{expanded: !collapsed}')
  button.menu-btn(
    v-if='collapsed',
    :title='$t("Show tracks")',
    @click='$emit("update:collapsed", false)')
    menu-icon(:size='18')

  template(v-else)
    .header
      h3 {{ $t('Tracks') }}
      button.close-btn(
        :title='$t("Hide tracks")',
        @click='$emit("update:collapsed", true)')
        x-icon(:size='16')

    file-dropzone(@files='$emit("files", $event)')

    .errors(v-if='parseErrors.length')
      .error(v-for='e in parseErrors', :key='e.name')
        | {{ e.name }}: {{ e.msg }}

    track-list(
      v-if='flights.length',
      :flights='flights',
      :selected-id='selectedId',
      @select='$emit("select", $event)',
      @toggle-hidden='$emit("toggle-hidden", $event)',
      @remove='$emit("remove", $event)',
      @share='$emit("share")',
      @clear='$emit("clear")')
</template>


<style lang="stylus">
.track-controls
  position absolute
  top 8px
  left 8px
  z-index 12
  display flex
  flex-direction column
  // Cap height so a long flight list scrolls inside .track-list
  // instead of overflowing into the bottom panel.
  max-height calc(100% - 16px)
  min-height 0

  // Panel chrome only when expanded — collapsed = a bare floating
  // hamburger.
  &.expanded
    width 260px
    background #1f1f1f
    border 1px solid #333
    border-radius 4px
    box-shadow 0 4px 16px rgba(0, 0, 0, 0.5)
    padding 8px
    gap 8px
    overflow hidden

  .menu-btn
    width 32px
    height 32px
    display flex
    align-items center
    justify-content center
    background rgba(0, 0, 0, 0.6)
    border 1px solid #555
    border-radius 3px
    color #eee
    cursor pointer

    &:hover
      background rgba(40, 40, 40, 0.85)
      border-color #888

  .header
    display flex
    align-items center
    flex-shrink 0

    h3
      flex 1
      margin 0
      font-size 11px
      text-transform uppercase
      letter-spacing 0.5px
      color #aaa

    .close-btn
      background transparent
      border 1px solid transparent
      border-radius 3px
      padding 2px
      line-height 0
      color #888
      cursor pointer

      &:hover
        background #333
        color #eee

  .errors
    color #f88
    font-size 12px
    flex-shrink 0

    .error
      margin-top 2px

  // Base style for icon-only buttons used inside subcomponents (row
  // show/hide/remove etc.).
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
