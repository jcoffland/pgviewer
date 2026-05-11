<script>
import BaseModal from './BaseModal.vue'

export default {
  name: 'AboutModal',
  components: {BaseModal},
  emits: ['close'],
  data() {
    // Injected at build time by vite.config.js define.
    return {version: __PGVIEW_VERSION__}
  },
}
</script>


<template lang="pug">
base-modal(modal-class='about-modal', @close='$emit("close")')
  .about-header
    span.about-icon 🪂
    .modal-title PG Viewer
    .about-version Version {{ version }}
  .about-body(v-html='$t("about")')
  .about-author Joseph Coffland
  .modal-actions
    button(@click='$emit("close")') {{ $t('Close') }}
</template>


<style lang="stylus">
.modal.about-modal
  max-width 520px
  max-height 80vh

  .about-header
    display flex
    align-items center
    gap 12px

    .about-icon
      font-size 32px
      line-height 1
      flex-shrink 0

    .about-version
      margin-left auto
      font-size 11px
      color #888
      font-weight 400
      letter-spacing 0.3px

  .about-body
    font-size 13px
    color #ccc
    overflow-y auto

    h4
      margin 12px 0 2px 0
      font-size 12px
      font-weight 600
      color #ddd
      text-transform uppercase
      letter-spacing 0.4px

      &:first-child
        margin-top 0

    p
      margin 0
      line-height 1.5

  .about-author
    font-size 12px
    color #888
    text-align right
    font-style italic
</style>
