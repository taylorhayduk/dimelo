<script setup lang="ts">
// <Screenshot name="blueprint-sync" caption="Blueprint sync in the dashboard" />
// Shows docs/public/screenshots/<name>.png once it exists, and a labelled
// placeholder until then, so a missing image never breaks the build.
import { ref, computed } from 'vue'
import { withBase } from 'vitepress'

const props = defineProps<{ name: string; caption: string; ext?: string }>()
const failed = ref(false)
const src = computed(() => withBase(`/screenshots/${props.name}.${props.ext ?? 'png'}`))
</script>

<template>
  <figure class="shot">
    <img v-if="!failed" :src="src" :alt="caption" loading="lazy" @error="failed = true" />
    <div v-else class="shot-placeholder" role="img" :aria-label="`Screenshot to come: ${caption}`">
      <span class="shot-icon">📸</span>
      <strong>Screenshot to come</strong>
      <span>{{ caption }}</span>
      <code>docs/public/screenshots/{{ name }}.{{ ext ?? 'png' }}</code>
    </div>
    <figcaption v-if="!failed">{{ caption }}</figcaption>
  </figure>
</template>
