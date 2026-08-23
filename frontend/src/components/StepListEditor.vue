<script setup>
// Editor for one action's step list ([{ name, cwd, command }]) — used for the Test/Build/Deploy/
// Start rail sections in RepoEditModal.vue. An empty list means "no override" (see
// docs/actions.md's resolution chain): for test/build that falls through to the stack default,
// which this component previews read-only via `previewSteps` so editing still feels grounded in
// what's actually configured to run right now, not a blank slate.
const props = defineProps({
  modelValue: { type: Array, required: true }, // [{ name, cwd, command }]
  previewSteps: { type: Array, default: () => [] }, // resolved steps shown when modelValue is empty
  emptyHint: { type: String, default: 'No steps configured — add one below.' },
});
const emit = defineEmits(['update:modelValue']);

function update(mutate) {
  const next = props.modelValue.map((s) => ({ ...s }));
  mutate(next);
  emit('update:modelValue', next);
}

function addStep() {
  update((next) => next.push({ name: '', cwd: '/', command: '' }));
}

function removeStep(i) {
  update((next) => next.splice(i, 1));
}

function moveStep(i, dir) {
  const j = i + dir;
  if (j < 0 || j >= props.modelValue.length) return;
  update((next) => {
    const tmp = next[i];
    next[i] = next[j];
    next[j] = tmp;
  });
}

function patchStep(i, field, value) {
  update((next) => {
    next[i] = { ...next[i], [field]: value };
  });
}
</script>

<template>
  <div class="step-editor">
    <div v-if="modelValue.length === 0 && previewSteps.length > 0" class="step-preview">
      <p class="step-preview-label">Currently runs (from the stack default):</p>
      <div v-for="(s, i) in previewSteps" :key="i" class="step-preview-row">
        <span class="step-preview-cwd">{{ s.cwd }}</span>
        <code class="step-preview-command">{{ s.command }}</code>
      </div>
      <p class="step-preview-hint">Add a step below to replace this with your own command(s).</p>
    </div>
    <p v-else-if="modelValue.length === 0" class="step-empty">{{ emptyHint }}</p>

    <div v-if="modelValue.length" class="step-list">
      <div v-for="(step, i) in modelValue" :key="i" class="step-row">
        <div class="step-row-top">
          <span class="step-index">{{ i + 1 }}</span>
          <input
            class="step-name"
            type="text"
            :value="step.name"
            placeholder="name"
            @input="patchStep(i, 'name', $event.target.value)"
          />
          <input
            class="step-cwd"
            type="text"
            :value="step.cwd"
            placeholder="/"
            @input="patchStep(i, 'cwd', $event.target.value)"
          />
          <span class="step-row-controls">
            <button
              type="button"
              class="step-move"
              :disabled="i === 0"
              title="Move up"
              @click="moveStep(i, -1)"
            >↑</button>
            <button
              type="button"
              class="step-move"
              :disabled="i === modelValue.length - 1"
              title="Move down"
              @click="moveStep(i, 1)"
            >↓</button>
            <button type="button" class="step-remove" title="Remove" @click="removeStep(i)">×</button>
          </span>
        </div>
        <input
          class="step-command"
          type="text"
          :value="step.command"
          placeholder="npm run build"
          @input="patchStep(i, 'command', $event.target.value)"
        />
      </div>
    </div>

    <button type="button" class="ghost small step-add" @click="addStep">+ Add step</button>
  </div>
</template>

<style scoped>
.step-editor {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.step-preview {
  background: rgba(179, 146, 104, 0.1);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 12px;
}

.step-preview-label {
  margin: 0 0 6px;
  font: 600 10.5px var(--font-sans);
  letter-spacing: 0.5px;
  text-transform: uppercase;
  color: var(--muted);
}

.step-preview-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 2px 0;
}

.step-preview-cwd {
  flex: none;
  font: 500 11.5px ui-monospace, 'IBM Plex Mono', monospace;
  color: var(--accent);
  min-width: 40px;
}

.step-preview-command {
  font: 400 12.5px ui-monospace, 'IBM Plex Mono', monospace;
  color: var(--ink);
}

.step-preview-hint {
  margin: 8px 0 0;
  font: 400 11.5px var(--font-sans);
  color: var(--muted);
  font-style: italic;
}

.step-empty {
  margin: 0;
  font: 400 12px var(--font-sans);
  color: var(--muted);
  font-style: italic;
}

.step-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.step-row {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  background: #fff;
}

.step-row-top {
  display: flex;
  align-items: center;
  gap: 6px;
}

.step-index {
  flex: none;
  font: 600 11px var(--font-sans);
  color: var(--muted);
  width: 14px;
}

.step-name {
  flex: 1;
  min-width: 0;
  font: 500 12.5px var(--font-sans);
}

.step-cwd {
  flex: none;
  width: 92px;
  font: 400 12px ui-monospace, 'IBM Plex Mono', monospace;
}

.step-row input {
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 6px 8px;
  color: var(--body-text);
  background: var(--card-bg);
}

.step-command {
  width: 100%;
  font: 400 12.5px ui-monospace, 'IBM Plex Mono', monospace;
}

.step-row-controls {
  flex: none;
  display: flex;
  align-items: center;
  gap: 2px;
}

.step-move,
.step-remove {
  border: none;
  background: none;
  color: var(--muted);
  cursor: pointer;
  line-height: 1;
  padding: 3px 5px;
  font-size: 13px;
  border-radius: 5px;
}

.step-move:hover:not(:disabled) {
  background: rgba(179, 146, 104, 0.14);
  color: var(--ink);
}

.step-move:disabled {
  opacity: 0.35;
  cursor: default;
}

.step-remove {
  font-size: 16px;
}

.step-remove:hover {
  color: var(--critical);
}

.step-add {
  align-self: flex-start;
  font: 600 12px var(--font-sans);
  border-radius: 7px;
  padding: 8px 14px;
  cursor: pointer;
  background: transparent;
  border: 1px solid #c4b69e;
  color: var(--ink);
}

.step-add:hover {
  background: rgba(179, 146, 104, 0.14);
}
</style>
