# Paseo 个人 Fork 维护与发布指南

本仓库 (`Laokashouji/paseo`) 通过 **上游 minor 版本常规合并流 + 独立 GitHub Actions 发布流水线** 在跟随上游 `getpaseo/paseo` 演进的同时，独立维护个人增强能力，并支持 macOS Apple Silicon 正式签名、公证、Linux Daemon 托管自更新与 iOS 私有 TestFlight 自动分发。

## 1. 设计原则与分支拓扑

- **低侵入上游文件**：所有 fork 基础设施文件全部放在新增路径（`.github/workflows/fork-release.yml`、`.github/workflows/fork-diff-pages.yml`、`.github/workflows/upstream-minor-merge.yml`、`scripts/fork/*`、`fork.yaml`、`FORK.md`、`FORK_CHANGELOG.md`），业务增强尽量隔离到独立目录与明确扩展点，减小每次同步上游时的合并冲突面。
- **常规合并优先（每逢上游 minor 版本对齐）**：长期演进的 `fork` 分支采用标准 `git merge --no-ff` 通过同步 PR 分支（`chore/sync-upstream-vX.Y.Z`）合入上游，不强推改写 `fork` 历史；自动优先对齐上游 `upstream/main` 上对应的 `chore(release): reconcile vX.Y.Z` 提交，避免直接合并上游短命发布分支导致后续版本反复冲突 `CHANGELOG.md` 与 `package-lock.json`。
- **推荐分支结构**：

```text
upstream/main (getpaseo/paseo)
  └── chore(release): reconcile v0.18.1 ──┐
                                          ▼ (regular --no-ff merge PR)
fork ─────────────────────────────────> chore/sync-upstream-v0.19.0 ──> fork
  ├── feat/feature-a                    # 个人功能分支，经 PR 合入 fork
  └── archive/fork-with-persona-and-main-chat  # 历史归档分支（保留已摘除能力快照）
```

- `origin/main` 保持为干净的上游镜像，不提交个人改动；所有 fork 发布均通过 `fork` 分支与 `fork-v*` 标签触发。
- **版本号编码**：采用 `X.Y.(501..999)`（每个上游 `X.Y` 小版本内从 `501` 起单调递增，例如上游 `0.18.1` 下第 1 次发布为 `0.18.501`，第 2 次为 `0.18.502`）：
  - 满足上游 `packages/app/native-release-version.js` 对 `minor <= 999 && patch <= 999` 的限制，确保 monorepo 所有包（含 Expo web bundle、Desktop、内置 Daemon）使用完全一致的版本号；
  - 属于合法的稳定 SemVer（无 prerelease 后缀），直接兼容 Paseo Desktop 默认 `stable` (`latest`) 自动更新通道与插件版本校验；
  - 跨 fork 重建与跨上游小/中/大版本更新严格单调递增；
  - Git 标签使用 `fork-v0.18.501`（不以 `v` 开头），避免误触发上游 `v*` 工作流，且已验证兼容 `electron-updater@6.8.3` 的 `GitHubProvider`。

## 2. 一次性初始化（Apple Developer 签名与公证）

### 步骤 A：在 Mac 上准备 Developer ID 证书与公证凭据

