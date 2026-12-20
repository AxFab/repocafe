<script setup>
import { computed, nextTick, reactive, ref, watch } from 'vue';
import StepListEditor from './StepListEditor.vue';

const props = defineProps({
  modelValue: { type: Boolean, required: true }, // open/closed
  repo: { type: Object, required: true },
  namespaces: { type: Array, default: () => [] },
  stacks: { type: Array, default: () => [] },
});
const emit = defineEmits(['update:modelValue', 'save']);

const PRIORITIES = [
  { value: 'pinned', label: 'Pinned — always at the top' },
  { value: 'normal', label: 'Normal' },
  { value: 'low', label: 'Low — sorted last' },
];
const BUILTIN_ACTIONS = ['test', 'build', 'deploy', 'start'];
// Same rule as the main process (isValidActionName in electron/lib/patch-validation.js).
const ACTION_NAME = /^[a-z][a-z0-9-]{0,23}$/;
const RESERVED = ['push', 'fetch', 'pull', 'fast-forward'];

// Mirrors the app's own sidebar nav — a left rail so this form can grow (test/build/deploy/start
// step-list editors alongside the simpler fields) without becoming one long scroll of unrelated
// sections. Each item shows just its own section; About/Tracked Paths/Remotes existed before as
// flat fields, the four action sections are new.
const FIXED_RAIL = [
  { key: 'about', label: 'About' },
  { key: 'paths', label: 'Tracked Paths & Stack' },
  { key: 'remotes', label: 'Remotes' },
];
const label = (key) => key.charAt(0).toUpperCase() + key.slice(1);

// The four built-in actions, then the repo's custom ones (pack, bench…), in the order the main
// process listed them. `removedActions` remembers custom actions deleted in this edit so Save can
// clear them.
const actionKeys = ref([...BUILTIN_ACTIONS]);
const removedActions = ref([]);
const RAIL_ITEMS = computed(() => [
  ...FIXED_RAIL,
  ...actionKeys.value.map((key) => ({ key, label: label(key), custom: !BUILTIN_ACTIONS.includes(key) })),
]);
const addingAction = ref(false);
const newActionName = ref('');
const newActionError = ref('');
const newActionInput = ref(null);

// The repo's .repocafe.json (see electron/lib/repo-config.js): when it exists and parses, paths
// and actions are saved there; otherwise they can be moved there with the checkbox in the footer.
const repoFile = computed(() => props.repo.repoConfig ?? { present: false, file: '.repocafe.json' });
const savesToFile = computed(() => (repoFile.value.present && !repoFile.value.error) || draft.storeInRepo);

const EMPTY_HINTS = {
  test: 'No test steps configured, and this stack has no default. Add one below to enable Test for this repo.',
  build: 'No build steps configured, and this stack has no default. Add one below to enable Build for this repo.',
  deploy: 'No deploy steps configured for this repo — there’s no stack default for deploy. Add one below.',
  start: 'No start steps configured yet — add the commands that bring this repo up (dev servers, watchers).',
  custom: 'No steps yet — add one below.',
};

const activeSection = ref('about');

