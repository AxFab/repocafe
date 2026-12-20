import { computed, ref } from 'vue';

// Disk view state: the last stored measurement of each repo's build folders (electron/lib/disk.js),
// kept current by `disk:measured` events while a measurement runs.
const usage = ref({}); // repoPath -> { dirs, bytes, freeableBytes, measuredAt }
const rebuildHints = ref({});
const measuring = ref(null); // { done, total } while measuring
let loaded = false;

const totalFreeable = computed(() =>
  Object.values(usage.value).reduce((n, u) => n + (u.freeableBytes ?? 0), 0)
);

async function loadDisk() {
  if (loaded) return;
  loaded = true;
  const data = await window.repocafe.listDiskUsage();
  usage.value = data.usage ?? {};
  rebuildHints.value = data.rebuildHints ?? {};
  window.repocafe.onDiskMeasured(({ path, usage: u }) => {
    usage.value = { ...usage.value, [path]: u };
    if (measuring.value) measuring.value = { ...measuring.value, done: measuring.value.done + 1 };
  });
}

async function measure(repoPaths) {
  if (measuring.value || repoPaths.length === 0) return;
  measuring.value = { done: 0, total: repoPaths.length };
  try {
    await window.repocafe.measureDisk(repoPaths);
  } finally {
    measuring.value = null;
  }
}

/** Frees folders of one repo; returns { freed, skipped } or throws with the reason. */
async function free(repoPath, rels) {
  const result = await window.repocafe.freeDisk(repoPath, rels);
  if (result.error) throw new Error(result.error);
  if (result.usage) usage.value = { ...usage.value, [repoPath]: result.usage };
  return result;
}

export function useDisk() {
  return { usage, rebuildHints, measuring, totalFreeable, loadDisk, measure, free };
}