1. **Developer ID Application 代码签名证书**（必须由 Account Holder 在 [developer.apple.com/account](https://developer.apple.com/account) 创建）：
   - 创建或下载 **Developer ID Application** 证书，配对对应私钥打包为 `.p12`（或在钥匙串访问的「我的证书」中右键导出为 `.p12` 并设置导出密码）。
2. **公证凭据（二选一，推荐方式 1）**：
   - **方式 1（App Store Connect API Key，推荐）**：在 App Store Connect → 用户和访问 → 集成 → App Store Connect API 生成密钥（`App Manager` / `Developer` / `Admin` 均可），保存 `.p8` 文件、Key ID 与 Issuer ID。
   - **方式 2（Apple ID + App 专用密码）**：记录 10 位 Team ID，并在 [account.apple.com](https://account.apple.com) → 登录与安全 → App 专用密码生成专用密码。

### 步骤 B：上传 GitHub Secrets

```bash
# 推荐：Developer ID .p12 + App Store Connect API Key (.p8)
./scripts/fork/setup-apple-secrets.sh \
  --p12 /path/to/DeveloperIDApplication.p12 \
  --p8 /path/to/AuthKey_XXXXXXXXXX.p8 \
  --key-id XXXXXXXXXX \
  --issuer xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
```

或在 GitHub 网页端 `Settings -> Secrets and variables -> Actions` 手动添加以下 Secret：

| 类别                 | Secret 名称                                     | 内容                                                                              |
| -------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------- |
| 签名（必填）         | `APPLE_CERTIFICATE`                             | Developer ID Application `.p12` 单行 base64（`base64 -i cert.p12 \| tr -d '\n'`） |
| 签名（必填）         | `APPLE_CERTIFICATE_PASSWORD`                    | `.p12` 导出密码                                                                   |
| 公证（方式 1，推荐） | `APPLE_API_KEY`                                 | App Store Connect `.p8` 私钥（支持单行 base64 或原始 PEM）                        |
| 公证（方式 1，推荐） | `APPLE_API_KEY_ID`                              | API Key ID（10 位字符）                                                           |
| 公证（方式 1，推荐） | `APPLE_API_ISSUER`                              | API Issuer ID（UUID）                                                             |
| 公证（方式 2，备选） | `APPLE_ID` / `APPLE_PASSWORD` / `APPLE_TEAM_ID` | Apple ID 邮箱、App 专用密码与 10 位 Team ID                                       |

检查配置状态：

```bash
./scripts/fork/setup-apple-secrets.sh --check
```

### 步骤 C：启用 Fork Actions 并关闭上游无关工作流

1. 如果尚未在 fork 仓库启用 Actions，打开 `https://github.com/Laokashouji/paseo/actions` 点击启用。
2. 推送 `fork` 分支后，可执行以下命令关闭继承自上游、但在 fork 中无需运行的工作流（无需改动任何上游 YAML 文件）：

```bash
./scripts/fork/setup-apple-secrets.sh --disable-upstream-workflows
```

## 3. 日常开发与上游 minor 版本常规合并

### 新增个人功能分支并合入 `fork`

```bash
# 基于最新 fork 创建语义化特性分支开发并提 PR 合入 fork
git checkout -b feat/my-feature fork
# ... 编写代码并运行对应验证 ...
git push -u origin feat/my-feature
gh pr create --base fork --head feat/my-feature
```

### 每逢上游 minor 版本常规合并（本地 CLI）

`scripts/fork/merge-upstream-minor.sh`（核心实现位于 `scripts/fork/upstream-minor-merge.mjs`）会自动对比 `fork` 分支 `package.json` 的上游基线版本与 `upstream` 的最新稳定 `vX.Y.Z` 标签：

- **仅在出现更高 `major.minor` 时触发**：例如当前在 `0.18.x`，上游发布 `v0.18.2` 时跳过，发布 `v0.19.0`（或 `v0.19.x`）时触发常规合并；如需手动对齐 patch 版本或最新主干，可显式传 `--target v0.18.2` 或 `--target main`。
- **优先对齐 `upstream/main` 上的 reconcile 提交**：上游通常在短命发布分支上打 `vX.Y.Z` 标签，随后把 `chore(release): reconcile vX.Y.Z` 合入 `main`。工具默认定位并合并 `upstream/main` 上对应的 reconcile 提交，保持合并基点始终在线性主干上（如 reconcile 尚未合入主干则默认等待，显式传 `--allow-tag-fallback` 可直接合并标签）。
- **绝不直接改写 `fork` 分支**：始终从 `fork` 切出 `chore/sync-upstream-vX.Y.Z` 执行 `git merge --no-ff`，经校验与 PR 评审后再合入 `fork`。

```bash
# 1. 只读检查当前是否需要合并新的上游 minor 版本
./scripts/fork/merge-upstream-minor.sh check

# 2. 执行常规合并（在 chore/sync-upstream-vX.Y.Z 上完成 --no-ff merge）
./scripts/fork/merge-upstream-minor.sh run

# 3. 合并无冲突时一步推送并创建/更新指向 fork 的 PR
./scripts/fork/merge-upstream-minor.sh run --push --open-pr

# 4. 显式对齐指定上游版本或 upstream/main
./scripts/fork/merge-upstream-minor.sh run --target v0.19.0
./scripts/fork/merge-upstream-minor.sh run --target main --dry-run
```

如遇冲突，脚本会在 `chore/sync-upstream-vX.Y.Z` 上保留冲突现场并打印冲突文件列表（退出码 `3`）；按常规 Git 流程解决冲突后：

```bash
git add -A && git commit
npm run build:server && npm run typecheck && npm run lint
git push -u origin chore/sync-upstream-vX.Y.Z
gh pr create --base fork --head chore/sync-upstream-vX.Y.Z
```

### ForkSync 自动处理上游已实现的能力

先对照调用方、主机能力、请求和响应字段、错误与边界行为。确认兼容后沿用上游实现，把 Fork 独有行为迁移到回归测试，完整保留上游断言和发布检查。无法证明兼容时停止发布并报告差异。自 0.23.2 起，插件通过上游 `agent.buildForkContext` 读取历史附件，SDK 校验主机能力，原生分叉和 `/btw` 仍由 Fork 提供。

### GitHub Actions 每日巡检与手动/事件触发常规合并

`.github/workflows/upstream-minor-merge.yml` 支持三种触发方式：

1. **每日定时自动检测（`schedule`）**：每天 `02:17 UTC`（北京时间 `10:17`）自动检测上游是否发布更高 `major.minor` 稳定版；要求在 GitHub 将 `fork` 设为仓库默认分支（GitHub Actions 仅从默认分支注册 `schedule`；`origin/main` 仍保持干净上游镜像不动）。若恰好撞上上游刚打标签但 `reconcile` 尚未合入 `main` 的短暂窗口，定时任务会输出提示并正常退出，次日自动接续。
2. **手动触发（`workflow_dispatch`）**：在 GitHub Actions 页面选择 `Fork Upstream Minor Merge` 或通过 `gh workflow run upstream-minor-merge.yml --repo Laokashouji/paseo --ref fork` 运行（可选传 `target_tag`、`dry_run`、`allow_tag_fallback`、`force`）。
3. **事件驱动触发（`repository_dispatch`）**：向本仓库派发 `event_type: "upstream-minor-release"`（可选 `client_payload` 字段 `target_tag` / `dry_run` / `allow_tag_fallback` / `force`），可由外部事件转发器在上游 `main` 合入 `chore(release): reconcile vX.Y.Z` 提交时自动触发（若转发器监听的是 tag 创建早于 reconcile 合入，工作流会显式报错提醒而非静默丢事件，可待 reconcile 合入后重派发或在 payload 中传入 `allow_tag_fallback: true`）。

工作流执行逻辑：

- 检测到更高 minor 版本后，先检查远端是否已存在同名同步分支 `origin/chore/sync-upstream-vX.Y.Z`：若已包含目标上游提交则直接跳过，绝不强推覆盖人工修补提交；
- **无冲突**：在 `chore/sync-upstream-vX.Y.Z` 上执行 `git merge --no-ff`，运行 `npm ci`、`npm run build:server`、`npm run typecheck`、`npm run lint`，推送同步分支并自动创建或更新指向 `fork` 的 PR（若文本无冲突但编译/检查未过，则自动建为或转回 Draft PR 并附上失败清单）；
- **存在冲突**：安全中止合并，不改动 `fork` 分支，始终在 Actions 摘要记录冲突文件与复现命令，并将任务标记为失败。仅在当前 Fork 开启 Issues 时按标题创建或更新追踪 Issue，缺少 `upstream-sync` 标签或标签权限不影响记录。

> 首次在 GitHub 启用该工作流前，请在仓库 `Settings -> Actions -> General -> Workflow permissions` 确认已勾选 **Allow GitHub Actions to create and approve pull requests**。

> 原 `scripts/fork/sync.sh`（`jj` + `mergiraf` rebase 脚本）保留供本地实验使用；自动化上游版本同步（`bumpPolicy: patch`，覆盖 minor 与 patch 稳定版）、AI 解冲突交接与全自动发版由仓库根目录 `.forksync.yaml` 接入通用框架 [`Laokashouji/forksync`](https://github.com/Laokashouji/forksync) 驱动，手动单步同步仍可使用 `merge-upstream-minor.sh`。

自上游 0.23.1 起，Antigravity 额度查询由上游探测 CLI 版本并选择命令，旧版回退路径会识别意外启动的模型回合并停止重复尝试。Fork 保留 15 分钟额度缓存和自动刷新。

自上游 0.22.3 起，休眠对话的能力、模式和命令由上游保存。Fork 继续兼容仅记录原生分叉和侧问能力的旧存档。恢复前会按当前 Provider 能力和会话句柄判断这两个入口是否可用。已归档对话仍可分叉。

自上游 0.22.1 起，切换主机连接后，在线状态心跳由上游实现持续发往当前连接。Fork 保留了切换期间活动时间不变的回归测试。

自上游 0.19.3 起，Fork 组件按图标文件导入 Lucide 图标。应用测试通过上游 Vitest 配置从已安装的 Lucide 包生成图标替身，新增图标无需维护手写清单。

## 4. 发布 macOS Desktop 与自动更新

```bash
# 1. 先做 dry-run，核对目标 commit、自动计算的版本号与 Apple Secrets 状态
./scripts/fork/release.sh

# 2. 确认无误后推送 fork 分支与 fork-v* 标签，触发 GitHub Actions 自动签名、公证并发布
./scripts/fork/release.sh --push

# 3. 观察构建进度
gh run watch --repo Laokashouji/paseo
```

- **首次切换安装（仅需一次）**：因为你的 Apple Developer Team ID 与官方不同，官方签名包无法直接热更新到你的 fork。首次请从 `https://github.com/Laokashouji/paseo/releases/latest` 下载 `Paseo-<version>-arm64.dmg`，直接覆盖安装为 `/Applications/Paseo.app`（`~/.paseo/` 与 `~/Library/Application Support/Paseo/` 下的会话和配置全部保留）。**请勿在 `/Applications/` 下通过改名（如 `Paseo Fork.app`）与官方版双存**：两者共用同一个 `CFBundleIdentifier`（`sh.paseo.desktop`）与单实例锁，并存时 macOS 通知中心会按版本号高者拉起另一份应用并触发 `second-instance` 莫名弹新窗口；如需临时切回官方版，直接下载官方 DMG 覆盖回来即可。
- **应用图标区分**：构建流水线会在打包前通过 `scripts/fork/apply-icon.sh` 临时将 `packages/desktop/assets/icon.icns`、`icon.png` 以及 macOS 26+ Icon Composer 资源 `packages/desktop/assets/icon.icon/icon.json` 替换为蓝图蓝配色（不改动上游跟踪文件），每次自动更新都会保持蓝色图标，便于与官方黑色图标直观区分。
- **更新公告与 Release 联动**：仓库根目录的 `FORK_CHANGELOG.md` 独立记录 Fork 变更（不修改上游 `CHANGELOG.md`，零合并冲突），写作规范遵循 [docs/release.md](docs/release.md#changelog-contract-and-policy) 与 [docs/i18n.md](docs/i18n.md#chinese-style)（跳过 PR 署名规则）。桌面端在打包时自动注入 `EXPO_PUBLIC_FORK_CHANGELOG_URL` 与 `EXPO_PUBLIC_CHANGELOG_WEB_URL`，应用内「新功能 / 更新内容」弹窗会并发拉取 `FORK_CHANGELOG.md` 与上游 `CHANGELOG.md` 按发布日期倒序混排展示（同天 Fork 置顶并带 `Fork` 徽章）；`release.sh` 会在发版前校验并预览对应版本条目，CI 也会将同一份内容同步写入 GitHub Release 说明。
- 桌面打包时，流水线将同一 GitHub 仓库写入 `app-update.yml` 和应用包元数据。运行时切换更新通道也从该仓库查询版本。
- **后续所有更新**：`Paseo.app` 内的 `app-update.yml` 已自动指向 `Laokashouji/paseo`，且 `rolloutHours` 为 `0`（即时生效）。每次发版完成后，MacBook / Mac mini 上的 Paseo Desktop 都会直接检测到新版本并在应用内一键自动更新（原地替换 `/Applications/Paseo.app`）。

## 5. 安装与更新 Linux / DevBox CLI / Daemon

### 方式 A：托管 Fork Release 运行时（推荐，支持应用内一键「更新 Daemon」）

每次执行 `./scripts/fork/release.sh --push` 发布 `fork-vX.Y.Z` 时，CI 会与 macOS 桌面端并行构建 Linux x64 预编译包 `paseo-daemon-<version>-linux-x64.tar.gz` 及 `latest-daemon.json` 清单。

#### 1）全新 Linux 主机首次安装（无需克隆仓库）

前提：机器为 `linux-x64` 架构并已安装 `node` 与 `tar`（若处于 HTTP 代理环境，脚本会自动为下载步骤启用 `NODE_USE_ENV_PROXY=1`）。直接运行：

```bash
curl -fsSL https://raw.githubusercontent.com/Laokashouji/paseo/fork/scripts/fork/install-release-cli.sh | bash
paseo
```

- 脚本会将运行时安装到 `~/.local/share/paseo-fork/releases/<version>` 并建立 `current` 软链；检测到机器上尚无 `paseo` 命令时，会自动创建 `~/.local/bin/paseo -> ~/.local/bin/paseo-fork`（若 `~/.local/bin` 不在 `$PATH` 中，会提示添加到 `~/.bashrc` / `~/.zshrc`）。
- 如需后台常驻，可按需自行配置 `systemd` 用户服务（与官方 `npm install -g @getpaseo/cli` 一致）；后续发新版时直接在 Paseo 应用的「Host 设置 → 更新 Daemon」点击 **「更新」** 即可一键自更新，无需再次手动执行脚本。

#### 2）已有官方 npm 版或源码版 DevBox 迁移切换（仅首次需要）

如果机器上已经装过官方 npm 版或本地源码版 `paseo`，脚本默认不会覆盖现有入口；加 `--switch-default` 完成一次性切换（自动备份原路径）并重启一次 `systemd` 服务：

```bash
# 在仓库目录执行（或直接用上面的 curl 管道追加 -s -- --switch-default）
./scripts/fork/install-release-cli.sh --switch-default

# 首次切换需通过 systemd 完整重启一次，让 Supervisor 切到托管运行时
systemctl --user restart paseo-daemon.service
```

完成切换后：

- DevBox 显示与 Mac 桌面端完全一致的 Fork 版本号（如 `v0.17.519`）。
- 后续每次发布新 `fork-v*` 版本，直接在 Paseo 应用的「Host 设置 → 更新 Daemon」点击 **「更新」** 即可自动从 `Laokashouji/paseo` 下载预编译包、校验 SHA-256、原子切换 `current` 软链并原地重启 Worker（保留运行中终端）。
- 常用参数：
  - 仅安装并存命令 `~/.local/bin/paseo-fork`（不动 `~/.local/bin/paseo`）：`--no-switch-default`
  - 离线或发版前测试本地打包产物：`./scripts/fork/install-release-cli.sh --from-tarball <tar.gz> --switch-default`
  - 随时切回官方 npm 安装版：`./scripts/fork/install-release-cli.sh --restore-official && systemctl --user restart paseo-daemon.service`

### 方式 B：本地源码目录直连构建（适合未发版的服务端快速联调）

如果改动尚未发 `fork-v*` Release、希望直接从当前源码目录编译联调：

```bash
# 仅构建并安装并存命令 ~/.local/bin/paseo-fork（不影响线上官方 paseo）
./scripts/fork/install-local-cli.sh

# 切换默认 ~/.local/bin/paseo 指向本地源码构建（自动备份原官方路径）
./scripts/fork/install-local-cli.sh --switch-default
systemctl --user restart paseo-daemon.service
```

## 5.5 iPhone 私有 TestFlight 构建、安装与自动同步

在已配置付费 Apple Developer 账号与 App Store Connect API Key（`APPLE_API_KEY`、`APPLE_API_KEY_ID`、`APPLE_API_ISSUER`、`APPLE_TEAM_ID`）的基础上，Fork 发布流水线（`.github/workflows/fork-release.yml`）支持在 `macos-latest` 上**零侵入上游文件、免 EAS 云构建、免手动维护 `.mobileprovision`**，自动构建蓝图蓝图标的原生 iOS App 并推送到你自己的 **TestFlight 内部测试组**（无需 Apple 审核，单个版本有效 90 天，可与官方 App Store 版并存）。

### 步骤 A：一次性在 Apple Developer / App Store Connect 准备

1. **注册个人 Bundle ID（App ID）**：打开 [developer.apple.com/account/resources/identifiers/list](https://developer.apple.com/account/resources/identifiers/list) → 点击 `+` → 选择 `App IDs` → `App` → 填写你的唯一 Bundle ID（推荐 `com.laokashouji.paseo`，不能使用上游的 `sh.paseo`）→ 勾选 **Push Notifications** 能力并保存。
2. **准备 Apple Distribution 证书（`.p12`）**：在 [Certificates](https://developer.apple.com/account/resources/certificates/list) 创建一张 **Apple Distribution** 证书（注意与 macOS 的 `Developer ID Application` 不同），下载双击导入 Mac「钥匙串访问」，在「我的证书」中选中证书与私钥右键导出为 `.p12` 并设置导出密码。
3. **在 App Store Connect 新建 App 占位并开启内部自动分发**：
   - 打开 [appstoreconnect.apple.com](https://appstoreconnect.apple.com) → **App** → `+` → **新建 App**：平台勾选 `iOS`，套装 ID 选择刚创建的 `com.laokashouji.paseo`，SKU 填 `paseo-fork`，名称随意（例如 `Paseo Fork`；不需提交 App Store 审核）。
   - 进入该 App 的 **TestFlight** → **内部测试** → 新建测试组（例如 `Personal`），勾选 **「启用自动分发」** 并把你自己的 Apple ID 加入组内。此后每次新构建处理完毕（约 5～15 分钟）都会自动出现在 iPhone 的 TestFlight 中一键更新。
4. **Provisioning Profile 免手工维护**：CI 会在每次构建时通过 `scripts/fork/ios-asc-api.mjs` 使用你已配置的 App Store Connect API Key 自动查找或重建最新的 `IOS_APP_STORE` Provisioning Profile（自动对齐 `aps-environment` 权限、自动防重传 `CFBundleVersion` 撞号），无需手动下载或每年续期 `.mobileprovision`。

### 步骤 B：上传 iOS TestFlight Secrets

```bash
./scripts/fork/setup-apple-secrets.sh \
  --ios-p12 /path/to/AppleDistribution.p12 \
  --ios-bundle-id com.laokashouji.paseo
```

检查配置状态：

```bash
./scripts/fork/setup-apple-secrets.sh --check
```

| 类别             | Secret / Variable 名称                                                      | 说明                                                                                                                                                                |
| ---------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 必填             | `IOS_DIST_CERTIFICATE`                                                      | Apple Distribution `.p12` 单行 base64                                                                                                                               |
| 必填             | `IOS_DIST_CERTIFICATE_PASSWORD`                                             | `.p12` 导出密码                                                                                                                                                     |
| 必填             | `IOS_BUNDLE_ID`                                                             | 个人 iOS Bundle ID（如 `com.laokashouji.paseo`，支持 Secret 或 Repository Variable）                                                                                |
| 复用已有         | `APPLE_TEAM_ID` / `APPLE_API_KEY` / `APPLE_API_KEY_ID` / `APPLE_API_ISSUER` | 复用第 2 节已配好的 Team ID 与 App Store Connect API Key                                                                                                            |
| 可选             | `IOS_APP_NAME` / `IOS_URL_SCHEME`                                           | 桌面显示名（默认 `Paseo Fork`）与 URL Scheme（默认 `paseo-fork`，不与官方版 `paseo://` 冲突）                                                                       |
| 可选             | `IOS_PROVISIONING_PROFILE`                                                  | 手动 `.mobileprovision` base64 兜底；留空则自动通过 ASC API 同步                                                                                                    |
| 可选（原生推送） | `IOS_EXPO_PROJECT_ID` / `IOS_EXPO_OWNER`                                    | 填写个人免费 Expo 账号的 EAS Project ID（并在 Expo 后台上传 APNs `.p8` Push Key）即可启用原生 APNs 推送；留空时自动剥离上游 `getpaseo` 项目 ID，不影响 App 正常使用 |
| 可选             | `IOS_TESTFLIGHT_GROUPS`                                                     | 逗号分隔的 TestFlight 组名（已在 ASC 开启内部自动分发时可留空）                                                                                                     |

### 步骤 C：首次补发与后续自动三端齐发

- **立即对已有版本补发一次 iOS TestFlight（不重复打 macOS / Daemon、不动 GitHub Release）**：

```bash
gh workflow run fork-release.yml \
  --repo Laokashouji/paseo \
  --ref fork \
  -f tag=fork-v0.17.531 \
  -f checkout_ref=fork \
  -f ios_only=true
```

> 若目标 `tag` 本身已包含最新 `fork-infra` 脚本，可省略 `-f checkout_ref=fork`；补发早于 iOS 流水线合入的老 tag 时需传入 `-f checkout_ref=fork`。

- **后续所有发版**：当 iOS Secrets 配置齐全后，执行 `./scripts/fork/release.sh --push` 时，`build-ios` 会与 `build-macos`、`build-daemon` 并行执行，自动生成 1024×1024 无透明通道蓝图蓝图标、签名验包、上传 TestFlight 并同步 `FORK_CHANGELOG.md` 中文更新日志；若尚未配置 iOS Secrets，`build-ios` 自动温和跳过，绝不影响 macOS 与 Linux Daemon 发布。

## 6. 飞书工程文档与同步维护规范

面向人阅读的工程全貌、能力对比、架构图与实机界面说明沉淀在飞书个人知识库（`my_library`，空间 ID `7643648852146343133`）→ `AI / 工具 / Paseo`（父节点 `VMKSwgYGFiqAgNkmjLscW2JQnMc`）下。仓库内文档（`FORK.md`、`CLAUDE.local.md`、`FORK_CHANGELOG.md`）负责面向开发与 AI 的硬规则、精确命令与发版公告；飞书文档负责动机、能力体验、架构图与演进脉络，两者不互相大段拷贝。

### 文档与分支映射表（SSOT）

| 类别     | 飞书文档                                                                                                                                       | 绑定分支 / 目录                                                                        | Wiki `node_token`             | `doc_id`                      |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------- | ----------------------------- |
| 主文档   | [Paseo Fork — 工程总览](https://bytedance.larkoffice.com/wiki/Nq50wJhwkiRz2gkpNbDcwrjunnb)                                                     | 全局（`fork`）                                                                         | `Nq50wJhwkiRz2gkpNbDcwrjunnb` | `Y5wsdWF18olzKzxEonVcv1qsnXg` |
| 速览 A0  | [【速览】Paseo Fork 新增与修改能力汇总（实机红框图解）](https://bytedance.larkoffice.com/wiki/RDt9wdTcEiAFuZk6jCfc6VRhnNg)                     | 新人速览（全量 `fork` 能力）                                                           | `RDt9wdTcEiAFuZk6jCfc6VRhnNg` | `U3FidWxwFoIK5Rxim9pcUTaVndd` |
| 能力 A2  | [【能力】原生无损分叉与分支管理](https://bytedance.larkoffice.com/wiki/BOsFwD4vFiRThrkqDJfcI7WPnib)                                            | `feat/native-fork-and-branches`                                                        | `BOsFwD4vFiRThrkqDJfcI7WPnib` | `Ah7Kdn8tQobNzLxxXXmcMDuFnUc` |
| 能力 A3  | [【能力】原生 `/btw` 旁路提问](https://bytedance.larkoffice.com/wiki/H2TBwgRevixWU0kN1O4ckgERnpd)                                              | `feat/native-btw-side-question`                                                        | `H2TBwgRevixWU0kN1O4ckgERnpd` | `Symyd2lpDo0Z1Hx2n6xcoC85nAb` |
| 能力 A4  | [【能力】插件扩展底座增强](https://bytedance.larkoffice.com/wiki/AfVfwyvXbi9YTakQlijcuZ8anbd)                                                  | `addComposerActionItem`、上游 `buildForkContext`                                       | `AfVfwyvXbi9YTakQlijcuZ8anbd` | `MkT8dxyLxoLbuzxiivXcLOSMnIc` |
| 能力 A5  | [【能力】一键对话归档（Session Archive）](https://bytedance.larkoffice.com/wiki/MGm8wtnd5is5SqkAt7bcci5Jntd)                                   | `feat/session-archive`                                                                 | `MGm8wtnd5is5SqkAt7bcci5Jntd` | `LQd3dhXgvoqdQIxGEVZcc40tnxh` |
| 能力 A6  | [【能力】输入框 Markdown 实时语法样式与用户消息渲染](https://bytedance.larkoffice.com/wiki/XTqSwA5vXiswJ3kMTwTcsq3qnIe)                        | `feat/composer-markdown`                                                               | `XTqSwA5vXiswJ3kMTwTcsq3qnIe` | `D7NvdEldbolDPCxn3h2cZ15anPf` |
| 能力 A7  | [【能力】双源更新公告（Fork + 上游混排）与发版联动](https://bytedance.larkoffice.com/wiki/EpHzwpv9EiI29tkVjmOcTYiAn4g)                         | `feat/fork-changelog`、`FORK_CHANGELOG.md`                                             | `EpHzwpv9EiI29tkVjmOcTYiAn4g` | `XAm3dHuHhoDJKZx3HMGcTW29n3b` |
| 能力 A8  | [【能力】原生主对话（Main Chat）](https://bytedance.larkoffice.com/wiki/CKnOwMZ4Ai9cGOkAFH0cOoIXnnh)                                           | 已摘除并归档于 `origin/archive/fork-with-persona-and-main-chat`                        | `CKnOwMZ4Ai9cGOkAFH0cOoIXnnh` | `OSZTdPGEDo8bLBx1xS3cUjZNnsf` |
| 能力 A9  | [【能力】侧边栏导航区高度调节与溢出二级菜单](https://bytedance.larkoffice.com/wiki/VD1Nw6iMoiehUUkC316cZzyDnYc)                                | `feat/sidebar-nav-overflow`                                                            | `VD1Nw6iMoiehUUkC316cZzyDnYc` | `XtTRdcdoXoY4JPxw8xIcYlN0nyb` |
| 能力 A10 | [对话交互式声明式卡片（汇总于主文档差异全景表）](https://bytedance.larkoffice.com/wiki/Nq50wJhwkiRz2gkpNbDcwrjunnb)                            | `feat/interactive-cards`                                                               | `Nq50wJhwkiRz2gkpNbDcwrjunnb` | `Y5wsdWF18olzKzxEonVcv1qsnXg` |
| 能力 A11 | [【能力】侧边栏双行元信息与可配置对话框 StatusLine](https://bytedance.larkoffice.com/wiki/HSnKw3iviiCTj6kF2LCczvq2nsf)                         | `feat/sidebar-two-line-and-statusline`                                                 | `HSnKw3iviiCTj6kF2LCczvq2nsf` | `Rohldzm19omG09x8gIjci4mMnQh` |
| 能力 A12 | [【能力】Antigravity 深度适配：Swarm 看板、Artifact 审阅、子会话与原生分叉](https://bytedance.larkoffice.com/wiki/Bu3DwUzvoiK0IZkZ6zSclUd6nib) | `feat/antigravity-enhancements`                                                        | `Bu3DwUzvoiK0IZkZ6zSclUd6nib` | `PKR9dcUxtob0sVxkBOMcmr4enNe` |
| 能力 A13 | [【能力】侧边栏按标签分组](https://bytedance.larkoffice.com/wiki/RfZtwVpDAiqFH8kaFQTc6l2snOg)                                                  | `feat/sidebar-label-groups`                                                            | `RfZtwVpDAiqFH8kaFQTc6l2snOg` | `YNriduTHqoUqJdxeGJ2ch5ConHh` |
| 能力 A14 | [【能力】单对话底部常驻决策卡（Decision Board）](https://bytedance.larkoffice.com/wiki/MFTIwtJCGiyV9WkI9pVcU6qAncd)                            | `feat/decision-board`                                                                  | `MFTIwtJCGiyV9WkI9pVcU6qAncd` | `F1XVdbSAYoaPNgxkwNwc8mwvnwO` |
| 工程 B1  | [【工程】Fork 架构与上游同步机制](https://bytedance.larkoffice.com/wiki/DlKSwCe61iiBtGkI2ygcdpg9nJg)                                           | `fork-infra`、`FORK.md`                                                                | `DlKSwCe61iiBtGkI2ygcdpg9nJg` | `O6IIdIOBEoDCwzxE1cvceaXZnuy` |
| 指南 B2  | [【指南】多端安装、使用与自动更新](https://bytedance.larkoffice.com/wiki/PCvMwImbPiyni9k5cWkc1I1Lnre)                                          | `scripts/fork/*`、`.github/workflows/fork-release.yml`、`feat/fork-daemon-self-update` | `PCvMwImbPiyni9k5cWkc1I1Lnre` | `GBnAduH1lonWvVxZYDhcBdUknTg` |
| 演进 B3  | [【演进】版本记录、路线图与文档维护规范](https://bytedance.larkoffice.com/wiki/SnOUwoR0miYuYVkt5ENcPU3Ynnd)                                    | `fork-v*` 标签、`FORK_CHANGELOG.md`、路线图                                            | `SnOUwoR0miYuYVkt5ENcPU3Ynnd` | `VL42dzHpAor2OyxY4rdcd2cInwx` |

### AI 同步维护规范（新增 / 修改 / 删除）

> **执行时机**：仅在未合入的 `feat/*` 分支开发调试时，不提前建正式能力子文档（可按需记入 B3 路线图）。一旦将新特性合入 `fork`、修改已合入能力/工程脚本、发布 `fork-v*` 或从 `fork` 移除/摘除特性，除非用户明确限定“仅改代码不动文档”，否则应作为收尾动作同步维护对应飞书文档，并在答复中写明同步结果。

1. **什么时候需要新增文档**
   - 当新的独立 `feat/*` 特性分支合入 `fork`（且不属于已有能力子文档的小增量）时，在主文档节点 `Nq50wJhwkiRz2gkpNbDcwrjunnb` 下通过 `lark-cli docs +create --as user --doc-format xml --parent-token Nq50wJhwkiRz2gkpNbDcwrjunnb --content @<draft.xml>` 新建 `【能力】...` 子文档。
   - 同步在 **主文档差异全景表**、**B3 文档映射表** 以及本节 **映射表** 补齐新文档链接、`node_token` 与 `doc_id`（若同时合入 `fork-infra`，一并推进 `fork`）。
2. **什么时候需要修改文档**
   - 改动已有能力的交互界面、状态机、Provider 支持范围、配置项或 Fork 工程脚本时，按映射表找到对应 `doc_id`，局部更新受影响章节；界面交互或核心架构有可见变化时，同步重截脱敏 2× 实机图或更新画板。
   - 发布 `fork-v*` 新版或执行 `sync.sh` 升级上游基线版本时，在 B3「已发布版本演进」追加版本行，并更新主文档与受影响子文档顶部的同步基线和日期。
   - **增量编辑红线**：更新已有飞书文档必须先 `lark-cli docs +fetch --as user --doc <doc_id> --detail with-ids` 定位目标 block，再执行局部 `block_replace` / `block_insert_after` / `block_delete`；**禁止全文 `overwrite`**，以免丢失评论上下文、内嵌图或画板排版。
3. **什么时候需要删除或归档文档**
   - 当某个特性从 `fork` 彻底移除，或已被上游 `getpaseo/paseo` 吸收并从 `fork` 父集摘除时，先向用户确认删除还是保留归档（删除属于不可逆 `high-risk-write`，未经确认不得执行）：
     - 确认删除：执行 `lark-cli wiki +node-delete --node-token <node_token> --obj-type wiki --as user --yes` 删除对应子文档；
     - 确认保留归档：将子文档顶部状态改为「已回馈上游并从 fork 摘除」并注明对应上游版本/PR。
   - 同步清理或更新 **主文档差异全景表**、**B3 映射表与演进记录** 以及本节 **映射表**（若整体架构图或分支拓扑图受影响，同步更新对应画板）。
4. **内容风格与验收底线**
   - **视觉优先、精炼克制**：优先用结构清晰、重点明确的飞书原生可编辑画板（`<whiteboard type="svg">`）和脱敏实机界面截图配少数说明文字，避免大段纯文字堆砌或粘贴大段源码。
   - **写后必验**：所有飞书写操作显式使用 `--as user`；写完必须用 `lark-cli docs +fetch --as user --doc <doc_id>` 回读确认内容和链接未降级；新增或改动画板必须执行 `lark-cli whiteboard +export --whiteboard-token <token> --output-type preview` 导出预览图并肉眼核验无文字截断或重叠。

## 7. Fork 差异可视化展示页（`protolambda/forkdiff` + GitHub Pages）

仓库根目录的 `fork.yaml` 将所有相对上游 `getpaseo/paseo` 的改动按功能模块分组并附中文说明，配合 `.github/workflows/fork-diff-pages.yml` 在每次推送 `fork` 分支时自动生成交互式静态差异站并发布至 GitHub Pages（`https://laokashouji.github.io/paseo/`）。

- **自动基线对齐**：构建脚本 `scripts/fork/forkdiff.mjs` 自动计算 `git merge-base upstream/main HEAD` 并写入临时解析配置，页面只展示 Fork 净改动，不会把上游新提交误算作删除行。
- **本地核查与生成**：

```bash
# 仅校验 fork.yaml 覆盖率（零外部依赖，不需要安装 Go）
./scripts/fork/build-forkdiff.sh --check-coverage --strict-coverage

# 本地生成静态展示页到 .dev/forkdiff/index.html（需本机安装 Go 或 forkdiff）
./scripts/fork/build-forkdiff.sh
open .dev/forkdiff/index.html
```

> 新增或重构 Fork 特性目录后，同步更新 `fork.yaml` 中对应模块的 `globs`，即可避免改动落入 `Other changes`。
