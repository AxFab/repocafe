// Validates what the Settings screen sends to settings:save before any of it reaches config.json.
// Same contract as patch-validation.js: returns { patch } with only the keys that were sent, or
// { error } with a message fit to show the user. Every command and URL template here ends up
// being run or opened, so this is the gate that keeps them well-formed.
import path from 'node:path';
import { expandHome } from '../config.js';

const MAX_ROOTS = 50;
const MAX_PORTALS = 50;
const MAX_COMMAND = 500;
const MAX_ICON_BYTES = 300 * 1024; // as a data: URL — generous for a favicon
const OPEN_WITH_KEYS = ['editor', 'terminal', 'files'];
const TEMPLATE_VARS = ['host', 'path', 'owner', 'repo'];

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function validateScanRoots(value) {
  if (!Array.isArray(value)) return { error: 'Folders must be a list.' };
  if (value.length > MAX_ROOTS) return { error: `At most ${MAX_ROOTS} folders.` };
  const out = [];
  for (const raw of value) {
    if (typeof raw !== 'string' || !raw.trim()) return { error: 'A folder path is empty.' };
    const trimmed = raw.trim();
    if (!trimmed.startsWith('~') && !path.isAbsolute(trimmed)) {
      return { error: `"${trimmed}" is not an absolute path.` };
    }
    const resolved = expandHome(trimmed);
    if (!out.includes(resolved)) out.push(resolved);
  }
  return { value: out };
}

function validateIgnoredFolders(value) {
  if (!Array.isArray(value)) return { error: 'Ignored folders must be a list.' };
  const out = [];
  for (const raw of value) {
    if (typeof raw !== 'string' || !raw.trim()) return { error: 'An ignored folder name is empty.' };
    const name = raw.trim();
    if (name.includes('/') || name.includes('\\')) {
      return { error: `"${name}" should be a folder name, not a path.` };
    }
    if (!out.includes(name)) out.push(name);
  }
  return { value: out };
}

function validateOpenWith(value) {
  if (!isPlainObject(value)) return { error: 'Open-with settings must be an object.' };
  const out = {};
  for (const key of OPEN_WITH_KEYS) {
    if (value[key] === undefined) continue;
    if (typeof value[key] !== 'string') return { error: `The ${key} command must be text.` };
    const cmd = value[key].trim();
    if (cmd.length > MAX_COMMAND) return { error: `The ${key} command is too long.` };
    if (cmd && !cmd.includes('{path}')) {
      return { error: `The ${key} command needs {path} where the folder goes.` };
    }
    out[key] = cmd;
  }
  return { value: out };
}

/** Lowercase hostname, an SSH alias, or `*.` + hostname. No scheme, port, path or user. */
function isValidHostPattern(host) {
  return /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(host);
}

export function isValidWebUrlTemplate(template) {
  if (typeof template !== 'string') return false;
  const vars = [...template.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]);
  if (vars.some((v) => !TEMPLATE_VARS.includes(v))) return false;
  if (!vars.includes('path') && !vars.includes('repo')) return false;
  try {
    const url = new URL(template.replace(/\{[^}]*\}/g, 'x'));
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function validatePortal(raw, index) {
  const where = `Portal ${index + 1}`;
  if (!isPlainObject(raw)) return { error: `${where} is malformed.` };

  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name || name.length > 60) return { error: `${where} needs a name (60 characters max).` };

  const host = typeof raw.host === 'string' ? raw.host.trim().toLowerCase() : '';
  if (!isValidHostPattern(host)) {
    return { error: `${name}: "${raw.host ?? ''}" is not a host name (e.g. github.com).` };
  }

  const webUrl = typeof raw.webUrl === 'string' ? raw.webUrl.trim() : '';
  if (!isValidWebUrlTemplate(webUrl)) {
    return {
      error: `${name}: the web URL must start with https:// and use {path} or {repo} (also allowed: {host}, {owner}).`,
    };
  }

  let icon = null;
  if (raw.icon != null) {
    if (
      typeof raw.icon !== 'string' ||
      !/^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i.test(raw.icon) ||
      raw.icon.length > MAX_ICON_BYTES
    ) {
      return { error: `${name}: the icon is not a valid image.` };
    }
    icon = raw.icon;
  }

  const id =
    typeof raw.id === 'string' && /^[a-z0-9-]{1,40}$/.test(raw.id)
      ? raw.id
      : name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) ||
        `portal-${index + 1}`;

  return { value: { id, name, host, webUrl, icon } };
}

function validatePortals(value) {
  if (!Array.isArray(value)) return { error: 'Portals must be a list.' };
  if (value.length > MAX_PORTALS) return { error: `At most ${MAX_PORTALS} portals.` };
  const out = [];
  const ids = new Set();
  for (const [i, raw] of value.entries()) {
    const result = validatePortal(raw, i);
    if (result.error) return result;
    let { id } = result.value;
    for (let n = 2; ids.has(id); n++) id = `${result.value.id}-${n}`;
    ids.add(id);
    out.push({ ...result.value, id });
  }
  return { value: out };
}

function validateActivityAuthors(value) {
  if (!Array.isArray(value)) return { error: 'Activity identities must be a list.' };
  if (value.length > 20) return { error: 'At most 20 activity identities.' };
  const out = [];
  for (const raw of value) {
    if (typeof raw !== 'string' || !raw.trim() || raw.trim().length > 120) {
      return { error: 'An activity identity is empty or too long.' };
    }
    if (!out.includes(raw.trim())) out.push(raw.trim());
  }
  return { value: out };
}

function validateUpdates(value) {
  if (!isPlainObject(value)) return { error: 'Update settings must be an object.' };
  if (typeof value.checkAutomatically !== 'boolean') {
    return { error: 'Automatic update checks must be on or off.' };
  }
  return { value: { checkAutomatically: value.checkAutomatically } };
}

const VALIDATORS = {
  scanRoots: validateScanRoots,
  ignoredFolders: validateIgnoredFolders,
  openWith: validateOpenWith,
  portals: validatePortals,
  activityAuthors: validateActivityAuthors,
  updates: validateUpdates,
};

export function validateSettingsPatch(body) {
  if (!isPlainObject(body)) return { error: 'Settings must be an object.' };
  const patch = {};
  for (const [key, validate] of Object.entries(VALIDATORS)) {
    if (body[key] === undefined) continue;
    const result = validate(body[key]);
    if (result.error) return { error: result.error };
    patch[key] = result.value;
  }
  if (Object.keys(patch).length === 0) return { error: 'Nothing to save.' };
  return { patch };
}
