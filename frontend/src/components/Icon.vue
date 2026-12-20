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
    validator: (v) =>
      [
        'edit', 'zap', 'branch', 'tag', 'stack',
        'code', 'terminal', 'folder', 'globe', 'gear', 'search', 'plus', 'close', 'pin',
      ].includes(v),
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
    <template v-else-if="name === 'code'">
      <path d="M5.5 4 1.8 8 5.5 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M10.5 4 14.2 8 10.5 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M9.2 2.8 6.8 13.2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
    </template>

    <template v-else-if="name === 'terminal'">
      <path d="M2 3H14V13H2Z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
      <path d="M4.5 6.2 6.8 8 4.5 9.8" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M8.3 10.2H11.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
    </template>

    <template v-else-if="name === 'folder'">
      <path d="M1.8 3.5H6.2L7.6 5H14.2V12.8H1.8Z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
    </template>

    <template v-else-if="name === 'globe'">
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.3" />
      <path d="M2 8H14" stroke="currentColor" stroke-width="1.2" />
      <path d="M8 2C5.8 4.2 5.8 11.8 8 14C10.2 11.8 10.2 4.2 8 2Z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
    </template>

    <template v-else-if="name === 'gear'">
      <circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" stroke-width="1.3" />
      <path
        d="M8 1.5V3.3M8 12.7V14.5M1.5 8H3.3M12.7 8H14.5M3.4 3.4 4.7 4.7M11.3 11.3 12.6 12.6M3.4 12.6 4.7 11.3M11.3 4.7 12.6 3.4"
        stroke="currentColor"
        stroke-width="1.3"
        stroke-linecap="round"
      />
      <circle cx="8" cy="8" r="4.6" fill="none" stroke="currentColor" stroke-width="1.3" />
    </template>

    <template v-else-if="name === 'search'">
      <circle cx="7" cy="7" r="4.3" fill="none" stroke="currentColor" stroke-width="1.4" />
      <path d="M10.2 10.2 14 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
    </template>

    <template v-else-if="name === 'plus'">
      <path d="M8 3V13M3 8H13" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
    </template>

    <template v-else-if="name === 'pin'">
      <path d="M6 2H10L9.4 6.2L12 8.6V9.6H4V8.6L6.6 6.2Z" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round" />
      <path d="M8 9.6V14.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
    </template>

    <template v-else-if="name === 'close'">
      <path d="M4 4 12 12M12 4 4 12" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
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