const draft = reactive({
  namespace: 'default',
  priority: 'normal',
  archived: false,
  notes: '',
  trackedPaths: ['/'],
  pathStacks: {}, // path -> manual stack override (''  = keep auto-detecting)
  remoteChecks: {}, // name -> boolean, initialized from repo.remotes[].checked
  actionOverrides: { test: [], build: [], deploy: [], start: [] }, // action -> [{name,cwd,command}]
  storeInRepo: false,
});
const firstInput = ref(null);
const newPath = ref('');

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return;
    activeSection.value = 'about';
    draft.namespace = props.repo.namespace || 'default';
    draft.priority = props.repo.priority || 'normal';
    draft.archived = !!props.repo.archived;
    draft.notes = props.repo.notes || '';
    draft.trackedPaths = [...(props.repo.trackedPaths?.length ? props.repo.trackedPaths : ['/'])];
    draft.pathStacks = Object.fromEntries(
      draft.trackedPaths.map((p) => [p, props.repo.pathStacks?.[p] || ''])
    );
    newPath.value = '';
    draft.remoteChecks = Object.fromEntries(
      (props.repo.remotes ?? []).map((r) => [r.name, r.checked])
    );
    actionKeys.value = [
      ...new Set([
        ...BUILTIN_ACTIONS,
        ...Object.keys(props.repo.actions ?? {}),
        ...Object.keys(props.repo.actionOverrides ?? {}),
      ]),
    ];
    removedActions.value = [];
    addingAction.value = false;
    draft.storeInRepo = false;
    draft.actionOverrides = Object.fromEntries(
      actionKeys.value.map((key) => [
        key,
        (props.repo.actionOverrides?.[key] ?? []).map((s) => ({ ...s })),
      ])
    );
    requestAnimationFrame(() => firstInput.value?.select());
  }
);

function remoteSummary(r) {
  if (!r.hasBranch) return 'no matching branch yet';
  const bits = [];
  if (r.ahead > 0) bits.push(`${r.ahead} ahead`);
  if (r.behind > 0) bits.push(`${r.behind} behind`);
  return bits.length ? bits.join(', ') : 'up to date';
}

/** The last auto-detected stack for a tracked path (used as the input's placeholder), or
 *  'unknown' for a path that hasn't been scanned yet (e.g. just added, not saved). */
function detectedStackFor(p) {
  const match = props.repo.pathStatuses?.find((ps) => ps.path === p);
  return match?.detectedStack && match.detectedStack !== 'unknown' ? match.detectedStack : 'unknown';
}

// What each action currently resolves to (override, stack default, or nothing) — shown read-only
// in StepListEditor when the repo has no explicit override for that action yet, so editing still
// starts from "what actually runs today" instead of a blank slate. See docs/actions.md.
function previewFor(key) {
  return props.repo.actions?.[key] ?? [];
}

// Rail items for the four action sections get a small dot when this repo currently has an
// explicit override saved for that action — a quick "this one's customized" signal without
// having to click into every section.
const railHasOverride = computed(() =>
  Object.fromEntries(actionKeys.value.map((key) => [key, (draft.actionOverrides[key]?.length ?? 0) > 0]))
);

async function startAddAction() {
  addingAction.value = true;
  newActionName.value = '';
  newActionError.value = '';
  await nextTick();
  newActionInput.value?.focus();
}

function confirmAddAction() {
  if (!addingAction.value) return; // already confirmed or cancelled (Esc) — blur fires afterwards
  const key = newActionName.value.trim().toLowerCase();
  if (!key) {
    addingAction.value = false;
    return;
  }
  if (!ACTION_NAME.test(key)) {
    newActionError.value = 'Lowercase letters, digits and dashes, starting with a letter.';
    return;
  }
  if (RESERVED.includes(key) || actionKeys.value.includes(key)) {
    newActionError.value = `“${key}” already exists.`;
    return;
  }
  actionKeys.value.push(key);
  removedActions.value = removedActions.value.filter((k) => k !== key);
  draft.actionOverrides[key] = [];
  addingAction.value = false;
  activeSection.value = key;
}

function removeAction(key) {
  actionKeys.value = actionKeys.value.filter((k) => k !== key);
  delete draft.actionOverrides[key];
  if (!removedActions.value.includes(key)) removedActions.value.push(key);
  activeSection.value = 'about';
}

// Mirrors the main process's normalization (normalizeSubpath in electron/lib/patch-validation.js)
// so the list looks right before Save — the main process is still the authority and
// re-validates/rejects '..' traversal etc.
function normalizeSubpath(input) {
  const trimmed = input.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (trimmed === '') return '/';
  const segments = trimmed.split('/').filter(Boolean);
  if (segments.some((seg) => seg === '..' || seg === '.')) return null;
  return '/' + segments.join('/');
}

