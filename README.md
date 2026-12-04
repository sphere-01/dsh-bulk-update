# dsh-bulk-update

A **Bulk update** tab on the Plugins page: tick the third-party plugins you installed, check which have a newer release, then update the ticked ones in order with one click.

It is a Client tab over DSH's own `pluginManager` Remote (`listBundles`, `listVersions`, `updateBundle`). It adds no background timer, no automatic update and no second installer: nothing changes until you press **Update selected**.

## What it lists

Only third-party plugins installed in this profile that the Host can replace in place: `installed`, `availability: 'profile'`, not official, not a management bundle, and carrying an `update` kind. Plugins DSH ships, on-demand official bundles and dependencies without a bundle patch never appear, so they cannot be updated by accident.

A plugin installed from a Git commit is listed but cannot be ticked: DSH only moves it to another commit through a pinned spec, which has to be supplied by hand.

## What an update does

- **Check** asks the Host for each package's newer versions, one package at a time, and keeps the answers. The row shows the newest **stable** release that still declares a bundle and accepts the running DSH; prereleases and deprecated versions are never proposed.
- **Update selected** re-checks anything not checked yet, then calls `updateBundle` for each package that has a newer stable release, in list order, waiting for each to finish. A failure is recorded and the run continues, so one broken plugin does not strand the rest. The Stop button finishes the update in flight and then halts.
- The ticked packages are remembered in this browser's `localStorage`. With no stored choice, every auto-updatable plugin starts ticked.

## Limits

- In-place replacement of a running package needs DSH's hot-reload path to load the new JavaScript generation. Without it the outcome says a restart is required, and the new version loads after DSH restarts.
- A version whose `engines.dsh` or DSH peer requirements reject the running DSH is skipped with a reason rather than installed.
- Nothing runs while the tab is closed.
