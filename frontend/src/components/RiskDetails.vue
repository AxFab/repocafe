<script setup>
import { relativeTime } from '../lib/relativeTime.js';

// What exists only on this machine for one repo (repo.atRisk, computed by the scanner): shown on
// each row of the "At risk" view.
defineProps({ risk: { type: Object, required: true } });

function branchText(b) {
  if (b.gone) return `upstream ${b.upstream} was deleted`;
  if (b.ahead) return `${b.ahead} commit${b.ahead === 1 ? '' : 's'} not pushed to ${b.upstream}`;
  return 'never pushed';
}
</script>

<template>
  <ul class="risk">
    <li v-if="risk.noRemote" class="risk-row strong">
      <span class="tag">no remote</span>
      <span>this repository exists only here</span>
    </li>
    <li v-if="risk.uncommitted" class="risk-row">
      <span class="tag">uncommitted</span>
      <span>{{ risk.uncommitted }} file{{ risk.uncommitted === 1 ? '' : 's' }} changed or untracked</span>
    </li>
    <li v-for="b in risk.branches" :key="b.name" class="risk-row">
      <span class="tag">branch</span>
      <code>{{ b.name }}</code><span v-if="b.current" class="current">current</span>
      <span class="muted">— {{ branchText(b) }}</span>
    </li>
    <li v-for="s in risk.stashes" :key="s.ref" class="risk-row">
      <span class="tag">stash</span>
      <code>{{ s.ref }}</code>
      <span class="muted">— {{ s.message }}<template v-if="s.date">, {{ relativeTime(s.date) }}</template></span>
    </li>
  </ul>
</template>

<style scoped>
.risk {
  list-style: none;
  margin: 6px 0 0;
  padding: 8px 10px;
  border-left: 2px solid var(--status-orange);
  background: rgba(194, 121, 58, 0.07);
  border-radius: 0 6px 6px 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.risk-row {
  display: flex;
  align-items: baseline;
  gap: 7px;
  font: 400 12.5px var(--font-sans);
  color: var(--body-text);
  min-width: 0;
}

.risk-row.strong {
  color: var(--critical);
}

.tag {
  flex: none;
  width: 82px;
  font: 600 9.5px var(--font-sans);
  letter-spacing: 0.8px;
  text-transform: uppercase;
  color: var(--status-orange);
}

.strong .tag {
  color: var(--critical);
}

code {
  font: 400 12px ui-monospace, 'IBM Plex Mono', monospace;
  color: var(--ink);
}

.current {
  font: 600 9.5px var(--font-sans);
  letter-spacing: 0.6px;
  text-transform: uppercase;
  color: var(--accent);
}

.muted {
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
</style>
