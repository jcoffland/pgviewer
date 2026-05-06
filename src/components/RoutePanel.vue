<script>
// Route tab: shows declared task / route info. Stub for now —
// activating the tab enables the route layer in the 3D view; this
// panel will later render details (turnpoints, distances, etc).

export default {
  props: {
    flights:    {type: Array, required: true},
    selectedId: {default: null},
    hoverTime:  {type: Number, default: null},
    active:     Boolean,
  },
}
</script>


<template lang="pug">
.route-panel
  .empty {{ $t('Route details — coming soon.') }}
</template>


<style lang="stylus">
.route-panel
  display flex
  flex 1
  min-width 0
  min-height 0
  align-items center
  justify-content center

  .empty
    color #555
    font-size 12px
</style>
