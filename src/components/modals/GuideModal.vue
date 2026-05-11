<script>
// First-load welcome dialog. Shown by App.vue when the page opens with
// no share-hash and the IndexedDB store has no flights — i.e. the user
// is starting from a blank slate and needs to know how to begin.
//
// Emits:
//   files — array of dropped/picked IGC File objects. Parent runs them
//           through the normal addFiles path and closes the modal.
//   close — user dismissed without loading anything.

import BaseModal    from './BaseModal.vue'
import FileDropzone from '../FileDropzone.vue'

export default {
  name: 'GuideModal',
  components: {BaseModal, FileDropzone},
  emits: ['close', 'files'],
  data() {
    // Injected at build time by vite.config.js define.
    return {version: __PGVIEW_VERSION__}
  },
}
</script>


<template lang="pug">
base-modal(modal-class='guide-modal', :dismissible='false', @close='$emit("close")')
  .guide-header
    span.guide-icon 🪂
    .guide-title PG Viewer
    .guide-version Version {{ version }}
  .guide-tagline {{ $t('guide.tagline') }}

  file-dropzone.guide-dropzone(@files='$emit("files", $event)')

  ul.guide-features
    li {{ $t('guide.feat.compare') }}
    li {{ $t('guide.feat.altChart') }}
    li {{ $t('guide.feat.analysis') }}
    li {{ $t('guide.feat.thermals') }}
    li {{ $t('guide.feat.share') }}

  .guide-footnote {{ $t('guide.openAbout') }}
  .guide-author {{ $t('guide.author') }}

  .modal-actions
    button(@click='$emit("close")') {{ $t('Close') }}
</template>


<style lang="stylus">
.modal.guide-modal
  max-width 460px

  .guide-header
    display flex
    align-items center
    gap 12px

    .guide-icon
      font-size 32px
      line-height 1
      flex-shrink 0

    .guide-title
      font-size 16px
      font-weight 600

    .guide-version
      margin-left auto
      font-size 11px
      color #888
      font-weight 400
      letter-spacing 0.3px

  .guide-tagline
    font-size 13px
    color #ccc

  .guide-dropzone .dropzone
    padding 18px
    font-size 14px
    border-style dashed
    border-width 1.5px

  .guide-features
    margin 0
    padding-left 18px
    font-size 13px
    color #ddd
    line-height 1.6

    li
      margin 0

  .guide-footnote
    font-size 12px
    color #888
    margin-top -4px

  .guide-author
    font-size 12px
    color #777
    font-style italic
    text-align right
    margin-top -4px
</style>
