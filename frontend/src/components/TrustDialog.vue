<script setup>
import { computed, ref } from 'vue';
import { useSession } from '../composables/useSession.js';
import { useRepos } from '../composables/useRepos.js';

// Shown when an action's commands come from a repo's .repocafe.json and that version of the file
// hasn't been approved yet. Lists every command the file defines — not just the one clicked —
// since approving covers the whole file until it changes.
const { trustRequest, approveTrustRequest } = useSession();
const { repos } = useRepos();
const busy = ref(false);

const grouped = computed(() => {
  const out = {};
  for (const c of trustRequest.value?.commands ?? []) (out[c.action] ??= []).push(c);
  return out;
});

function cancel() {
  trustRequest.value = null;
}

async function approve() {
  busy.value = true;
  try {
    const result = await approveTrustRequest();
    if (result.repoConfig) {
      const repo = repos.value.find((r) => r.path === result.repoPath);
      if (repo) repo.repoConfig = result.repoConfig;
    }
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div v-if="trustRequest" class="trust-backdrop" @mousedown.self="cancel">
    <div class="trust" role="alertdialog" aria-labelledby="trust-title">
      <h3 id="trust-title">Run commands from {{ trustRequest.repoName }}?</h3>
      <p class="trust-desc">
        These commands are defined in the repository itself (<code>{{ trustRequest.file }}</code>), not
        in your RepoCafé settings. Approve them only if you trust where this repo comes from. You'll be
        asked again whenever the file's commands change — after a pull, for instance.
      </p>

      <div class="trust-list">
        <div v-for="(cmds, action) in grouped" :key="action" class="trust-action">
          <span class="trust-action-name" :class="{ clicked: action === trustRequest.action }">{{ action }}</span>
          <div v-for="(c, i) in cmds" :key="i" class="trust-cmd">
            <span v-if="c.cwd !== '/'" class="trust-cwd">{{ c.cwd }}</span>
            <code>{{ c.command }}</code>
          </div>
        </div>
      </div>

      <div class="trust-actions">
        <button class="btn" :disabled="busy" @click="cancel">Cancel</button>
        <button class="btn primary" :disabled="busy" @click="approve">
          Approve &amp; run {{ trustRequest.action }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.trust-backdrop {
  position: fixed;
  inset: 0;
  z-index: 65;
  background: rgba(45, 32, 22, 0.35);
  display: flex;
  align-items: center;
  justify-content: center;
}

.trust {
  width: 560px;
  max-width: 92vw;
  max-height: 82vh;
  display: flex;
  flex-direction: column;
  background: var(--card-bg);
  border-radius: 12px;
  padding: 22px 24px 18px;
  box-shadow: 0 16px 40px rgba(45, 32, 22, 0.28);
}

h3 {
  margin: 0 0 6px;
  font: 400 21px var(--font-serif);
  color: var(--ink);
}

.trust-desc {
  margin: 0 0 14px;
  font: 400 13px var(--font-sans);
  color: var(--body-text);
  line-height: 1.5;
}

code {
  font: 400 12px ui-monospace, 'IBM Plex Mono', monospace;
  color: var(--ink);
}

.trust-desc code {
  background: rgba(179, 146, 104, 0.14);
  border-radius: 4px;
  padding: 1px 5px;
}

.trust-list {
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: #fff;
  padding: 8px 12px;
}

.trust-action {
  padding: 6px 0;
  border-top: 1px solid var(--border);
}

.trust-action:first-child {
  border-top: none;
}

.trust-action-name {
  display: inline-block;
  margin-bottom: 3px;
  font: 600 10.5px var(--font-sans);
  letter-spacing: 0.8px;
  text-transform: uppercase;
  color: var(--muted);
}

.trust-action-name.clicked {
  color: var(--critical);
}

.trust-cmd {
  display: flex;
  gap: 8px;
  align-items: baseline;
  padding: 2px 0;
}

.trust-cwd {
  font: 400 11.5px ui-monospace, 'IBM Plex Mono', monospace;
  color: var(--muted);
}

.trust-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}

.btn {
  font: 600 12.5px var(--font-sans);
  color: var(--ink);
  background: transparent;
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 8px 14px;
  cursor: pointer;
}

.btn.primary {
  background: var(--critical);
  border-color: var(--critical);
  color: #fff;
}

.btn:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
