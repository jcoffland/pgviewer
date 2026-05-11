<script>
import BaseModal from './BaseModal.vue'

export default {
  name: 'LoadingModal',
  components: {BaseModal},
  props: {
    // Body text. Defaults to a generic "Loading…" if not given.
    text: {type: String, default: null},
  },
}
</script>


<template lang="pug">
base-modal(:dismissible='false')
  .pacifier
  .modal-text {{ text || $t('Loading…') }}
</template>
