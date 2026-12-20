<script setup>
// Sidebar card for app updates: asks once whether to check automatically, then shows an
// available update, the download, and the restart. Every step waits for a click — see
// electron/updater.js. Renders nothing the rest of the time.
import { computed } from 'vue';
import { useUpdates } from '../composables/useUpdates.js';
import { useSettings } from '../composables/useSettings.js';
import { useSession } from '../composables/useSession.js';

const { status, dismissedVersion, askDismissed, supported, canInstall, download, install, openReleasePage, setAutoCheck } =
  useUpdates();
const { settings } = useSettings();
const { runningCount } = useSession();

const view = computed(() => {
  const s = status.value;
  if (!supported.value || !s) return null;
  if (s.phase === 'ready') return 'ready';
  if (s.phase === 'downloading') return 'downloading';
  if (s.phase === 'available' && dismissedVersion.value !== s.version) return 'available';
  if (settings.value?.updates?.checkAutomatically === null && !askDismissed.value) return 'ask';
  return null;
});

async function answer(enabled) {
  try {
    await setAutoCheck(enabled);
  } catch {
    askDismissed.value = true; // a failed save shouldn't leave the question stuck on screen
  }
}
</script>

<template>
  <div v-if="view" class="update-card">
    <template v-if="view === 'ask'">
      <p class="update-title">Check for updates?</p>
      <p class="update-text">RepoCafé can look for new releases on GitHub a few times a day. Nothing is downloaded without asking.</p>
      <div class="update-actions">
        <button class="update-btn primary" @click="answer(true)">Yes</button>
        <button class="update-btn" @click="answer(false)">No</button>
        <button class="update-btn ghost" title="Ask again next launch" @click="askDismissed = true">Later</button>
      </div>
    </template>

    <template v-else-if="view === 'available'">
      <p class="update-title">RepoCafé {{ status.version }} is available</p>
      <p class="update-text">
        You have {{ status.currentVersion }}.
        <button class="update-link" @click="openReleasePage">What's new</button>
      </p>
      <p v-if="status.error" class="update-error">{{ status.error }}</p>
      <div class="update-actions">
        <button v-if="canInstall" class="update-btn primary" @click="download">
          {{ status.error ? 'Retry' : 'Download' }}
        </button>
        <button v-else class="update-btn primary" @click="openReleasePage">Get it on GitHub</button>
        <button class="update-btn ghost" @click="dismissedVersion = status.version">Later</button>
      </div>
    </template>

    <template v-else-if="view === 'downloading'">
      <p class="update-title">Downloading {{ status.version }}… {{ status.percent }}%</p>
      <div class="update-bar"><span :style="{ width: `${status.percent}%` }"></span></div>
    </template>

    <template v-else-if="view === 'ready'">
      <p class="update-title">RepoCafé {{ status.version }} is ready</p>
      <p class="update-text">
        Restart to finish installing.
        <template v-if="runningCount">
          This stops {{ runningCount }} running session{{ runningCount > 1 ? 's' : '' }}.
        </template>
      </p>
      <div class="update-actions">
        <button class="update-btn primary" @click="install">Restart now</button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.update-card {
  background: rgba(244, 240, 232, 0.06);
  border: 1px solid var(--accent);
  border-radius: 7px;
  padding: 10px 11px;
}

.update-title {
  margin: 0 0 3px;
  font: 600 12px var(--font-sans);
  color: var(--sidebar-text);
}

.update-text,
.update-error {
  margin: 0 0 8px;
  font: 400 11.5px var(--font-sans);
  line-height: 1.45;
  color: var(--sidebar-muted);
}

.update-error {
  color: #e0a088;
}

.update-actions {
  display: flex;
  gap: 6px;
}

.update-btn {
  font: 600 11.5px var(--font-sans);
  color: var(--sidebar-text);
  background: none;
  border: 1px solid rgba(244, 240, 232, 0.2);
  border-radius: 6px;
  padding: 5px 9px;
  cursor: pointer;
}

.update-btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--sidebar-bg);
}

.update-btn.ghost {
  border-color: transparent;
  color: var(--sidebar-muted);
  margin-left: auto;
}

.update-btn:hover {
  border-color: var(--accent);
}

.update-link {
  font: inherit;
  color: var(--accent);
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
  text-decoration: underline;
}

.update-bar {
  height: 4px;
  border-radius: 2px;
  background: rgba(244, 240, 232, 0.12);
  overflow: hidden;
}

.update-bar span {
  display: block;
  height: 100%;
  background: var(--accent);
  transition: width 0.2s ease;
}
</style>
