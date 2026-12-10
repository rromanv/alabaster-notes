<script setup lang="ts">
// Script setup avoids injecting @vitejs/plugin-vue's export-helper virtual module.
</script>

<template>
  <svg viewBox="0 0 128 128" fill="none" aria-hidden="true" data-testid="brand-mark">
    <rect
      x="1.5"
      y="1.5"
      width="125"
      height="125"
      rx="27"
      stroke-width="2"
      class="fill-primary stroke-primary dark:fill-card dark:stroke-border"
    />
    <path
      d="M65.2 50.5V23c0-2 2.1-3.3 4-2.5 8.6 3.5 16 9.3 17.6 17.8.7 3.8-3 5.8-5.7 2.7-3.9-4.5-7.8-7.2-11.3-8.2v17.7z"
      class="fill-bridge"
    />
    <ellipse
      cx="61"
      cy="52.5"
      rx="9.2"
      ry="6.6"
      transform="rotate(-20 61 52.5)"
      class="fill-bridge"
    />
    <path
      d="M52.5 63h23c2 0 3 2.3 1.5 3.8L72.5 71c-.7.7-.8 1.8-.2 2.6 8.4 4.4 13.5 11.4 12.1 20.6C83 103.2 75.2 108 64 108s-19-4.8-20.4-13.8c-1.4-9.2 3.7-16.2 12.1-20.6.6-.8.5-1.9-.2-2.6L51 66.8c-1.5-1.5-.5-3.8 1.5-3.8Z"
      class="fill-background dark:fill-primary"
    />
    <path
      d="M46.5 90q17.5 5.2 35 0"
      stroke-width="3.2"
      stroke-linecap="round"
      class="stroke-bridge dark:stroke-background/50"
    />
  </svg>
</template>
