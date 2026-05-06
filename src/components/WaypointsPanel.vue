<script>
// Waypoints tab: shows declared task waypoints. Stub for now —
// activating the tab enables the waypoints layer in the 3D view.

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
.waypoints-panel
  .empty {{ $t('Waypoint details — coming soon.') }}
</template>


<style lang="stylus">
.waypoints-panel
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
