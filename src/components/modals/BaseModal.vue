<script>
// Thin wrapper around the .modal-overlay > .modal shell used by every
// modal in the app. Owns the click-outside-to-close behaviour and the
// optional variant class; the body content is fully up to the caller.
//
//   <base-modal v-if='aboutOpen'
//               modal-class='about-modal'
//               @close='aboutOpen = false'>
//     ...modal body...
//   </base-modal>
//
// Pass `:dismissible='false'` for blocking modals (e.g. the loading
// pacifier) where clicking outside should not close.
//
// The styles below are intentionally NOT scoped so concrete modal
// components (AboutModal, SettingsModal, ...) can target `.modal-title`,
// `.modal-actions`, `.pacifier`, etc. inside their default slot
// content with their own variant styles (`.about-modal`,
// `.settings-modal`).
export default {
  name: 'BaseModal',
  props: {
    modalClass:  {type: [String, Object, Array], default: null},
    dismissible: {type: Boolean, default: true},
  },
  emits: ['close'],
  methods: {
    onOverlayClick() {
      if (this.dismissible) this.$emit('close')
    },
  },
}
</script>


<template lang="pug">
.modal-overlay(@click.self='onOverlayClick')
  .modal(:class='modalClass')
    slot
</template>


<style lang="stylus">
.modal-overlay
  position fixed
  inset 0
  background rgba(0, 0, 0, 0.6)
  display flex
  align-items center
  justify-content center
  z-index 100

  .modal
    background #222
    border 1px solid #444
    border-radius 4px
    padding 16px 20px
    min-width 360px
    max-width 90vw
    display flex
    flex-direction column
    gap 12px

    .modal-title
      font-size 14px
      font-weight 600

    .modal-text
      font-size 13px
      color #ccc

    .modal-url
      font-family monospace
      font-size 12px
      background #1a1a1a
      color #eee
      border 1px solid #444
      border-radius 3px
      padding 6px 8px
      width 100%

    .modal-actions
      display flex
      justify-content flex-end
      gap 8px

    .pacifier
      width 28px
      height 28px
      align-self center
      border 3px solid #444
      border-top-color #88c
      border-radius 50%
      animation spin 0.8s linear infinite

@keyframes spin
  to
    transform rotate(360deg)
</style>
