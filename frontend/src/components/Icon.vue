<script setup>
// A tiny hand-drawn icon set — no icon library dependency (matches this app's "nothing on npm
// but what's actually needed" posture). Every path uses straight lines/simple curves only (no
// elliptical arcs) so it renders identically everywhere Chromium does, which is all that matters
// since this only ever runs inside Electron's own renderer.
//
// Sized via font-size (viewBox is 16x16, rendered at 1em x 1em) so a usage site controls size the
// same way it already controls text size — no separate `size` prop to keep in sync.
defineProps({
  name: {
    type: String,
    required: true,
    validator: (v) => ['edit', 'zap', 'branch', 'tag', 'stack'].includes(v),
  },
});
</script>

<template>
  <svg class="icon" viewBox="0 0 16 16" width="1em" height="1em" aria-hidden="true">
    <template v-if="name === 'edit'">
      <path
        d="M11.3 2.7 13.3 4.7 5.6 12.4 2.6 13.4 3.6 10.4 11.3 2.7Z"
        fill="none"
        stroke="currentColor"
        stroke-width="1.3"
        stroke-linejoin="round"
        stroke-linecap="round"
      />
      <path d="M9.7 4.3 11.7 6.3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
    </template>

    <template v-else-if="name === 'zap'">
      <path d="M9 1 4 9 7 9 6 15 12 6 9 6Z" fill="currentColor" />
    </template>

    <template v-else-if="name === 'branch'">
      <circle cx="4" cy="3" r="1.5" fill="none" stroke="currentColor" stroke-width="1.3" />
      <circle cx="4" cy="13" r="1.5" fill="none" stroke="currentColor" stroke-width="1.3" />
      <circle cx="12" cy="5.5" r="1.5" fill="none" stroke="currentColor" stroke-width="1.3" />
      <path d="M4 4.5V11.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
      <path
        d="M4 8.5C4 6.5 5.8 5.5 7.5 5.5H10.5"
        fill="none"
        stroke="currentColor"
        stroke-width="1.3"
        stroke-linecap="round"
      />
    </template>

    <template v-else-if="name === 'tag'">
      <path
        d="M2 2H7L14 8L7 14H2Z"
        fill="none"
        stroke="currentColor"
        stroke-width="1.3"
        stroke-linejoin="round"
      />
      <circle cx="4.6" cy="4.6" r="0.9" fill="currentColor" />
    </template>

    <template v-else-if="name === 'stack'">
      <path
        d="M8 2 14 5.5 8 9 2 5.5Z"
        fill="none"
        stroke="currentColor"
        stroke-width="1.3"
        stroke-linejoin="round"
      />
      <path
        d="M2 8.2 8 11.7 14 8.2"
        fill="none"
        stroke="currentColor"
        stroke-width="1.3"
        stroke-linejoin="round"
        stroke-linecap="round"
      />
      <path
        d="M2 11 8 14.5 14 11"
        fill="none"
        stroke="currentColor"
        stroke-width="1.3"
        stroke-linejoin="round"
        stroke-linecap="round"
      />
    </template>
  </svg>
</template>

<style scoped>
.icon {
  display: inline-block;
  flex: none;
  vertical-align: middle;
}
</style>
