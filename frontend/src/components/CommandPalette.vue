<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import Icon from './Icon.vue';
import { useRepos } from '../composables/useRepos.js';
import { useSettings } from '../composables/useSettings.js';
import { bestScore } from '../lib/fuzzy.js';

// ⌘K / Ctrl+K: jump to any repo by typing a few letters of its name or path, and open it.
//   ↵ editor · ⌘/Ctrl ↵ terminal · ⇧↵ file manager · ⌥/Alt ↵ web page (first remote with a portal)
const props = defineProps({ modelValue: { type: Boolean, required: true } });
const emit = defineEmits(['update:modelValue', 'command']);

const { repos } = useRepos();
const { settings, openRepo, openRemote, webRemotes } = useSettings();

const isMac = computed(() => settings.value?.platform === 'darwin');

const query = ref('');
const selected = ref(0);
const input = ref(null);
const list = ref(null);

const COMMANDS = [
  { kind: 'command', key: 'scan', label: 'Scan now', hint: 'Rescan every folder' },
  { kind: 'command', key: 'settings', label: 'Settings', hint: 'Folders, editor, terminal, portals' },
];

const MAX_RESULTS = 60;

const results = computed(() => {
  const q = query.value.trim();
  if (!q) {
    // No query: most recently committed first — usually what you were just working on.
    const recent = [...repos.value]
      .filter((r) => !r.archived)
      .sort((a, b) => (b.lastCommitDate ?? '').localeCompare(a.lastCommitDate ?? ''))
      .slice(0, MAX_RESULTS)
      .map((repo) => ({ kind: 'repo', repo }));
    return [...recent, ...COMMANDS];
  }
  const scoredRepos = repos.value
    .map((repo) => ({
      kind: 'repo',
      repo,
      score: bestScore(q, [repo.name, repo.relativePath, repo.namespace]),
    }))
    .filter((r) => r.score !== null)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_RESULTS);
  const scoredCommands = COMMANDS.filter((c) => bestScore(q, [c.label]) !== null);
  return [...scoredRepos, ...scoredCommands];
});

watch(results, () => (selected.value = 0));

watch(
  () => props.modelValue,
  async (open) => {
    if (!open) return;
    query.value = '';
    selected.value = 0;
    await nextTick();
    input.value?.focus();
  }
);

function close() {
  emit('update:modelValue', false);
}

function scrollSelectedIntoView() {
  nextTick(() => list.value?.querySelector('.item.selected')?.scrollIntoView({ block: 'nearest' }));
}

function move(delta) {
  const n = results.value.length;
  if (!n) return;
  selected.value = (selected.value + delta + n) % n;
  scrollSelectedIntoView();
}

function firstWebRemote(repo) {
  return webRemotes(repo)[0];
}

function run(item, event = {}) {
  if (!item) return;
  close();
  if (item.kind === 'command') {
    emit('command', item.key);
    return;
  }
  const { repo } = item;
  if (event.altKey) {
    const remote = firstWebRemote(repo);
    if (remote) openRemote(repo.path, remote.name);
    return;
  }
  if (event.metaKey || event.ctrlKey) return openRepo(repo.path, 'terminal');
  if (event.shiftKey || !settings.value?.openWith.editor) return openRepo(repo.path, 'files');
  return openRepo(repo.path, 'editor');
}

function onKeydown(e) {
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    move(1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    move(-1);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    run(results.value[selected.value], e);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    close();
  }
}
</script>

<template>
  <div v-if="modelValue" class="palette-backdrop" @mousedown.self="close">
    <div class="palette" role="dialog" aria-label="Open a repository">
      <div class="palette-input">
        <Icon name="search" class="search-icon" />
        <input
          ref="input"
          v-model="query"
          placeholder="Open a repo…"
          spellcheck="false"
          autocomplete="off"
          @keydown="onKeydown"
        />
        <kbd>esc</kbd>
      </div>

      <ul ref="list" class="palette-list">
        <li
          v-for="(item, i) in results"
          :key="item.kind === 'repo' ? item.repo.path : `cmd-${item.key}`"
          class="item"
          :class="{ selected: i === selected, command: item.kind === 'command' }"
          @mousemove="selected = i"
          @click="run(item, $event)"
        >
          <template v-if="item.kind === 'repo'">
            <span class="item-name">{{ item.repo.name }}</span>
            <span class="item-path">{{ item.repo.relativePath }}</span>
            <span class="item-ns">{{ item.repo.archived ? 'archived' : item.repo.namespace }}</span>
          </template>
          <template v-else>
            <Icon :name="item.key === 'settings' ? 'gear' : 'search'" class="cmd-icon" />
            <span class="item-name">{{ item.label }}</span>
            <span class="item-path">{{ item.hint }}</span>
          </template>
        </li>
        <li v-if="results.length === 0" class="empty">No repo matches “{{ query }}”.</li>
      </ul>

      <div class="palette-foot">
        <span><kbd>↵</kbd> {{ settings?.openWith.editor ? 'editor' : 'file manager' }}</span>
        <span v-if="settings?.openWith.terminal"><kbd>{{ isMac ? '⌘↵' : 'Ctrl ↵' }}</kbd> terminal</span>
        <span><kbd>⇧↵</kbd> files</span>
        <span><kbd>{{ isMac ? '⌥↵' : 'Alt ↵' }}</kbd> web page</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.palette-backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: rgba(45, 32, 22, 0.32);
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding-top: 12vh;
}

.palette {
  width: 600px;
  max-width: 92vw;
  background: var(--card-bg);
  border-radius: 12px;
  box-shadow: 0 18px 48px rgba(45, 32, 22, 0.32);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.palette-input {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--border);
}

.search-icon {
  color: var(--accent);
  font-size: 16px;
}

.palette-input input {
  flex: 1;
  border: none;
  outline: none;
  background: transparent;
  font: 400 17px var(--font-sans);
  color: var(--ink);
}

kbd {
  font: 500 10.5px var(--font-sans);
  color: var(--muted);
  border: 1px solid var(--border);
  border-bottom-width: 2px;
  border-radius: 4px;
  padding: 0 5px;
  background: #fff;
}

.palette-list {
  list-style: none;
  margin: 0;
  padding: 6px;
  max-height: 52vh;
  overflow-y: auto;
}

.item {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 7px;
  cursor: pointer;
}

.item.selected {
  background: rgba(179, 146, 104, 0.18);
}

.item-name {
  font: 400 15px var(--font-serif);
  color: var(--ink);
  flex: none;
}

.item-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: 400 11.5px ui-monospace, 'IBM Plex Mono', monospace;
  color: var(--muted);
}

.item.command .item-path {
  font-family: var(--font-sans);
}

.item-ns {
  flex: none;
  font: 500 11px var(--font-sans);
  color: var(--accent);
}

.cmd-icon {
  color: var(--accent);
  align-self: center;
}

.empty {
  padding: 14px 10px;
  font: 400 13px var(--font-sans);
  color: var(--muted);
}

.palette-foot {
  display: flex;
  gap: 16px;
  padding: 9px 16px;
  border-top: 1px solid var(--border);
  font: 400 11.5px var(--font-sans);
  color: var(--muted);
}
</style>
