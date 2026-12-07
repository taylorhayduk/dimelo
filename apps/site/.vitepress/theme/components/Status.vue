<script setup lang="ts">
// <Status state="done|wip|next" /> marks how far a tutorial step has been built.
const props = defineProps<{ state: 'done' | 'wip' | 'next' }>()
const label = { done: 'Built', wip: 'In progress', next: 'Coming next' }[props.state]
</script>

<template>
  <span class="status" :class="`status-${state}`">{{ label }}</span>
</template>
