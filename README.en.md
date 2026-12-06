# dsh-bulk-update

[简体中文](README.md) | English

Adds a **Bulk update** tab to the DSH Plugins page: tick the third-party plugins you installed, check which have a newer release, then update the ticked ones in order with one click.

It works through DSH's own `pluginManager` service (`listBundles`, `listVersions`, `updateBundle`). It adds **no background checks, no automatic updates and no second installer** — nothing changes until you press **Update selected**.

## Why this exists

DSH updates one plugin at a time: open it, check it, install it. With a dozen third-party plugins installed, that is a daily chore. This tab turns it into one pass: check everything, tick what you want, install them in sequence.

## Install

**From npm (recommended):**

```
dsh plugin --profile desktop add dsh-bulk-update
```

Installed this way, the plugin can also update itself through its own Bulk update tab.

**From GitHub** (when you want to pin an exact version):

```
dsh plugin --profile desktop add git+https://github.com/sphere-01/dsh-bulk-update.git#v1.1.2
```

DSH requires a Git install to pin a specific reference, not a branch name. The command above uses the version tag `v1.1.2`. If your Git rejects tags, replace it with the full 40-character commit that `git rev-parse v1.1.2` prints.

Refresh the page afterwards and the **Bulk update** tab appears on the Plugins page.

> You can also clone the repository and install from a local directory, which suits editing the code yourself.

### Updating to a newer version

- **Installed from npm**: update it like any other plugin, through this tab, or run `dsh plugin --profile desktop add dsh-bulk-update@latest`
- **Installed from Git**: it cannot update itself, because a Git repository publishes no version list. Remove and install again:

```powershell
dsh plugin --profile desktop remove dsh-bulk-update
dsh plugin --profile desktop add git+https://github.com/sphere-01/dsh-bulk-update.git#<new tag>
```

## How to use it

1. Open the Plugins page → **Bulk update**
2. The list holds the third-party plugins you can update in place, all ticked by default
3. Press **Check for updates**; each row shows `installed → latest`
4. Untick anything you want to leave alone, then press **Update selected**
5. The progress panel above the list reports each result

The summary line at the top tells you how many plugins are listed, how many are enabled, how many you ticked, and how many of those actually have a newer release.

## What it lists

Only **third-party plugins installed in this profile that the Host can replace in place**: installed, `availability: 'profile'`, not official, not a management bundle, and carrying an `update` kind.

Plugins DSH ships, on-demand official bundles, and dependencies without a bundle declaration **never appear**, so they cannot be updated by accident.

A plugin installed from Git **is listed but cannot be ticked** — DSH only moves it to another pinned commit, which has to be supplied by hand.

## What an update does

- **Check** asks the Host for each package's newer versions, at most 4 at a time (a read-only call, so it parallelises)
- **Pick** only the newest **stable** release that still declares a bundle, accepts the running DSH, and is not deprecated. Prereleases and deprecated versions are never selected automatically
- **Update** calls `updateBundle` for each package in list order, **strictly one at a time**. DSH locks the profile's `package.json` for the whole install, so concurrent installs would only wait out that lock and risk the lockfile
- **Tolerate** a failed install: it is recorded and the run **continues to the next plugin**, so one broken package cannot strand the rest
- **Stop** waits for the install in flight to finish, then halts the queue

A check finished within the last five minutes is reused by a run, so pressing Check and then Update asks the registry once rather than twice.

The ticks are kept in the browser's `localStorage`, so a refresh keeps your choice.

## Limits

- **In-place replacement needs DSH's hot-reload path.** Without it the outcome says a restart is required, and the new version loads after DSH restarts
- **Some versions are skipped**: when a version's `engines.dsh` or DSH peer requirements reject the running DSH, the row says so instead of forcing the install
- **Nothing runs while the tab is closed.** There is no background task
- **The install in flight cannot be cancelled.** Stop takes effect between two installs — deliberately, because cutting pnpm off mid-write can leave a damaged `package.json`

## Compatibility

Requires DSH `>= 0.2.2-rc.1`.

## Development

There is no build step: `client.js` is hand-written in the form DSH's module loader consumes directly.

```bash
node --check client.js
node test/harness.mjs   # the basic paths and defects already fixed
node test/modes.mjs     # 32 real usage scenarios
```

The tests drive a mocked `pluginManager`, so they need no DSH installation.

## License

MIT
