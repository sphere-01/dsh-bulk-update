# dsh-bulk-update

简体中文 | [English](README.en.md)

在 DSH 的插件页加一个**「批量更新」**标签页：勾选你自己安装的第三方插件，检查哪些有新版本，然后一键按顺序更新完。

它通过 DSH 自带的 `pluginManager` 服务（`listBundles`、`listVersions`、`updateBundle`）工作，**不后台检查、不自动更新、没有第二套安装器**——你不点「一键更新」，它什么都不改。

## 为什么做这个

DSH 原本只能一个一个插件地点开、检查、更新。装了十几个第三方插件之后，这件事每天重复一遍很烦。这个插件把「检查全部 → 勾选要更新的 → 依次装完」合并成一次操作。

## 安装

**从 npm 安装（推荐）**：

```
dsh plugin --profile desktop add dsh-bulk-update
```

这样装完之后，这个插件自身也能被「批量更新」自动更新。

**从 GitHub 安装**（想锁定某个具体版本时）：

```
dsh plugin --profile desktop add git+https://github.com/sphere-01/dsh-bulk-update.git#v1.1.2
```

DSH 的 Git 安装要求固定到一个具体的引用，不能只写分支名。这里用的是版本标签 `v1.1.2`，方便阅读。标签不接受时，用 `git rev-parse v1.1.2` 打印出的完整 40 位 commit 替换它。

装完后刷新页面，插件页就会出现「批量更新」标签。

> 也可以把仓库克隆下来，用本地目录方式安装，适合你想改代码的情况。

### 怎么更新到新版本

- **从 npm 装的**：和其它插件一样，用「批量更新」自己更新，或 `dsh plugin --profile desktop add dsh-bulk-update@latest`
- **从 Git 装的**：它不能被自己更新（Git 仓库没有版本列表可查），需要卸载重装：

```powershell
dsh plugin --profile desktop remove dsh-bulk-update
dsh plugin --profile desktop add git+https://github.com/sphere-01/dsh-bulk-update.git#<新版本标签>
```


## 怎么用

1. 打开插件页 → **批量更新**
2. 列表里是你能自动更新的第三方插件，默认全部勾选
3. 点 **检查更新**，每行会显示 `当前版本 → 最新版本`
4. 取消勾选你不想动的，点 **一键更新**
5. 底部进度区会逐个显示结果

顶部那行汇总会告诉你：共几个插件、几个已启用、你勾了几个、其中几个真有新版本。

## 它列出哪些插件

只列**这个 profile 里安装的、Host 能就地替换的第三方插件**：已安装、`availability` 为 `profile`、非官方、不是管理类插件、且带 `update` 类型。

DSH 自带的插件、官方按需捆绑包、以及没有 bundle 声明的依赖**不会出现**，所以不可能被误更新。

从 Git 安装的插件**会列出来，但勾不上**——DSH 只接受「换到另一个固定 commit」这种操作，必须人工指定具体 commit。

## 更新时做了什么

- **检查**：向 Host 查询每个包的新版本，最多 4 个并发（只读操作，可以并行）
- **挑选**：只选最新的**正式版**，且必须声明了 bundle、兼容当前 DSH、未被弃用。预发布版和已弃用版永远不会被自动选中
- **更新**：按列表顺序逐个调用 `updateBundle`，**严格串行**。因为 DSH 在安装期间会锁住 profile 的 `package.json`，并发安装只会撞锁并可能写坏 lockfile
- **容错**：某个插件装失败会被记录，**继续装下一个**，不会因为一个坏插件卡住整批
- **停止**：点「停止」会等当前正在装的那个装完，然后不再继续

勾选状态存在浏览器的 `localStorage` 里，刷新页面会保留。

## 使用限制

- **就地替换需要 DSH 的热重载支持**。如果没有，结果会明确写「需要重启 DSH」，新版在重启后才生效
- **某些版本会被跳过**：如果某版本的 `engines.dsh` 或 DSH peer 依赖拒绝当前运行的 DSH，它会显示原因而不是强行安装
- **标签页关掉就不跑了**。没有后台任务
- **不能中途取消正在安装的那一个**。停止只在两次安装之间生效——这是刻意的，写到一半硬砍可能留下损坏的 `package.json`

## 兼容性

需要 DSH `>= 0.2.2-rc.1`。

## 开发

源码没有构建步骤，`client.js` 是手写的、DSH 模块加载器能直接吃的形式。

```bash
node --check client.js
node test/harness.mjs   # 基础路径与已修复的缺陷
node test/modes.mjs     # 32 个真实使用场景
```

测试用 mock 的 `pluginManager` 驱动，不需要装 DSH 也能跑。

## 许可

MIT