function addPath() {
  const norm = normalizeSubpath(newPath.value);
  if (norm === null) return; // invalid (e.g. contains '..') — silently ignored, server would reject too
  if (!draft.trackedPaths.includes(norm)) {
    draft.trackedPaths.push(norm);
    if (!(norm in draft.pathStacks)) draft.pathStacks[norm] = '';
  }
  newPath.value = '';
}

function removePath(p) {
  draft.trackedPaths = draft.trackedPaths.filter((tp) => tp !== p);
  delete draft.pathStacks[p];
}

function close() {
  emit('update:modelValue', false);
}

function save() {
  emit('save', {
    namespace: draft.namespace.trim() || 'default',
    priority: draft.priority,
    archived: draft.archived,
    notes: draft.notes,
    // Every field below must end up as a PLAIN object/array/string with no Vue reactive Proxy
    // anywhere inside it. `draft` is a Vue reactive() object, so anything read off it — arrays,
    // nested objects, and any object nested inside THOSE — comes back Proxy-wrapped, recursively,
    // no matter what was originally assigned there. Electron's contextBridge/IPC sends this whole
    // payload to the main process via the structured clone algorithm, which cannot clone a Proxy
    // at all: it throws "An object could not be cloned." (not a validation error, and not
    // specific to which field it was), the IPC call rejects, and since nothing here awaits or
    // catches that rejection the modal already closed as if the save succeeded. Primitives
    // (namespace/priority/notes) are naturally exempt — Vue never wraps primitive values — but
    // every array/object below needs an explicit deep-enough copy, not just a shallow one: a
    // one-level `.filter()`/`.map()`/spread only rebuilds the outer array or object shell, and
    // still hands back the same Proxy-wrapped elements/values it contained.
    trackedPaths: [...draft.trackedPaths], // array of plain strings — one level is enough
    pathStacks: { ...draft.pathStacks }, // object of plain strings — one level is enough
    uncheckedRemotes: Object.entries(draft.remoteChecks)
      .filter(([, checked]) => !checked)
      .map(([name]) => name), // Object.entries keys are always plain strings
    // Only sent when it's actually asked for: once the file exists the main process uses it anyway.
    ...(draft.storeInRepo ? { storeInRepo: true } : {}),
    actionOverrides: Object.fromEntries([
      // A custom action deleted in this edit is sent as [] so its stored steps are cleared too.
      ...removedActions.value.map((key) => [key, []]),
      ...actionKeys.value.map((key) => [
        key,
        // Each step is itself an object ({name, cwd, command}), so filtering the array isn't
        // enough — every surviving step needs rebuilding into a plain object too, or the ones
        // that pass the filter are still the reactive proxies draft.actionOverrides holds them
        // as. Drop rows with no command rather than send something the server would reject —
        // matches the silent-ignore pattern already used for an invalid tracked path above.
        draft.actionOverrides[key]
          .filter((s) => s.command.trim())
          .map((s) => ({ name: s.name, cwd: s.cwd, command: s.command })),
      ]),
    ]),
  });
  close();
}
</script>

