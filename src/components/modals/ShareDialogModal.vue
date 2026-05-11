<script>
import BaseModal from './BaseModal.vue'

// The share-link dialog has three states driven by the
// flightCollection's `createShareLink` flow:
//
//   uploading — pacifier + "uploading..." while we POST the bundle
//   ok        — final URL + Copy button
//   error     — failure message + dismiss
//
// All three states close on overlay-click and dismiss; the OK state
// adds the Copy action (relayed back to the caller).
export default {
  name: 'ShareDialogModal',
  components: {BaseModal},
  props: {
    // null | {state: 'uploading'} | {state: 'ok', url, copied?} | {state: 'error', msg}
    state: {type: Object, default: null},
  },
  emits: ['copy', 'dismiss'],
}
</script>


<template lang="pug">
base-modal(v-if='state', @close='$emit("dismiss")')
  template(v-if='state.state == "uploading"')
    .pacifier
    .modal-text {{ $t('Uploading flights…') }}

  template(v-else-if='state.state == "ok"')
    .modal-title {{ $t('Shareable link') }}
    input.modal-url(:value='state.url', readonly, @focus='$event.target.select()')
    .modal-actions
      button(@click='$emit("copy")') {{ state.copied ? $t('Copied') : $t('Copy') }}
      button(@click='$emit("dismiss")') {{ $t('Close') }}

  template(v-else)
    .modal-title {{ $t('Share failed') }}
    .modal-text {{ state.msg }}
    .modal-actions
      button(@click='$emit("dismiss")') {{ $t('Close') }}
</template>
