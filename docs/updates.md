# Updates

RepoCafé updates itself from the project's GitHub Releases, using
[electron-updater](https://www.electron.build/auto-update). Every step waits for the user.

## The flow

1. **Opt-in.** On first launch a packaged app asks, in the sidebar, whether to check for updates
   automatically (`config.json` → `updates.checkAutomatically`: `null` = not asked, then
   `true`/`false`). Until the user answers, the app makes no request. Settings → Updates can
   change the answer and has a **Check now** button that works either way.
2. **Check.** 15 s after launch, then every 6 h while the app is open (only if opted in), the main
   process reads `latest.yml` / `latest-mac.yml` / `latest-linux.yml` from the latest *published*
   release. Drafts and prereleases are ignored. A failed automatic check is only logged; a failed
   manual one is shown.
3. **Notify.** A newer version shows a card in the sidebar: *Download* + *What's new* (the release
   page, opened in the browser) + *Later* (hides it for that version until the next launch).
4. **Download** (one click). electron-updater downloads it — differentially when a `.blockmap`
   is available — and checks it against the sha512 from the `.yml`.
5. **Restart** (another click). `quitAndInstall()` quits — which runs `before-quit`, so running
   sessions are stopped, and the card says how many beforehand — installs, and relaunches.
   `autoInstallOnAppQuit` is off: a downloaded update is never installed without that click.

## Per platform (`electron/lib/update-policy.js` → `updateMode`)

| | Mode | Why |
|---|---|---|
| Not packaged (`npm run dev`, `npm start`) | `unsupported` | The source tree is the app. Nothing runs. |
| macOS | `notify` | Squirrel.Mac won't install into an unsigned app. The card offers *Get it on GitHub* instead of *Download*. |
| Windows (NSIS) | `install` | Unsigned works; SmartScreen may warn on the new installer. |
| Linux AppImage | `install` | electron-updater rewrites the file `$APPIMAGE` points to. |
| Linux, anything else | `notify` | Not ours to replace. |

When the app gets an Apple Developer ID (signing + notarization in `release.yml`), macOS moves to
`install` by changing one line in `updateMode`. Nothing else changes.

## Releasing

1. Bump `version` in `package.json` (and `npm install` so the lockfile follows), commit.
2. `git tag vX.Y.Z && git push origin vX.Y.Z`. `release.yml` refuses a tag that doesn't match
   `package.json`, builds the three platforms and attaches installers **and** `latest*.yml` /
   `*.blockmap` to a **draft** release.
3. Edit the notes, then **Publish**. That is the moment installed copies start seeing it.

A bad release can't be rolled back on users' machines: publish a fixed `X.Y.Z+1` quickly.
Prereleases (marked as such on GitHub) are invisible to the updater (`allowPrerelease = false`).

## Code

- `electron/updater.js` — state machine (`idle → checking → up-to-date | available →
  downloading → ready`, plus `error`), electron-updater glue, scheduling. electron-updater is
  imported lazily, so a dev build never loads it.
- `electron/lib/update-policy.js` — the pure decisions (mode per platform, release URL, settings
  normalization, error messages), unit-tested in `test/unit/update-policy.test.js`.
- `electron/ipc/updates.js` + `preload.cjs` — five calls and one event (`update:status`). The
  renderer can't choose a URL or a feed: both are fixed in the main process and in the
  `app-update.yml` electron-builder writes from the `publish` key of `package.json`.
- `frontend/src/composables/useUpdates.js`, `components/UpdateCard.vue`, and the Updates section
  of `SettingsView.vue`.

## Testing it locally

There's no need to publish anything. Package the app, then point it at a local server by editing
`resources/app-update.yml` inside the unpacked build:

```yaml
provider: generic
url: http://127.0.0.1:8765
```

Serve a folder holding a `latest-linux.yml` (or `latest.yml`) that announces a higher version, with
the file it names and its real sha512/size. On Linux, run the unpacked binary with
`APPIMAGE=/some/file` to get the `install` mode: after *Restart now*, that file is replaced by the
download. This is how the flow was verified on Linux (check → download → checksum → replace).