<template>
  <div v-if="modelValue" class="edit-backdrop" @click.self="close">
    <div class="edit-modal">
      <h3>Edit {{ repo.name }}</h3>
      <p class="edit-hint">{{ repo.relativePath }}</p>

      <div class="edit-body">
        <nav class="edit-rail">
          <button
            v-for="item in RAIL_ITEMS"
            :key="item.key"
            class="rail-item"
            :class="{ active: activeSection === item.key }"
            @click="activeSection = item.key"
          >
            {{ item.label }}
            <span v-if="railHasOverride[item.key]" class="rail-dot" title="Custom override set"></span>
          </button>
          <div v-if="addingAction" class="rail-add">
            <input
              ref="newActionInput"
              v-model="newActionName"
              placeholder="pack, bench…"
              spellcheck="false"
              @keydown.enter.prevent="confirmAddAction"
              @keydown.esc.prevent="addingAction = false"
              @blur="confirmAddAction"
            />
            <span v-if="newActionError" class="rail-add-error">{{ newActionError }}</span>
          </div>
          <button v-else class="rail-item rail-new" @click="startAddAction">+ New action</button>
        </nav>

        <div class="edit-panel">
          <section v-if="activeSection === 'about'" class="panel-section">
            <div class="field">
              <label for="edit-namespace">Namespace</label>
              <input
                id="edit-namespace"
                ref="firstInput"
                v-model="draft.namespace"
                type="text"
                list="edit-namespace-options"
                placeholder="default"
              />
              <datalist id="edit-namespace-options">
                <option v-for="ns in namespaces" :key="ns" :value="ns" />
              </datalist>
            </div>

            <div class="field">
              <label for="edit-priority">Priority</label>
              <select id="edit-priority" v-model="draft.priority">
                <option v-for="p in PRIORITIES" :key="p.value" :value="p.value">{{ p.label }}</option>
              </select>
            </div>

            <div class="field">
              <label class="archive-toggle">
                <input v-model="draft.archived" type="checkbox" />
                <span>
                  Archived
                  <small>Hidden from every list and from Fetch all / Pull. Still shown in At risk if
                  it holds work that exists only on this machine.</small>
                </span>
              </label>
            </div>

            <div class="field">
              <label for="edit-notes">Notes</label>
              <textarea
                id="edit-notes"
                v-model="draft.notes"
                rows="4"
                placeholder="Waiting for review…"
              ></textarea>
            </div>
          </section>

          <section v-else-if="activeSection === 'paths'" class="panel-section">
            <p v-if="savesToFile" class="storage-note">
              Saved in <code>{{ repoFile.file }}</code> in the repo — commit it to share these settings.
            </p>
            <p v-else-if="repoFile.error" class="storage-note error">{{ repoFile.error }}</p>
            <div class="field">
              <label>Tracked paths &amp; stack</label>
              <p class="field-hint">Status dots are shown per path below, each with its own auto-detected stack — override one by typing over its placeholder, or leave it blank to keep auto-detecting.</p>
              <div class="path-stack-list">
                <div v-for="p in draft.trackedPaths" :key="p" class="path-stack-row">
                  <span class="path-stack-label">{{ p }}</span>
                  <input
                    v-model="draft.pathStacks[p]"
                    type="text"
                    list="edit-stack-options"
                    :placeholder="`${detectedStackFor(p)} (auto)`"
                  />
                  <button class="path-remove" type="button" @click="removePath(p)" title="Remove">×</button>
                </div>
                <p v-if="draft.trackedPaths.length === 0" class="path-empty">No tracked paths — nothing will be shown.</p>
              </div>
              <datalist id="edit-stack-options">
                <option v-for="s in stacks" :key="s" :value="s" />
              </datalist>
              <div class="path-add">
                <input
                  v-model="newPath"
                  type="text"
                  placeholder="frontend"
                  @keydown.enter.prevent="addPath"
                />
                <button type="button" class="ghost small" @click="addPath">Add</button>
              </div>
            </div>
          </section>

          <section v-else-if="activeSection === 'remotes'" class="panel-section">
            <div class="field">
              <label>Remotes</label>
              <p class="field-hint">Uncheck a remote to leave it out of the "needs a push" status check.</p>
              <div v-if="repo.remotes?.length" class="remote-list">
                <label v-for="r in repo.remotes" :key="r.name" class="remote-row">
                  <input type="checkbox" v-model="draft.remoteChecks[r.name]" />
                  <span class="remote-name">{{ r.name }}</span>
                  <span class="remote-url">{{ r.url }}</span>
                  <span class="remote-summary">{{ remoteSummary(r) }}</span>
                </label>
              </div>
              <p v-else class="path-empty">No remotes configured for this repo.</p>
            </div>
          </section>

          <section v-else class="panel-section">
            <p v-if="savesToFile" class="storage-note">
              Saved in <code>{{ repoFile.file }}</code> in the repo — commit it to share these settings.
            </p>
            <p v-else-if="repoFile.error" class="storage-note error">{{ repoFile.error }}</p>
            <div class="field">
              <div class="section-head">
                <label>{{ label(activeSection) }}</label>
                <button
                  v-if="!BUILTIN_ACTIONS.includes(activeSection)"
                  type="button"
                  class="link-danger"
                  @click="removeAction(activeSection)"
                >Remove action</button>
              </div>
              <p v-if="activeSection !== 'start'" class="field-hint">
                Steps run in order, stopping at the first failure.
              </p>
              <p v-else class="field-hint">
                Steps run together and stay up until stopped.
              </p>
              <StepListEditor
                v-model="draft.actionOverrides[activeSection]"
                :preview-steps="previewFor(activeSection)"
                :empty-hint="EMPTY_HINTS[activeSection] ?? EMPTY_HINTS.custom"
              />
            </div>
          </section>
        </div>
      </div>

      <div class="edit-actions">
        <label v-if="!repoFile.present" class="store-in-repo" title="Tracked paths, stacks and action steps go to a file in the repo instead of this machine's database">
          <input v-model="draft.storeInRepo" type="checkbox" />
          Save paths &amp; actions in the repo (<code>.repocafe.json</code>)
        </label>
        <button class="ghost" @click="close">Cancel</button>
        <button class="solid" @click="save">Save</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.edit-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(45, 32, 22, 0.35);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 50;
}

