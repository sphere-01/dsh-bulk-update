// Browser half of dsh-bulk-update: the "批量更新 / Bulk update" tab of the
// Plugins page. Tick the third-party plugins installed in this profile, check
// which have a newer release, then update the ticked ones in order with one
// click. Everything goes through the shipped `pluginManager` Remote, so this
// package adds no Host behaviour and never runs in the background.
//
// Hand-written in the shape DSH's module loader expects, so the package needs
// no build step.
window.__ModuleLoader__.load({
  id: 'dsh-bulk-update',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /** Dictionary namespace owned by this tab. */
    const NS = 'bulkUpdate';
    /** Where the ticked packages are remembered, so a reload keeps the choice. */
    const STORAGE_KEY = 'dsh-bulk-update:selection';
    /**
     * How many packages to check at once.
     *
     * This is not the only concurrency in play: the Host answers one `listVersions` by running `pnpm view` once for
     * the version list and then once per newer version, up to its `versionListLimit` (20 by default), with its own
     * `versionLookupConcurrency` (4). Two packages here therefore start up to eight pnpm processes that each parse a
     * dependency tree, which is the whole cost of a check on a profile whose plugins publish hundreds of versions.
     * One is the calmest setting; two halves the wall-clock time against one and still leaves half the machine idle.
     */
    const CHECK_CONCURRENCY = 2;
    /**
     * How long a finished check stays usable. A run reuses an answer this recent instead of asking again, so pressing
     * Check and then Update does not query every package twice. Older answers are re-read: a release that appeared
     * since then must not be reported as absent.
     */
    const CHECK_FRESH_MS = 5 * 60 * 1000;
    /**
     * How long to wait before the one retry of a transient install failure.
     * pnpm writes the profile manifest by renaming a temp file over package.json;
     * on Windows a scanner or indexer can hold the destination open for a moment
     * and the rename fails with EPERM/EBUSY. Those clear on their own shortly.
     */
    const TRANSIENT_RETRY_MS = 250;

    // ---------------------------------------------------------------------
    // Copy
    // ---------------------------------------------------------------------

    const zh = {
      title: '批量更新',
      heading: '批量更新第三方插件',
      intro: '勾选要管理的插件，检查有没有新版本，然后按顺序一次更新完。只列出你自己安装的第三方插件；DSH 自带的插件不会出现在这里，也不会被改动。',
      refresh: '刷新列表',
      check: '检查更新',
      update: '一键更新',
      checking: '正在检查…',
      updating: '正在更新…',
      selectAll: '全选',
      selectNone: '全不选',
      empty: '这个 profile 里没有可以自动更新的第三方插件。',
      loading: '正在读取已安装的插件…',
      loadFailed: '读取插件列表失败：{reason}',
      name: '插件',
      current: '当前版本',
      latest: '最新版本',
      state: '状态',
      noCheck: '未检查',
      rowChecking: '正在检查…',
      upToDate: '已是最新',
      updateAvailable: '可更新到 {version}',
      updateSkipped: '没有可用更新',
      checkFailed: '检查失败：{reason}',
      notUpdatable: 'Git 安装，不能自动更新',
      notUpdatableHint: '从 Git 安装的插件只能手动换到另一个提交。',
      enabled: '已启用',
      enabledShort: '已启用',
      disabledShort: '已停用',
      disabledHint: '已安装但在 profile 里没有启用。更新它会装上，但启用与否仍由插件页决定。',
      summary: '共 {total} 个插件 · 已启用 {enabled} 个 · 已勾选 {selected} 个 · {updates}',
      updatesNone: '尚未检查更新',
      updatesChecking: '正在检查…',
      updatesFound: '其中 {count} 个有新版本',
      checkedAt: '上次检查：{time}',
      neverChecked: '还没有检查过',
      runTitle: '更新进度',
      runIdle: '还没有开始更新。勾选插件后点「一键更新」。',
      runSummary: '完成 {done} / {total}，成功 {ok} 个，失败 {failed} 个',
      runAllCurrent: '全部已是最新，没有需要更新的：勾选的 {count} 个插件都已是正式版里的最高版本。',
      runPreparing: '正在检查勾选的插件…',
      runNothing: '勾选的插件都没有可用更新。',
      runUpdating: '正在更新 {name}（{from} → {to}）…',
      runSuccess: '成功',
      runFailed: '失败',
      runRestart: '成功，需要重启 DSH 才加载新版本',
      runOverridden: '已保存，但被更高优先级配置覆盖，当前未生效',
      runRestartReason: '成功，需要重启 DSH 才加载新版本（{reason}）',
      runRestartSummary: '{count} 个插件已更新，需要重启 DSH 才生效：{names}',
      restartReasonNoHmr: '这个 profile 只在启动时应用更改。',
      restartReasonPackageMoved: '已安装的插件包解析到了另一个目录，或者更改替换了 DSH 安装自带的包。从其他位置安装前请先卸载。',
      restartReasonHostModule: '更改涉及 DSH 自身已加载的模块。',
      restartReasonUnmanagedPlugin: '更改涉及一个不受插件列表管理的插件。',
      restartReasonModuleComparison: 'DSH 无法将已加载的插件与磁盘上的文件进行比较。',
      runCancelled: '已停止',
      stop: '停止',
      stopped: '下一次更新结束后停止。',
      incompatibleSkipped: '跳过 {name}：{version} 不兼容当前 DSH',
      prereleaseNote: '只选正式版：预发布版本和已弃用版本不会被自动选中。',
      slowCheckHint: '插件较多时第一次检查会比较慢：每个包都要查一次版本列表，再逐个版本核对兼容性。',
      leftCount: '另有 {count} 个新版本未列出',
    };

    const en = {
      title: 'Bulk update',
      heading: 'Bulk update third-party plugins',
      intro: 'Tick the plugins you want to manage, check for newer releases, then update them all in order with one click. Only third-party plugins you installed yourself are listed; the plugins DSH ships are left out and never touched.',
      refresh: 'Refresh list',
      check: 'Check for updates',
      update: 'Update selected',
      checking: 'Checking…',
      updating: 'Updating…',
      selectAll: 'Select all',
      selectNone: 'Clear selection',
      empty: 'No third-party plugins in this profile can be updated automatically.',
      loading: 'Reading the installed plugins…',
      loadFailed: 'Could not read the plugin list: {reason}',
      name: 'Plugin',
      current: 'Installed',
      latest: 'Latest',
      state: 'Status',
      noCheck: 'Not checked',
      rowChecking: 'Checking…',
      upToDate: 'Up to date',
      updateAvailable: 'Update to {version}',
      updateSkipped: 'No update available',
      checkFailed: 'Check failed: {reason}',
      notUpdatable: 'Installed from Git, cannot update automatically',
      notUpdatableHint: 'A plugin installed from Git only moves to another commit by hand.',
      enabled: 'Enabled',
      enabledShort: 'Enabled',
      disabledShort: 'Disabled',
      disabledHint: 'Installed but not switched on in this profile. Updating it installs the package; switching it on stays the Plugins page decision.',
      summary: '{total} plugins · {enabled} enabled · {selected} selected · {updates}',
      updatesNone: 'not checked yet',
      updatesChecking: 'checking…',
      updatesFound: '{count} with a newer release',
      checkedAt: 'Last checked: {time}',
      neverChecked: 'Not checked yet',
      runTitle: 'Progress',
      runIdle: 'No run yet. Tick the plugins you want, then press Update selected.',
      runSummary: 'Finished {done} / {total}, {ok} updated, {failed} failed',
      runAllCurrent: 'Everything is current: all {count} selected plugins are already on the newest stable release.',
      runPreparing: 'Checking the selected plugins…',
      runNothing: 'None of the selected plugins has an update available.',
      runUpdating: 'Updating {name} ({from} → {to})…',
      runSuccess: 'Updated',
      runFailed: 'Failed',
      runRestart: 'Updated; a restart is needed to load the new version',
      runOverridden: 'Saved, but a higher-priority configuration overrides it, so it is not in effect',
      runRestartReason: 'Updated; a restart is needed to load the new version ({reason})',
      runRestartSummary: '{count} plugin(s) updated; restart DSH for the change to take effect: {names}',
      restartReasonNoHmr: 'This profile applies changes only at startup.',
      restartReasonPackageMoved: 'An installed package now resolves to another directory, or the change replaces a package the DSH installation provides. Uninstall a package before installing it from another location.',
      restartReasonHostModule: 'The change reaches modules DSH itself loaded.',
      restartReasonUnmanagedPlugin: 'The change reaches a plugin running outside the plugin list.',
      restartReasonModuleComparison: 'DSH could not compare the loaded plugins with their files.',
      runCancelled: 'Stopped',
      stop: 'Stop',
      stopped: 'Stopping after the update in flight finishes.',
      incompatibleSkipped: 'Skipped {name}: {version} does not accept this DSH',
      prereleaseNote: 'Stable releases only: prereleases and deprecated versions are never selected automatically.',
      slowCheckHint: 'The first check of a large profile is slow: each package costs a version-list lookup plus one per newer version to test compatibility.',
      leftCount: '{count} earlier newer versions are not listed',
    };

    // ---------------------------------------------------------------------
    // A tiny snapshot store, so the tab re-renders on every controller update
    // without depending on any other Harness Client package.
    // ---------------------------------------------------------------------

    function createStore(initial) {
      let snapshot = initial;
      const listeners = new Set();
      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        patch(fields) {
          snapshot = { ...snapshot, ...fields };
          for (const listener of [...listeners]) {
            try {
              listener();
            } catch (error) {
              // A broken subscriber must not stop the others from updating.
              void error;
            }
          }
        },
      };
    }

    // ---------------------------------------------------------------------
    // Selection persistence
    // ---------------------------------------------------------------------

    function readSelection() {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw === null) return null;
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((name) => typeof name === 'string') : null;
      } catch (error) {
        void error;
        return null;
      }
    }

    function writeSelection(names) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(names));
      } catch (error) {
        // A profile with storage disabled still works for this session.
        void error;
      }
    }

    // ---------------------------------------------------------------------
    // Reading the Host's answers
    // ---------------------------------------------------------------------

    /** The newest version that can replace the installed one: a bundle, compatible, stable, not deprecated. */
    function updateCandidate(list) {
      if (list === undefined || list === null || list.status !== 'listed') return undefined;
      return list.versions.find((version) => version.bundle === true
        && version.incompatible === undefined
        && version.deprecated === undefined
        && version.prerelease !== true);
    }

    /** The newest stable version the running DSH refuses, which the row explains instead of offering it. */
    function firstRejected(list) {
      if (list === undefined || list === null || list.status !== 'listed') return undefined;
      return list.versions.find((version) => version.prerelease !== true && version.incompatible !== undefined);
    }

    /** A refused Remote answer in the words the Host gave. */
    function failureText(answer) {
      const error = answer === undefined || answer === null ? undefined : answer.error;
      if (error === undefined || error === null) return 'unknown error';
      return typeof error.message === 'string' && error.message !== '' ? error.message : 'unknown error';
    }

    /** An exception thrown by the transport, in its own words. */
    function thrownText(error) {
      return error instanceof Error ? error.message : String(error);
    }

    /**
     * Whether an update failure looks like the Windows file-lock kind that a
     * single immediate retry can clear. Anything else (refused version, broken
     * build, missing file) is a real failure and is reported as it came.
     */
    function transientUpdateFailure(message) {
      return typeof message === 'string' && /\b(EPERM|EBUSY|EAGAIN)\b/.test(message);
    }

    /** The Host's reason for asking a restart, in the interface language. */
    function restartReasonText(reason, t) {
      switch (reason) {
        case 'no-hmr': return t('restartReasonNoHmr');
        case 'package-moved': return t('restartReasonPackageMoved');
        case 'host-module': return t('restartReasonHostModule');
        case 'unmanaged-plugin': return t('restartReasonUnmanagedPlugin');
        case 'module-comparison': return t('restartReasonModuleComparison');
        default: return typeof reason === 'string' ? reason : '';
      }
    }

    /** Whether a bundle is a third-party plugin installed in this profile that the Host can replace. */
    function manageable(bundle) {
      return bundle.installed === true
        && bundle.official !== true
        && bundle.availability === 'profile'
        && bundle.readOnlyReason === undefined
        && bundle.update !== undefined;
    }

    /** Whether this tab can replace the bundle itself rather than asking for a Git commit. */
    function autoUpdatable(row) {
      return row.update === 'registry';
    }

    /**
     * Whether a click on a row should toggle its tick: yes for the row's free area, never for a click that starts on
     * a control. The box handles its own clicks through `onChange`, and toggling here as well would undo it.
     * @param target The click's target, or anything with `tagName` and `closest`.
     * @param disabled Whether the row ignores clicks at all.
     * @returns true when the row itself should toggle the tick.
     */
    function rowClickToggles(target, disabled) {
      if (disabled) return false;
      if (target === null || target === undefined) return false;
      if (typeof target.closest !== 'function') return false;
      // `closest` covers a click on a child of a control, such as the box's own glyph.
      return target.closest('input,a,button,label,select,textarea') === null;
    }

    // ---------------------------------------------------------------------
    // Controller: the Host's plugins, the checks, the run, and the ticks
    // ---------------------------------------------------------------------

    function createController(ctx) {
      const store = createStore({
        status: 'idle',
        error: null,
        rows: [],
        selected: [],
        selectionReady: false,
        checks: {},
        run: null,
        stopped: false,
      });
      let disposed = false;
      let busy = false;
      /** Set by the Stop button; read between two updates so the one in flight always finishes. */
      let stopRequested = false;

      const state = () => store.getSnapshot();
      const patch = (fields) => {
        if (!disposed) store.patch(fields);
      };

      /** The display name of a row: its localized title, else its package name. */
      const titleOf = (row) => {
        const title = row.title;
        if (title === undefined) return row.name;
        try {
          return typeof ctx.locale.resolveText === 'function' ? ctx.locale.resolveText(title) : String(title);
        } catch (error) {
          void error;
          return row.name;
        }
      };

      /** Read the profile's managed bundles, keeping the ticks that still name a listed package. */
      const load = async () => {
        if (state().status === 'idle') patch({ status: 'loading' });
        let answer;
        try {
          // DSH 0.3.0 made listBundles take one options object (`{ names? }`):
          // passing nothing is rejected before the call reaches the Host. `{}`
          // means every bundle, which is what this tab lists.
          answer = await ctx.remote.pluginManager.listBundles({});
        } catch (error) {
          patch({ status: 'error', error: thrownText(error) });
          return;
        }
        if (disposed) return;
        if (!answer.ok) {
          patch({ status: 'error', error: failureText(answer) });
          return;
        }
        const rows = answer.value.filter(manageable).map((bundle) => ({
          name: bundle.name,
          title: bundle.meta === undefined ? undefined : bundle.meta.title,
          // A base64 data URL the Host read from the package's manifest icon or its exported `./icon`.
          icon: bundle.meta === undefined ? undefined : bundle.meta.icon,
          version: bundle.version,
          update: bundle.update,
          enabled: bundle.enabled === true,
          description: bundle.description,
        })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        const names = new Set(rows.map((row) => row.name));
        const savedSelection = readSelection();
        const initial = state().selectionReady
          ? state().selected
          : (savedSelection === null ? rows.filter(autoUpdatable).map((row) => row.name) : savedSelection);
        const selected = initial.filter((name) => names.has(name));
        patch({ status: 'ready', error: null, rows, selected, selectionReady: true });
        writeSelection(selected);
      };

      /**
       * Check one package's newer versions and keep the answer.
       * @returns the stored check entry, so a run can reuse it without asking again.
       */
      const checkOne = async (name) => {
        // One publish for the in-flight mark, one for the answer. Each publish
        // copies the whole check table, so two per package on a 17-plugin profile
        // copied it 34 times; the copy is the cost, not the network call.
        patch({ checks: { ...state().checks, [name]: { phase: 'checking' } } });
        let entry;
        try {
          // The generated Remote takes every business argument before its optional signal; `{}` asks the Host's plan.
          const answer = await ctx.remote.pluginManager.listVersions(name, {});
          entry = answer.ok
            ? { phase: 'done', list: answer.value, checkedAt: Date.now() }
            : { phase: 'done', failure: failureText(answer), checkedAt: Date.now() };
        } catch (error) {
          entry = { phase: 'done', failure: thrownText(error), checkedAt: Date.now() };
        }
        if (!disposed) patch({ checks: { ...state().checks, [name]: entry } });
        return entry;
      };

      /** Look one package up without publishing; the batch publishes when it is done. */
      const checkOneQuiet = async (name) => {
        try {
          const answer = await ctx.remote.pluginManager.listVersions(name, {});
          return answer.ok
            ? { phase: 'done', list: answer.value, checkedAt: Date.now() }
            : { phase: 'done', failure: failureText(answer), checkedAt: Date.now() };
        } catch (error) {
          return { phase: 'done', failure: thrownText(error), checkedAt: Date.now() };
        }
      };

      /**
       * Check many packages, publishing each answer as it lands.
       *
       * A per-package publish is what lets a row show its result the moment that
       * package is done, instead of the whole list filling in at once after the
       * last lookup. The store copies the check table on every publish, which is
       * cheap next to a registry round trip, so the earlier batching was trading
       * the only visible progress for a saving nobody could feel.
       *
       * Only the checking runs in parallel: `listVersions` reads the registry and
       * writes nothing, so several may overlap. Installation may not: the Host
       * holds the profile's `package.json` lock for a whole `updateBundle`, and a
       * second concurrent install would wait out that lock and race the lockfile.
       * @param names The package names to check.
       * @param limit The most lookups in flight.
       * @returns the answers, keyed by package name.
       */
      const checkBatch = async (names, limit = CHECK_CONCURRENCY) => {
        if (names.length === 0) return {};
        // Mark every target as in flight before the first lookup. Without this a
        // second check looked frozen: each row already read "up to date", its
        // answer came back "up to date" again, and nothing on screen moved until
        // the whole batch finished. The mark is one publish for the batch.
        const pending = { ...state().checks };
        for (const name of names) pending[name] = { phase: 'checking' };
        if (!disposed) patch({ checks: pending });

        const results = {};
        const queue = [...names];
        const worker = async () => {
          while (queue.length > 0) {
            if (disposed || stopRequested) return;
            const name = queue.shift();
            if (name === undefined) return;
            const entry = await checkOneQuiet(name);
            results[name] = entry;
            if (!disposed) patch({ checks: { ...state().checks, [name]: entry } });
          }
        };
        await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), queue.length) }, worker));
        return results;
      };

      /** Replace one package with a version the Host already answered for. */
      const updateOne = async (row, candidate, check) => {
        const registry = check === undefined || check.list === undefined || check.list.status !== 'listed'
          ? undefined
          : check.list.registry;
        const attempt = async () => {
          let answer;
          try {
            answer = await ctx.remote.pluginManager.updateBundle(row.name, candidate.version,
              registry === undefined ? {} : { registry });
          } catch (error) {
            return { name: row.name, from: row.version, to: candidate.version, ok: false, message: thrownText(error) };
          }
          if (!answer.ok) {
            return { name: row.name, from: row.version, to: candidate.version, ok: false, message: failureText(answer) };
          }
          const outcome = answer.value;
          const change = outcome.result;
          const applied = change.changed === true
            && (change.application === 'applied' || change.application === 'restart-required' || change.application === 'overridden');
          if (!applied) {
            const reason = change.error === undefined
              ? change.application
              : (change.error.diagnostic === undefined ? change.error.code : change.error.diagnostic);
            return { name: row.name, from: outcome.from, to: outcome.to, ok: false, message: String(reason) };
          }
          return {
            name: row.name,
            from: outcome.from,
            to: outcome.to,
            ok: true,
            restart: change.application === 'restart-required',
            overridden: change.application === 'overridden',
            ...(change.restartReason === undefined ? {} : { restartReason: change.restartReason }),
          };
        };
        const first = await attempt();
        // Only a transient Windows lock is tried again, and only this package:
        // a real failure stays a failure, and a stop keeps its "finish the one
        // in flight" promise instead of starting a second attempt.
        if (first.ok || disposed || stopRequested || !transientUpdateFailure(first.message)) return first;
        await new Promise((resolve) => setTimeout(resolve, TRANSIENT_RETRY_MS));
        if (disposed || stopRequested) return first;
        return attempt();
      };

      /**
       * Check the ticked packages, then update each one that has a newer stable release, in list order.
       *
       * A target whose check finished within `CHECK_FRESH_MS` reuses that answer, so pressing Check and then Update
       * asks the registry once rather than twice. Anything older, or never checked, is queried again: an answer from
       * an earlier moment may predate the release that now exists, and skipping on it would report "no update" for a
       * plugin that has one. The checks overlap, the installs do not. A failed install is recorded and the run
       * continues, so one plugin cannot strand the rest.
       */
      const runSelected = async () => {
        if (busy) return;
        const { rows, selected, checks } = state();
        const targets = rows.filter((row) => selected.includes(row.name) && autoUpdatable(row));
        if (targets.length === 0) {
          patch({ run: { phase: 'done', total: 0, done: 0, results: [], nothing: true } });
          return;
        }
        busy = true;
        stopRequested = false;
        patch({ run: { phase: 'preparing', total: targets.length, done: 0, results: [], current: null }, stopped: false });
        try {
          const now = Date.now();
          const stale = targets
            .filter((row) => {
              const check = checks[row.name];
              return check === undefined || check.phase !== 'done' || now - check.checkedAt >= CHECK_FRESH_MS;
            })
            .map((row) => row.name);
          await checkBatch(stale);
          const planned = state().checks;
          for (const row of targets) {
            if (disposed || stopRequested) break;
            const check = planned[row.name];
            const candidate = updateCandidate(check === undefined ? undefined : check.list);
            const current = state().run;
            if (candidate === undefined) {
              patch({
                run: {
                  ...current,
                  done: current.done + 1,
                  results: [...current.results, { name: row.name, ok: true, skipped: true }],
                },
              });
              continue;
            }
            patch({ run: { ...current, phase: 'running', current: { name: row.name, from: row.version, to: candidate.version } } });
            const result = await updateOne(row, candidate, check);
            if (disposed) return;
            const after = state().run;
            patch({
              run: {
                ...after,
                phase: 'running',
                current: null,
                done: after.done + 1,
                results: [...after.results, result],
              },
            });
            await load();
          }
          if (disposed) return;
          patch({ run: { ...state().run, phase: stopRequested ? 'stopped' : 'done', current: null } });
          // Re-read only the versions this run actually replaced, so their rows
          // show the new installs. Re-checking every ticked package here asked
          // the registry a second time for packages that did not change.
          const replaced = new Set(state().run.results
            .filter((result) => result.ok === true && result.skipped !== true)
            .map((result) => result.name));
          await checkBatch([...replaced]);
        } finally {
          busy = false;
          // The flag belongs to this run alone. Clearing only the store's notice left it set for ever, and every
          // later `checkBatch` returns on its first test, so Check quietly stopped doing anything until the next run
          // reset it. It is cleared here, not before the re-check above, so a stopped run does not check again.
          stopRequested = false;
          if (!disposed) patch({ stopped: false });
        }
      };

      const toggle = (name, checked) => {
        const selected = state().selected.filter((item) => item !== name);
        if (checked) selected.push(name);
        patch({ selected });
        writeSelection(selected);
      };

      const selectAll = (checked) => {
        const names = checked ? state().rows.filter(autoUpdatable).map((row) => row.name) : [];
        patch({ selected: names });
        writeSelection(names);
      };

      const requestStop = () => {
        stopRequested = true;
        patch({ stopped: true });
      };

      return {
        store,
        titleOf,
        load,
        checkBatch,
        runSelected,
        toggle,
        selectAll,
        requestStop,
        isBusy: () => busy,
        dispose() {
          disposed = true;
        },
      };
    }

    // ---------------------------------------------------------------------
    // Styling: host theme tokens only, rendered as an element so unmounting
    // removes it.
    // ---------------------------------------------------------------------

    const CSS = `
.bu-root{display:flex;flex-direction:column;gap:14px;max-width:760px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}
.bu-head{display:flex;flex-direction:column;gap:6px}
.bu-title{margin:0;font-size:15px;font-weight:600;line-height:22px}
.bu-intro{margin:0;color:var(--dsw-alias-label-secondary);font-size:13px}
.bu-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.bu-btn{font:inherit;font-size:13px;line-height:20px;padding:4px 12px;border-radius:8px;cursor:pointer;border:.5px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary)}
.bu-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}
.bu-btn:disabled{opacity:.45;cursor:default}
.bu-btn[data-primary=true]{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:#fff}
/* The generic hover rule below outranks this one on specificity (class + two
   pseudo-classes beats class + attribute), so the primary button's background
   was replaced on hover and its white label became invisible on a light fill.
   Repeat the primary rule with the hover states attached to win it back. */
.bu-btn[data-primary=true]:hover:not(:disabled){background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:#fff;filter:brightness(1.12)}
.bu-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary));outline-offset:2px}
.bu-btn-quiet{border-color:transparent;color:var(--dsw-alias-label-secondary)}
/* Same specificity trap as the primary button: the generic hover background
   would win over this rule, so the quiet hover repeats the full selector. */
.bu-btn-quiet:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.bu-divider{width:1px;align-self:stretch;margin:2px 2px;background:var(--dsw-alias-border-l1);flex:none}
.bu-spacer{flex:1}
.bu-note{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;margin:0}
.bu-allCurrent{color:var(--dsw-alias-state-success-primary);font-size:13px;font-weight:500}
.bu-summary{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;margin:0;font-variant-numeric:tabular-nums}
.bu-count{color:var(--dsw-alias-label-secondary);font-size:12px;white-space:nowrap}
.bu-list{list-style:none;margin:0;padding:0;border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);overflow:hidden}
.bu-row{display:grid;grid-template-columns:auto auto auto minmax(0,1fr) auto;align-items:center;gap:10px;padding:8px 12px;line-height:18px;position:relative}
/* One hairline between rows instead of a box around each: a stack of bordered
   cards read as a ladder of lines. The rule belongs to the row below it, so the
   card's own top edge is never doubled, and it is inset to clear the rounded
   corners. */
.bu-row + .bu-row{box-shadow:inset 0 .5px 0 var(--dsw-alias-border-l1)}
.bu-row[data-off=true]{opacity:.62}
.bu-row[data-clickable=true]{cursor:pointer}
.bu-row[data-clickable=true]:hover{background:var(--dsw-alias-bg-layer-2)}
.bu-row[data-clickable=true] .bu-check{cursor:pointer}
.bu-check{width:14px;height:14px;margin:0;cursor:pointer;accent-color:var(--dsw-alias-brand-primary)}
.bu-check:disabled{cursor:default}
.bu-enabled{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;flex:none;border-radius:50%;cursor:default;background:var(--dsw-alias-state-idle-primary);box-shadow:inset 0 0 0 1px color-mix(in srgb, currentColor 12%, transparent)}
.bu-enabled[data-on=true]{background:var(--dsw-alias-state-success-primary)}
.bu-art-frame{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex:none;color:var(--dsw-alias-label-secondary)}
.bu-art{width:28px;height:28px;border-radius:6px;object-fit:contain;display:block}
.bu-art-fallback{display:flex;align-items:center;justify-content:center;border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-weight:600;line-height:1;user-select:none}
.bu-main{display:flex;flex-direction:column;gap:0;min-width:0}
.bu-name{font-weight:500;overflow-wrap:anywhere}
.bu-sub{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:16px;overflow-wrap:anywhere}
.bu-right{display:flex;flex-direction:row;align-items:baseline;gap:8px;white-space:nowrap}
.bu-ver{font-variant-numeric:tabular-nums;white-space:nowrap}
.bu-arrow{color:var(--dsw-alias-label-secondary);margin:0 3px}
.bu-next{color:var(--dsw-alias-state-success-primary);font-weight:500}
.bu-bad{color:var(--dsw-alias-state-error-primary)}
.bu-warn{color:var(--dsw-alias-state-warn-primary)}
.bu-idle{color:var(--dsw-alias-label-secondary);font-size:12px}
.bu-run{display:flex;flex-direction:column;gap:8px;padding:12px;border:.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.bu-run[data-idle=true]{border-style:dashed;border-color:var(--dsw-alias-border-l1);background:transparent}
.bu-run[data-idle=true] .bu-run-title{color:var(--dsw-alias-label-secondary);font-weight:500}
.bu-run-title{margin:0;font-weight:600;font-size:13px}
.bu-track{height:4px;border-radius:2px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.bu-fill{height:100%;background:var(--dsw-alias-brand-primary);transition:width .2s ease}
.bu-results{list-style:none;margin:0;padding:0 4px 0 0;display:flex;flex-direction:column;gap:3px;max-height:104px;overflow-y:auto;overscroll-behavior:contain}
.bu-results::-webkit-scrollbar{width:8px}
.bu-results::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l2);border-radius:4px}
.bu-results::-webkit-scrollbar-track{background:transparent}
.bu-result{display:flex;gap:8px;align-items:baseline;font-size:12px;line-height:18px;flex-wrap:wrap}
.bu-result b{font-weight:500;overflow-wrap:anywhere}
.bu-empty{margin:0;color:var(--dsw-alias-label-secondary)}
.bu-fail{display:flex;align-items:center;gap:10px;color:var(--dsw-alias-state-error-primary)}
@media (max-width:560px){.bu-row{grid-template-columns:auto auto auto minmax(0,1fr)}.bu-right{grid-column:3 / -1;justify-content:flex-start;flex-wrap:wrap}}
`;

    // ---------------------------------------------------------------------
    // View
    // ---------------------------------------------------------------------

    function fill(template, values) {
      return String(template).replace(/\{(\w+)\}/g, (match, key) => (values[key] === undefined ? match : String(values[key])));
    }

    /**
     * The moment a check finished, as `YYYY-MM-DD HH:MM`. Written out rather than
     * localised so the same reading appears in every interface language and does
     * not change shape between day, month and year positions.
     * @param stamp Milliseconds since the epoch.
     * @returns the local date and time, to the minute.
     */
    function formatCheckedAt(stamp) {
      const at = new Date(stamp);
      const pad = (value) => String(value).padStart(2, '0');
      return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
    }

    /** Insert the tab's stylesheet once per mounted tab, and let React keep it across renders. */
    function StyleOnce() {
      // An empty component whose only job is to keep the module-level CSS string
      // in one element. Its identity never changes, so React reuses the element
      // instead of replacing it on every parent render.
      return h('style', null, CSS);
    }

    function RowStatus({ row, check, t }) {
      if (!autoUpdatable(row)) return h('span', { className: 'bu-idle' }, t('notUpdatable'));
      // A check in flight says so. Without the middle state the row's text was
      // identical before and after a re-check, so the pass looked like nothing
      // happened until the whole batch landed.
      if (check !== undefined && check.phase === 'checking') {
        return h('span', { className: 'bu-idle' }, t('rowChecking'));
      }
      if (check === undefined || check.phase !== 'done') return h('span', { className: 'bu-idle' }, t('noCheck'));
      if (check.failure !== undefined) {
        return h('span', { className: 'bu-bad' }, fill(t('checkFailed'), { reason: check.failure }));
      }
      const candidate = updateCandidate(check.list);
      if (candidate !== undefined) return h('span', { className: 'bu-next' }, fill(t('updateAvailable'), { version: candidate.version }));
      const rejected = firstRejected(check.list);
      if (rejected !== undefined) return h('span', { className: 'bu-warn' }, fill(t('incompatibleSkipped'), { name: row.name, version: rejected.version }));
      if (check.list !== undefined && check.list.status === 'refused') {
        return h('span', { className: 'bu-warn' }, fill(t('checkFailed'), { reason: check.list.reason }));
      }
      return h('span', { className: 'bu-idle' }, t('upToDate'));
    }

    /**
     * The short label a plugin without artwork is drawn with. Two letters keep the six iconless plugins in this
     * profile apart: `builtin-browser` reads `BB`, `computer-use-win` `CU`, `cost-meter` `CM`, `prompt` `PR`,
     * `see-on-phone` `SO`, `synapse` `SY`. One initial would collide (`computer`/`cost`, `see`/`synapse`).
     * @param name The package name the row lists.
     * @returns two upper-case characters, or `?` for a name with none.
     */
    function initialOf(name) {
      const bare = String(name).replace(/^@[^/]+\//, '').replace(/^dsh-/, '');
      const words = bare.split(/[-_.\s]+/).filter((word) => /[a-z0-9]/i.test(word));
      const letters = words.length > 1
        ? words.slice(0, 2).map((word) => word[0]).join('')
        : (words[0] ?? '').slice(0, 2);
      return letters === '' ? '?' : letters.toUpperCase();
    }

    /**
     * Artwork for a plugin whose manifest publishes no icon, or whose image fails to decode: a tinted square carrying
     * the package's two-letter label. A letter never reads as a second checkbox beside the row's own.
     */
    function ArtworkFallback({ name, size }) {
      return h('span', {
        className: 'bu-art-fallback',
        style: { width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.42)}px` },
        'aria-hidden': true,
      }, initialOf(name));
    }

    /** A plugin's own icon, read from the Host as a data URL; a failed decode keeps the initial in place. */
    function PluginArtwork({ src, name, size }) {
      const [failed, setFailed] = React.useState();
      return src === undefined || src === failed
        ? h(ArtworkFallback, { name, size })
        : h('img', {
          className: 'bu-art',
          src,
          width: size,
          height: size,
          alt: '',
          loading: 'lazy',
          decoding: 'async',
          onError: () => { setFailed(src); },
        });
    }

    /**
     * One row. Wrapped in `React.memo` below so a change to one plugin's check
     * does not re-render the other sixteen: a check publishes twice per package,
     * and without this every publish redrew the whole list.
     */
    function PluginRowView({ row, check, checked, busy, t, titleOf, onToggle }) {
      const candidate = check === undefined || check.phase !== 'done' ? undefined : updateCandidate(check.list);
      const disabled = busy || !autoUpdatable(row);
      // The row's free area toggles the tick, so clicking the artwork, the name
      // or the version does what clicking the box does. A click that starts on
      // the box itself is left alone: the box's own onChange already handled it,
      // and reacting here too would toggle it straight back.
      const onRowClick = (event) => {
        if (rowClickToggles(event.target, disabled)) onToggle(row.name, !checked);
      };
      return h('li', {
        className: 'bu-row',
        'data-off': String(!autoUpdatable(row)),
        'data-clickable': String(!disabled),
        onClick: onRowClick,
      },
        h('input', {
          className: 'bu-check',
          type: 'checkbox',
          checked,
          disabled,
          'aria-label': titleOf(row),
          onChange: (event) => { onToggle(row.name, event.target.checked); },
        }),
        // Whether the profile switches this bundle on, between the tick and the artwork. It is a state, not a
        // control: turning a plugin on or off belongs on the Plugins page, which owns that decision. Drawn as a
        // dot alone — the word beside it repeated sixteen times said nothing the colour did not.
        h('span', {
          className: 'bu-enabled',
          'data-on': String(row.enabled),
          title: row.enabled ? t('enabled') : t('disabledHint'),
          role: 'img',
          'aria-label': row.enabled ? t('enabled') : t('disabledShort'),
        }),
        h('span', { className: 'bu-art-frame', 'aria-hidden': true },
          h(PluginArtwork, { src: row.icon, name: row.name, size: 28 }),
        ),
        h('div', { className: 'bu-main' },
          h('span', { className: 'bu-name' }, titleOf(row)),
          h('span', { className: 'bu-sub' }, autoUpdatable(row) ? row.name : `${row.name} · ${t('notUpdatableHint')}`),
        ),
        h('div', { className: 'bu-right' },
          h('span', { className: 'bu-ver' },
            h('span', null, row.version === undefined ? '—' : row.version),
            candidate === undefined ? null : h('span', { className: 'bu-arrow' }, '→'),
            candidate === undefined ? null : h('span', { className: 'bu-next' }, candidate.version),
          ),
          h(RowStatus, { row, check, t }),
        ),
      );
    }

    /**
     * Compare the props that actually decide a row's output. `t`, `titleOf` and
     * `onToggle` are stable references from the controller, so they are compared
     * as-is; `row`, `check`, `checked` and `busy` are what change.
     */
    function rowPropsEqual(a, b) {
      return a.row === b.row
        && a.check === b.check
        && a.checked === b.checked
        && a.busy === b.busy
        && a.t === b.t
        && a.titleOf === b.titleOf
        && a.onToggle === b.onToggle;
    }

    // `memo` is used when the page's React provides it, and skipped when it does
    // not: the row is correct either way, and a bare `React.memo(...)` call would
    // blank the whole tab on a runtime without it. The tab's real saving comes
    // from publishing once per batch rather than twice per package.
    const PluginRow = typeof React.memo === 'function'
      ? React.memo(PluginRowView, rowPropsEqual)
      : PluginRowView;

    function RunPanel({ run, t, onStop }) {
      // The panel keeps its seat before the list has ever run, showing the idle
      // line instead of disappearing. Hiding it made the list jump down the first
      // time a run started.
      const idle = run === null;
      const total = idle || run.total === undefined ? 0 : run.total;
      const done = idle || run.done === undefined ? 0 : run.done;
      const results = idle || run.results === undefined ? [] : run.results;
      const ok = results.filter((result) => result.ok === true && result.skipped !== true).length;
      const failed = results.filter((result) => result.ok === false).length;
      const skipped = results.filter((result) => result.skipped === true).length;
      const percent = total === 0 ? 0 : Math.round((done / total) * 100);
      const active = !idle && (run.phase === 'running' || run.phase === 'preparing');
      // A run where nothing needed installing must say so in its summary. The
      // bare totals ("finished 17 / 17, 0 updated, 0 failed") read like the run
      // did nothing at all, which is how "everything is already current" looked
      // like a silent no-op.
      const nothingToDo = !idle && !active && run.nothing !== true && run.phase !== 'stopped'
        && failed === 0 && ok === 0 && skipped > 0;
      // The list holds only what actually happened: an install that succeeded or
      // failed. A package already on its newest release produced no change, and a
      // run of eighteen plugins where one updated listed seventeen lines of noise
      // around the single line worth reading. Newest first, so the current install
      // stays at the top of the capped box.
      const shownResults = [...results]
        .filter((result) => result.skipped !== true)
        .reverse();
      const restarting = results.filter((result) => result.ok === true && result.restart === true);
      return h('section', { className: 'bu-run', 'data-idle': String(idle), 'aria-live': 'polite' },
        h('div', { className: 'bu-bar' },
          h('h3', { className: 'bu-run-title' }, t('runTitle')),
          active ? h('span', { className: 'bu-spacer' }) : null,
          active ? h('button', { className: 'bu-btn', type: 'button', onClick: onStop }, t('stop')) : null,
        ),
        total > 0 && !idle ? h('div', { className: 'bu-track' }, h('div', { className: 'bu-fill', style: { width: `${percent}%` } })) : null,
        h('p', { className: nothingToDo ? 'bu-note bu-allCurrent' : 'bu-note' },
          idle
            ? t('runIdle')
            : run.phase === 'preparing'
              ? t('runPreparing')
              : run.phase === 'running' && run.current !== null
                ? fill(t('runUpdating'), { name: run.current.name, from: run.current.from, to: run.current.to })
                : run.nothing === true
                  ? t('runNothing')
                  : run.phase === 'stopped'
                    ? t('runCancelled')
                    : nothingToDo
                      ? fill(t('runAllCurrent'), { count: skipped })
                      : fill(t('runSummary'), { done, total, ok, failed }),
        ),
        // A restart the Host asked for is a standing instruction, not a footnote
        // on one row: say it above the list as soon as any updated plugin needs
        // it, even while later packages in the batch are still installing, and
        // keep the Host's own reason so the user knows why.
        restarting.length === 0 ? null : h('p', { className: 'bu-note bu-warn', role: 'status' },
          fill(t('runRestartSummary'), { count: restarting.length, names: restarting.map((result) => result.name).join(', ') }),
        ),
        // Only the rows that changed something are listed. A plugin already on
        // its newest release wrote nothing, and printing "no update available"
        // for each of them buried the one or two lines that matter.
        shownResults.length === 0 ? null : h('ul', { className: 'bu-results' }, shownResults.map((result, index) => h('li', { className: 'bu-result', key: `${result.name}-${index}` },
          h('b', null, result.name),
          result.ok === true
            ? (result.overridden === true
              ? h('span', { className: 'bu-warn' }, t('runOverridden'))
              : h('span', { className: 'bu-next' }, result.restart === true
                ? (result.restartReason === undefined
                  ? t('runRestart')
                  : fill(t('runRestartReason'), { reason: restartReasonText(result.restartReason, t) }))
                : t('runSuccess')))
            : h('span', { className: 'bu-bad' }, `${t('runFailed')} · ${result.message === undefined ? '' : result.message}`),
          result.ok === true ? h('span', { className: 'bu-idle' }, `${result.from} → ${result.to}`) : null,
        ))),
      );
    }

    function BulkUpdateTab(props) {
      const { store, actions, t } = props;
      const state = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
      const [checking, setChecking] = React.useState(false);
      const [starting, setStarting] = React.useState(false);
      const mounted = React.useRef(true);

      React.useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
      }, []);

      React.useEffect(() => { void actions.load(); }, [actions]);

      const running = state.run !== null && (state.run.phase === 'running' || state.run.phase === 'preparing');
      const busy = checking || starting || running;
      const updatable = state.rows.filter(autoUpdatable);
      const selectedUpdatable = updatable.filter((row) => state.selected.includes(row.name));
      /** How many ticked plugins actually have a newer release: asked of the checks, never of the ticks. */
      const selectedWithUpdate = selectedUpdatable.filter((row) => {
        const check = state.checks[row.name];
        return check !== undefined && check.phase === 'done' && updateCandidate(check.list) !== undefined;
      }).length;

      const onCheck = async () => {
        // Every listable plugin is checked, ticked or not: the tick decides what
        // gets installed, not what gets looked at. The cost of that is bounded by
        // checking one package at a time, not by narrowing the list.
        const targets = updatable.map((row) => row.name);
        if (targets.length === 0) return;
        setChecking(true);
        try {
          await actions.checkBatch(targets);
        } finally {
          if (mounted.current) setChecking(false);
        }
      };

      const onRun = async () => {
        setStarting(true);
        try {
          await actions.runSelected();
        } finally {
          if (mounted.current) setStarting(false);
        }
      };

      const checkedAt = Object.values(state.checks)
        .map((check) => check.checkedAt)
        .filter((value) => typeof value === 'number')
        .sort((a, b) => b - a)[0];

      return h('div', { className: 'bu-root' },
        // The stylesheet is mounted once for the package, not on every render:
        // re-creating this element whenever the controller published a change
        // made the tab rewrite its whole style sheet dozens of times per check.
        h(StyleOnce, null),
        h('div', { className: 'bu-head' },
          h('h2', { className: 'bu-title' }, t('heading')),
          h('p', { className: 'bu-intro' }, t('intro')),
          h('p', { className: 'bu-summary' }, fill(t('summary'), {
            total: state.rows.length,
            enabled: state.rows.filter((row) => row.enabled).length,
            // The ticks themselves: a row that cannot be ticked is not counted, and nothing here asks whether it
            // has an update. Whether a ticked plugin actually updates is the fourth field's own count.
            selected: state.selected.length,
            updates: checking
              ? t('updatesChecking')
              : checkedAt === undefined
                ? t('updatesNone')
                : fill(t('updatesFound'), { count: selectedWithUpdate }),
          })),
        ),
        // One toolbar row: the actions on the left, the last check's time pushed
        // to the right edge. Two rows spent a full line on three secondary
        // buttons and made the list start lower than it needed to.
        h('div', { className: 'bu-bar' },
          h('button', { className: 'bu-btn', type: 'button', disabled: busy, onClick: () => { void actions.load(); } }, t('refresh')),
          h('button', { className: 'bu-btn', type: 'button', disabled: busy || updatable.length === 0, onClick: () => { void onCheck(); } },
            checking ? t('checking') : t('check')),
          h('button', {
            className: 'bu-btn',
            type: 'button',
            'data-primary': 'true',
            disabled: busy || selectedUpdatable.length === 0,
            onClick: () => { void onRun(); },
          }, starting && !running ? t('checking') : t('update')),
          h('span', { className: 'bu-divider', 'aria-hidden': true }),
          h('button', { className: 'bu-btn bu-btn-quiet', type: 'button', disabled: busy, onClick: () => { actions.selectAll(true); } }, t('selectAll')),
          h('button', { className: 'bu-btn bu-btn-quiet', type: 'button', disabled: busy, onClick: () => { actions.selectAll(false); } }, t('selectNone')),
          checkedAt === undefined ? null : h('span', { className: 'bu-spacer' }),
          checkedAt === undefined ? null : h('span', { className: 'bu-count' }, fill(t('checkedAt'), { time: formatCheckedAt(checkedAt) })),
        ),
        state.status === 'loading' ? h('p', { className: 'bu-empty' }, t('loading')) : null,
        state.status === 'error' ? h('div', { className: 'bu-fail' },
          h('span', null, fill(t('loadFailed'), { reason: state.error === null ? '' : state.error })),
          h('button', { className: 'bu-btn', type: 'button', onClick: () => { void actions.load(); } }, t('refresh')),
        ) : null,
        // The progress panel sits between the buttons and the list, and keeps its place whether or not a run is
        // under way. Below the list it was off-screen for a long profile, and appearing there pushed nothing; above
        // the list but shown only after a click it would shove every row down mid-click. A fixed seat costs a little
        // height and never moves the rows.
        h(RunPanel, { run: state.run, t, onStop: actions.requestStop }),
        state.stopped === true ? h('p', { className: 'bu-note' }, t('stopped')) : null,
        state.status === 'ready' && state.rows.length === 0 ? h('p', { className: 'bu-empty' }, t('empty')) : null,
        state.rows.length === 0 ? null : h('ul', { className: 'bu-list' }, state.rows.map((row) => h(PluginRow, {
          key: row.name,
          row,
          check: state.checks[row.name],
          checked: state.selected.includes(row.name),
          busy,
          t,
          titleOf: actions.titleOf,
          onToggle: actions.toggle,
        }))),
        state.rows.length === 0 ? null : h('p', { className: 'bu-note' }, t('prereleaseNote')),
        // A check takes a while on a large profile. Saying so while it runs is the
        // difference between "working" and "frozen".
        checking ? h('p', { className: 'bu-note' }, t('slowCheckHint')) : null,
      );
    }

    // ---------------------------------------------------------------------
    // Registration
    // ---------------------------------------------------------------------

    return {
      // `remote` belongs here as well as `remote.pluginManager`: a Cordis scope only exposes a service the
      // context it is read through declares, so the nested scope below could not read `ctx.remote` without it.
      inject: ['slots', 'locale', 'remote'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'bulk-update: dictionaries');
        const t = ctx.locale.bind(NS);
        // The plugin manager is optional: without it the tab is never registered, and nothing else notices.
        ctx.inject(['remote', 'remote.pluginManager'], (scope) => {
          const controller = createController(scope);
          scope.effect(() => () => { controller.dispose(); }, 'bulk-update: controller');
          const face = {
            store: controller.store,
            actions: {
              load: controller.load,
              checkBatch: controller.checkBatch,
              runSelected: controller.runSelected,
              toggle: controller.toggle,
              selectAll: controller.selectAll,
              requestStop: controller.requestStop,
              titleOf: controller.titleOf,
            },
          };
          scope.slots.inject('plugins.tab', () => scope.slots.register({
            name: 'plugins.tab',
            id: 'bulk-update',
            order: 20,
            label: () => t('title'),
            locale: NS,
            inject: () => face,
          }, BulkUpdateTab));
        });
      },
      /** The two-letter label a row without artwork is drawn with; exposed for the offline harness. */
      labelOf: initialOf,
      /** The row's click decision; exposed so the offline harness tests the real rule rather than a copy. */
      rowClickToggles: rowClickToggles,
    };
  },
});