.edit-modal {
  width: 680px;
  max-width: 92vw;
  max-height: 85vh;
  background: var(--card-bg);
  border-radius: 12px;
  padding: 24px 26px 20px;
  box-shadow: 0 16px 40px rgba(45, 32, 22, 0.28);
  display: flex;
  flex-direction: column;
}

.edit-modal h3 {
  margin: 0 0 2px;
  font: 400 21px var(--font-serif);
  color: var(--ink);
}

.edit-hint {
  margin: 0 0 16px;
  font: 400 12px var(--font-sans);
  color: var(--muted);
}

.edit-body {
  display: flex;
  gap: 20px;
  min-height: 0;
  flex: 1;
}

.edit-rail {
  flex: none;
  width: 168px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  background: var(--sidebar-bg);
  border-radius: 10px;
  padding: 10px;
}

.rail-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font: 500 12.5px var(--font-sans);
  color: var(--sidebar-muted);
  background: none;
  border: none;
  border-radius: 7px;
  padding: 8px 10px;
  cursor: pointer;
  text-align: left;
}

.rail-item.active {
  color: var(--sidebar-text);
  background: rgba(244, 240, 232, 0.1);
}

.rail-item:hover:not(.active) {
  color: var(--sidebar-text);
}

.rail-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
}

.edit-panel {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  padding: 2px 4px 2px 2px;
}

.panel-section {
  display: flex;
  flex-direction: column;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-bottom: 14px;
}

.field label {
  font: 600 10.5px var(--font-sans);
  letter-spacing: 0.6px;
  text-transform: uppercase;
  color: var(--muted);
}

.field input,
.field select,
.field textarea {
  width: 100%;
  font: 400 13px var(--font-sans);
  color: var(--body-text);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 9px 12px;
  background: #fff;
}

.field select {
  cursor: pointer;
}

.field textarea {
  resize: vertical;
}

.field-hint {
  margin: 0;
  font: 400 11.5px var(--font-sans);
  color: var(--muted);
  line-height: 1.4;
}

.path-stack-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 2px;
}

.path-stack-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.path-stack-label {
  flex: none;
  width: 84px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: 500 12px ui-monospace, 'IBM Plex Mono', monospace;
  color: var(--ink);
  background: rgba(179, 146, 104, 0.14);
  border-radius: 7px;
  padding: 5px 8px;
}

.path-stack-row input {
  flex: 1;
  width: auto;
  min-width: 0;
}

.path-remove {
  flex: none;
  border: none;
  background: none;
  color: var(--muted);
  cursor: pointer;
  font-size: 16px;
  line-height: 1;
  padding: 0 2px;
}

.path-remove:hover {
  color: var(--critical);
}

.path-empty {
  font: 400 12px var(--font-sans);
  color: var(--muted);
  font-style: italic;
}

.path-add {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}

.path-add input {
  flex: 1;
}

.remote-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 2px;
}

label.remote-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 6px 2px;
  cursor: pointer;
  text-transform: none; /* .field label (above) sets uppercase for form field labels — this
                            <label> wraps a remote row, not a field caption, so opt back out. */
}

.remote-row input {
  width: auto;
  flex: none;
  margin-top: 2px;
}

.remote-name {
  font: 600 12.5px var(--font-sans);
  color: var(--ink);
  flex: none;
}

.remote-url {
  font: 400 11.5px ui-monospace, 'IBM Plex Mono', monospace;
  color: var(--muted);
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.remote-summary {
  font: 500 11px var(--font-sans);
  color: var(--accent);
  flex: none;
}

.archive-toggle {
  display: flex !important;
  gap: 9px;
  align-items: flex-start;
  text-transform: none !important;
  letter-spacing: 0 !important;
  font: 500 13px var(--font-sans) !important;
  color: var(--body-text) !important;
  cursor: pointer;
}

.archive-toggle input {
  width: auto !important;
  margin-top: 3px;
}

.archive-toggle small {
  display: block;
  margin-top: 2px;
  font: 400 11.5px var(--font-sans);
  color: var(--muted);
  line-height: 1.4;
}

.store-in-repo {
  margin-right: auto;
  display: flex;
  align-items: center;
  gap: 7px;
  font: 400 12px var(--font-sans);
  color: var(--body-text);
  cursor: pointer;
}

.store-in-repo code,
.storage-note code {
  font: 400 11.5px ui-monospace, 'IBM Plex Mono', monospace;
}

.storage-note {
  margin: 0 0 14px;
  padding: 8px 11px;
  border-radius: 8px;
  background: rgba(179, 146, 104, 0.14);
  font: 400 12px var(--font-sans);
  color: var(--body-text);
  line-height: 1.4;
}

.storage-note.error {
  background: rgba(155, 60, 30, 0.1);
  color: var(--critical);
}

.section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.link-danger {
  border: none;
  background: none;
  padding: 0;
  font: 500 11.5px var(--font-sans);
  color: var(--critical);
  cursor: pointer;
}

.rail-new {
  color: var(--accent);
  margin-top: 4px;
}

.rail-add {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 4px;
}

.rail-add input {
  width: 100%;
  font: 400 12px ui-monospace, 'IBM Plex Mono', monospace;
  color: var(--sidebar-text);
  background: rgba(244, 240, 232, 0.08);
  border: 1px solid rgba(244, 240, 232, 0.25);
  border-radius: 6px;
  padding: 6px 8px;
  outline: none;
}

.rail-add-error {
  font: 400 10.5px var(--font-sans);
  color: #e8a27f;
  line-height: 1.3;
}

.edit-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
  flex: none;
}

.ghost,
.solid {
  font: 600 12px var(--font-sans);
  border-radius: 7px;
  padding: 8px 16px;
  cursor: pointer;
}

.ghost {
  background: transparent;
  border: 1px solid #c4b69e;
  color: var(--ink);
}

.solid {
  background: var(--ink);
  border: none;
  color: var(--ivory);
}

.ghost.small {
  padding: 8px 14px;
}
</style>
