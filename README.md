# template

GitHub Actions 可复用 workflow 模板库。业务仓库通过 `workflow_call` 引用本仓库中的 workflow 文件。

## Workflows

| 文件 | 说明 |
|------|------|
| `java.yml` | Java 应用构建与 Docker 镜像；通过 `java_version` 选择 JDK，main 构建成功后在关联 PR 评论镜像信息 |
| `java-lib.yml` | Java 库构建与部署 |
| `js.yml` | 前端构建与 Docker 镜像；**main 构建成功后**追加 `changelog.md` |
| `publish-release.yml` | 构建后在关联 PR 评论 Docker 镜像 tag（由 java/js/docker 等调用；不再写 changelog.md） |
| `actions/validate-pr` | 一次校验 PR 标题（`type(scope): subject`）+ 非空 `## Changelog`；Ruleset 勾 **`PR Check`** |
| **`unit-tests.yml`** | **PR 单测**（可复用）：`language=java\|js\|go`；只应由 PR→main caller 调用 |
| `actions/java-unit-test` | Java 单测 + JaCoCo |
| `actions/js-unit-test` | JS 单测（pnpm/npm/yarn） |
| `actions/go-unit-test` | Go 单测（`go test ./...`） |
| `actions/java-spotbugs` | SpotBugs（可选；默认不挂在 unit-tests 上） |
| `actions/resolve-docker-image` | 解析 registry / 镜像名 / tag |
| `actions/docker-build-prep` | 登录 registry、timestamp、metadata、QEMU/Buildx |
| `actions/docker-build-push` | 标准 build-push（registry 多阶段缓存 + inline cache） |
| `actions/build-job-summary` | 构建 Job Summary |
| `actions/fix-workspace-permissions` | self-hosted container chown workspace |
| `docker.yml` | Docker 镜像构建；**main 构建成功后**追加 `changelog.md` |
| `npm-publish.yml` | npm 包发布（pnpm monorepo，GitHub Packages） |
| `cpp.yml` | C++ 构建与 Docker 镜像；**main 构建成功后**追加 `changelog.md` |
| `artifact-zip.yml` | 产物打包 |
| `auto-sync-features.yml` | 多 feature 分支合并到 dev（可配置 pattern、重建 dev） |
| `auto-sync-gray.yml` | main + gray-* 分别合并到 gray 和 dev，无灰度分支则跳过 |
| **`anxiaolong-scan.yml`** | **安小龙 AI 代码审计（打包源码 → 上传 → 轮询 → 下载结果 artifact）** |
| **`claude-pr-review.yml`** | **PR Code Review（Claude，/review 触发，预先生成 diff 文件）** |
| **`claude-feature-doc-review.yml`** | **Feature 设计文档审查（Claude，feature-* push 且 `dev-doc/docs` 变更时自动审核需求/技术方案）** |
| **`api-auto-test.yml`** | **Python/pytest API 自动化测试**（可复用）：装依赖 → 注入 `.env`/mTLS 证书 → 跑测 → **Job Summary** + JUnit artifact |

## 构建环境与包仓库

Java / JS workflow 直接在 Ubuntu runner 上运行，通过官方 `actions/setup-java`（Temurin 11/17/25）和 `actions/setup-node`（默认 Node 24）安装运行时。runner 需提供 Maven、Docker 和 Python 3；GitHub-hosted Ubuntu 与当前 Ubuntu runner 可满足此要求。纯 Docker 构建无需 Java 容器；C++ 使用官方 `gcc:14-bookworm`，单独安装 Docker 客户端。

不再依赖私有开发镜像、`init_env.sh` 或镜像内置的私服账号。Maven 仅缓存依赖仓库；Node 仅缓存下载内容，不缓存认证配置。

### Maven 发布与下载

- `java-lib*.yml` 发布到 `https://maven.pkg.github.com/<调用方仓库 owner>/<repo>`，server id 固定为 `github`。
- 应用 POM 的 `<repositories>` 指向实际的平台包仓库。GitHub Packages 不代理 Maven Central；第三方依赖仍从 Central 下载。
- 当前仓库发布默认使用 `github.token`，caller 需 `contents: read` 和 `packages: write`。
- 跨仓库下载传入 `MAVEN_AUTH_TOKEN`（具有源包读取权限的 classic PAT，例如现有 `GH_TOKEN`）；`MAVEN_USERNAME` 为该 token 所属用户，未设置时回退 `github.actor`。两者必须匹配；组织 SSO 需授权该 token。
- 单测模板同样接受这两个 secret。没有源包权限的 token 无法通过添加 `packages: read` 获得其他私有仓库的访问权限。
- 本机使用 [examples/maven-settings.xml](examples/maven-settings.xml)，设置 `MAVEN_USERNAME` / `MAVEN_AUTH_TOKEN` 后通过 `mvn -s <该文件> ...` 构建。旧 settings 若有 `mirrorOf=*`，须移除或排除 `github`，否则请求仍会被导向旧源。

### 首次迁移顺序

1. 发布 template 的 `ghcr` 分支。
2. 更新 foundation-platform 并运行其 `yudao-server.yml`，将当前版本的父 POM、BOM、框架及 API 发布到 GitHub Packages；`maven.deploy.skip` 仍控制不发布的应用模块。
3. 发布 foundation 的 npm 包（包括新的 `@vbiz-forge/openapi-doc@1.1.3`）。
4. 在 vpay/vcard 配置能读取 foundation 包的 `GH_TOKEN` 和对应的 `MAVEN_USERNAME`，再更新消费端并运行构建。

迁移不会自动复制旧私服历史版本。消费端仍使用 POM 中的既有版本号；没有提前发布到新源的版本会构建失败。OpenAPI 消费端通过 npm alias 保留 `@foundation/openapi-doc` 的导入路径，固定引用新的 GitHub 包。旧源的锁文件已移除，首次发布后可在消费端执行 `npm install` 生成新锁文件。

## Self-hosted runner（container job 权限）

### Docker 镜像仓库

打镜像 workflow（`java` / `java-17` / `js` / `docker` / `cpp`）通过 composite **`actions/resolve-docker-image`** 解析镜像地址，**优先读 runner 环境变量**（`actions-runner/.env`），未设置则用 GHCR 默认：

| 变量 | 默认 | 说明 |
|------|------|------|
| `REGISTRY` | `ghcr.io` | 镜像仓库 host |
| `IMAGE_NAMESPACE` | `<repository_owner>` | registry 与镜像名之间的路径，如 `iot-daci` 或 `team-gs` |
| `IMAGE_TAG` | 当前 git 分支名 | 主 tag（push + cache-from） |
| `CACHE_TAG_FALLBACK` | `main` | cache-from 备用 tag |
| `DOCKER_USERNAME` | — | 非 GHCR 时登录用户名（写 `.env`） |
| `DOCKER_PASSWORD` | — | 非 GHCR 时登录密码（写 `.env`） |

默认完整镜像名：

```text
ghcr.io/<repository_owner>/<docker_image>:<IMAGE_TAG>
```

示例（切回阿里云 ACR + 固定 main tag）：

```bash
REGISTRY=registry.cn-hangzhou.aliyuncs.com
IMAGE_NAMESPACE=team-gs
IMAGE_TAG=main
DOCKER_USERNAME=your-acr-user
DOCKER_PASSWORD=your-acr-pass
```

- `REGISTRY=ghcr.io` 时：登录用 `GH_TOKEN`（需 `write:packages` + `contents`）
- 其他 registry：登录用 runner `.env` 里的 `DOCKER_USERNAME` / `DOCKER_PASSWORD`
- **caller job** 须声明 `permissions: packages: write`（否则 reusable workflow 校验失败）（GHCR 推送需要）

### Docker Buildx 缓存

共享 `docker-build-push` 同时导出 inline cache 和 registry `mode=max` 缓存，后者保留多阶段构建的中间层。读取顺序为当前分支 `buildcache-<tag>`、备用分支 `buildcache-main`，再读取旧镜像上的 inline cache，升级期间可复用已有缓存。PR 仅读取缓存；普通构建更新自己的缓存 tag。缓存导出失败不影响已构建镜像的发布。

### 各 CI 缓存覆盖

| CI | 缓存内容与失效依据 |
| --- | --- |
| Java 11/17/25 应用、库发布、单测、SpotBugs | 共享 `java-maven` Action 按缓存版本、OS、架构、JDK、settings.xml 和项目 Maven 文件生成键，保留 SNAPSHOT 更新策略 |
| JS 构建、npm 发布 | 在安装 pnpm 前恢复 npm 下载缓存和固定 pnpm store；按 OS、架构、Node/pnpm 版本、manifest/lockfile 定位，锁文件变更可回退到同工具版本的缓存 |
| JS 单测 | 缓存 npm、pnpm store、Corepack 包管理器下载及 Yarn 缓存；安装和测试仍正常执行 |
| Docker（Java/JS/C++/纯 Docker 共用） | 当前分支及备用分支的 registry 多阶段缓存，加已有 inline cache |
| C++ | `/cache` 与 ccache；按 GCC 版本、OS/架构、镜像名和提交生成新键，恢复最近一次同工具链缓存；编译器内容参与 ccache 校验 |
| Go 单测 | `setup-go` 缓存模块下载和构建结果，依赖指纹为工程 `go.sum` |
| Python API 测试 | `setup-python` 缓存 pip 下载，依赖指纹为指定 requirements 文件 |
| 文档审查 CLI | npm 下载缓存按实际 CLI 版本和 Node 22、OS/架构更新；没有文档改动时跳过安装与缓存步骤 |
| PR 校验、评论、分支同步、ZIP 打包 | 没有需要跨运行复用的依赖安装阶段，直接执行 |

Java 构建通过 `-s` 指定公共 settings.xml，正式版依赖优先查询 Central，GitHub Packages 地址沿用项目 POM。仅缓存 `RUNNER_TEMP/maven-repository`，认证信息通过环境变量读取。首次切换到 `maven-v2` 时冷启动，旧缓存自然过期。变更公共 settings.xml 会自动隔离缓存。如需强制重建，同步修改 java-maven 中 key 和 restore-keys 的版本前缀。

缓存命中后仍执行依赖安装校验和构建，不缓存认证文件或用旧 `dist`/`target` 代替当前源码构建。首次运行通常为冷缓存；实际命中率和耗时在 Actions 的 cache 日志及 C++ 的 `Compiler cache statistics` 步骤查看。

带 `container:` 的 job 在容器内以 root 写 workspace；self-hosted 的 `_work` 目录会跨 job 保留，下次 checkout 可能出现 `Permission denied`。

仍使用容器的 C++ workflow 在 job 末尾有 **Fix workspace permissions**（仅 `runner.environment == 'self-hosted'` 时执行），将 `$GITHUB_WORKSPACE` chown 回 runner 用户。GitHub-hosted runner 跳过此步。

**每台 self-hosted runner** 在 `actions-runner/.env` 追加（UID/GID 用该机器上 runner 服务用户的实际值）：

```bash
RUNNER_UID=1001   # id -u <runner-user>
RUNNER_GID=1001   # id -g <runner-user>

# 可选：覆盖 Docker 仓库与 tag（见上表）
# REGISTRY=ghcr.io
# IMAGE_NAMESPACE=iot-daci
# IMAGE_TAG=main
```

改 `.env` 后重启 runner 服务。若未配置，job 会打 warning 并跳过 chown。

已卡住时一次性清理（在 runner 主机上）：

```bash
sudo chown -R <runner-user>:<runner-user> /home/<runner-user>/actions-runner/_work
```

## Build 后镜像通知（main）

`java.yml` / `js.yml` / `docker.yml` / `cpp.yml` 在 **build 成功、当前分支为 `main`，且 `generate_changelog` 为 true（默认；兼容旧参数名）** 时，会调用 `publish-release.yml`：

1. 用 merge commit / SHA 查找关联已合并 PR  
2. 在该 PR 下发表（或更新）一条 **sticky 评论**，写明完整镜像名 / tag / `docker pull`  
3. 同时写入 Actions **Job Summary**（无关联 PR 时至少还有 Summary）

**不再**往仓库 `changelog.md` 自动 commit。

同一 PR 多服务构建：每个服务一条评论（marker `djn-image-bot:<service>`），重跑会更新对应评论。

不需要通知时传入 `generate_changelog: false`。

**其它 CI 提交说明**（与 Conventional Commits 对齐）：

| 来源 | 提交首行 |
|------|----------|
| `auto-sync-features.yml` 合并 | `Auto-merge: <branch> → <target>`（hook 已放行） |
| 人工解决 auto-sync 冲突（文档示例） | `chore(merge): resolve conflicts with feature-xxx` |

业务仓若 **强制 squash 合 main**：PR 标题写成 `type(scope): subject`，启用 `examples/validate-pr-caller.yml`；Settings 里 Squash 默认 message 选 **Pull request title**。

评论示例：

```markdown
### Docker image · `com.lz.vcard.admin-portal`

| | |
|---|---|
| **Image** | `ghcr.io/iot-daci/com.lz.vcard.admin-portal:20260720102407` |
| **Tag** | `20260720102407` |

docker pull ghcr.io/iot-daci/com.lz.vcard.admin-portal:20260720102407
```

打 Docker 镜像的模板在默认开启通知时**必须**传入 `GH_TOKEN`（推包 + 评 PR）。

在业务仓的调用工作流中添加 `workflow_dispatch`，即可从 Actions → Run workflow 手动构建。手动运行不受 `push` 过滤条件限制，发布任务需同步维护 `if` 中允许的分支和标签。

```yaml
on:
  workflow_dispatch:
  push:
    branches: [main, dev, gray]
    tags: ['v*']
    paths: ['server/**']

jobs:
  build:
    if: >-
      github.event_name != 'workflow_dispatch' ||
      github.ref == 'refs/heads/main' ||
      github.ref == 'refs/heads/dev' ||
      github.ref == 'refs/heads/gray' ||
      (startsWith(github.ref, 'refs/tags/v') && !contains(github.ref_name, '/'))
    permissions:
      contents: read
      packages: write
      pull-requests: write
    uses: iot-daci/template/.github/workflows/java.yml@ghcr
    with:
      java_version: '17'
      workdir: server
      docker_context: server/vpay-starter
      docker_image: com.lz.vpay.server
      # generate_changelog: false  # 可选，关闭 PR 镜像评论
    secrets:
      GH_TOKEN: ${{ secrets.GH_TOKEN }}
```

PR 使用业务仓 `.github/pull_request_template.md`（示例：[examples/pull_request_template.md](examples/pull_request_template.md)），保留非空 `## Changelog`（给人读的发布说明；镜像看 PR 评论）。

硬约束：业务仓接入 [examples/validate-pr-caller.yml](examples/validate-pr-caller.yml)（本地 job + `actions/validate-pr`），Ruleset 勾 **`PR Check`**（与 `Code Quality Gate` 并列）。校验 PR 标题（Conventional Commits）与非空 `## Changelog`；缺段落、空内容或仍是模板占位 `-` 时检查失败。

## Unit Tests Gate（PR → main）

与 **编译打包模板分开**：单测只在「要合进 main 的 PR」上跑，不挂在 feature push / 每次 commit 的打包流水线。

```
PR → main
 └─ Unit Tests
      ├─ Detect changes（按路径 → java / js / go）
      ├─ 有变更则调 unit-tests.yml（language=…）
      └─ Code Quality Gate  ✅ Ruleset 只勾这一项（名称保持兼容）
```

| PR 改动 | Gate |
|---------|------|
| 改了对应语言路径 | 跑该语言单测 |
| 未改相关路径 | 对应 job skip，Gate pass |
| draft | 整条跳过 |

**约定**

1. **不要**用 `on.pull_request.paths` 过滤（否则未改时 Gate 不出现）。始终触发，用 `changes` 判断。
2. Ruleset 只勾 **`Code Quality Gate`**，不要勾各语言子 job。
3. 不要把 `unit-tests.yml` 接到 java.yml/js.yml 等打包 workflow。

```yaml
jobs:
  test-java:
    uses: iot-daci/template/.github/workflows/unit-tests.yml@ghcr
    with:
      language: java
      workdir: server   # 或 yudao-cloud
      # modules: -pl xxx -am
  # test-js / test-go 同理
```

示例 caller：[examples/unit-tests-caller.yml](examples/unit-tests-caller.yml)。

## Auto Sync Features → Dev

将多个 `feature-*` 分支（及可选的 `main`）自动 merge 到 `dev`。冲突时停止后续合并，并 push 冲突前已成功 merge 的部分。

### 业务仓库接入

1. 仓库 Secret 配置 **`GH_TOKEN`**（PAT 或 GitHub App token，需 repo 写权限）
2. 复制 [examples/auto-sync-features-caller.yml](examples/auto-sync-features-caller.yml) 到业务仓 `.github/workflows/`

checkout / push 走 `GH_TOKEN`，**caller 不需要** `permissions: contents: write`（默认 `contents: read` 即可）：

```yaml
jobs:
  sync-dev:
    uses: YOUR_ORG/template/.github/workflows/auto-sync-features.yml@ghcr
    secrets:
      GH_TOKEN: ${{ secrets.GH_TOKEN }}
    with:
      branch_pattern: feature-*
      include_main: true
      force_recreate_dev: false   # 删远程 dev 后重建时设为 true
```

| input | 默认 | 说明 |
|-------|------|------|
| `branch_pattern` | `feature-*` | 要合并的远程分支 glob（不含 `origin/`） |
| `include_main` | `true` | 每次 sync 是否 merge `base_branch` |
| `base_branch` | `main` | 创建/重建 dev 时的基线分支 |
| `target_branch` | `dev` | 集成分支 |
| `force_recreate_dev` | `false` | 从 `base_branch` 重建 dev 后再 merge（配合删远程 dev） |

| secret | 必填 | 说明 |
|--------|------|------|
| `GH_TOKEN` | 是 | PAT 或 GitHub App token，需 `contents: write` |

## 灰度分支自动同步

复制 [examples/auto-sync-gray-caller.yml](examples/auto-sync-gray-caller.yml) 到业务仓
`.github/workflows/auto-sync-gray.yml`，配置 `GH_TOKEN`，引用
`iot-daci/template/.github/workflows/auto-sync-gray.yml@ghcr`。

`main` 或 `gray-*` push 时，共享模板将 `main` 和所有 `gray-*` 分别合并到 `gray`、`dev`。
无 `gray-*` 时两个目标都跳过；一个目标冲突不影响另一个目标。
模板复用 `auto-sync-features.yml` 的合并与冲突处理，按目标分支加锁，避免与 feature → dev 同时推送。
原 feature 工作流继续负责 `main` + `feature-*` → `dev`。

接入前先将两个共享工作流发布到模板仓的 `ghcr` 分支。

## Claude PR Review

统一使用 `claude-pr-review.yml`。在 PR Conversation 新发 `/review` 评论，由具有仓库写权限的成员触发。
仅支持打开的同仓 PR，代码审查只维护这一份公共 workflow。

### 执行方式

1. 鉴权并固定 head/base SHA，checkout 固定 head；按 merge-base → head 生成 diff。
2. 按目录模块分批，每批最多约 40 KB（JSON 编码后），最多 8 批；大文件进一步切成片段。
3. Claude 逐批审查，可定向阅读完整方法、调用方、接口、事务边界与测试，随后做跨模块复核。
4. 只读模型任务将 JSON 报告写入临时目录；独立发布任务校验 manifest 哈希、报告格式与覆盖清单。
5. 发布前再次检查 head/base 与 PR 状态；过期结果跳过。总结维护一条机器人评论，可选最多 8 条 Important 行内评论。

`REVIEW.md` 和 `CLAUDE.md` 来自固定 base，PR 新增规则不作为权威。
模型工具仅用于读取上下文和写报告，不执行 PR 代码或测试；bare 模式及 settings 禁用项目 hooks。
覆盖范围由模型自报和脚本对照清单校验，不能保证模型审查质量，也不能替代测试。

每个问题须带触发条件、实际影响、代码依据和位置；只报本次变更引入的问题。
任何片段超预算、报告缺失/无效、跨模块复核未完成或模型任务失败，均标为审查未完成，发布部分结果并使发布任务失败。
不得把“未完成”写成“无阻塞项”。仅完整审查且零 Important 时显示“在已审查范围未发现 Important”。
二进制和无文本 diff 文件列为未覆盖。完整 manifest 和报告保留为 Actions artifact 7 天。

行内评论绑定固定 head SHA，仅在新增行位置发布，其他位置的问题保留在总结中。
重复 /review 更新总结；已发布行内 review 保留历史。GitHub API 无原子条件写入，最后检查与发布之间仍有短暂竞态窗口。

### 业务仓库接入

配置 `ANTHROPIC_API_KEY`，可选代理 `ANTHROPIC_BASE_URL`；在目标 base 分支放置 `REVIEW.md`。
复制 [examples/pr-commands-caller.yml](examples/pr-commands-caller.yml) 到业务仓默认分支的 `.github/workflows/pr-commands.yml`，修改 template 仓路径。
同一入口按 `/review`、`/summary` 分别调用审查与改动总结模板；普通评论的两个 job 均跳过。
迁移时在同一个提交中删除 `pr-claude-review-on-comment.yml` 和 `pr-changelog-on-comment.yml`，避免重复触发。
入口不设置全局并发取消，各模板按命令类型与 PR 分组，因此两种指令不会互相取消。
调用权限为 actions:read、contents:read、pull-requests:write、issues:write、id-token:write。
模型 job 显式使用只读 GITHUB_TOKEN；发布 job 单独持有评论写权限。
`track_progress` 仅为兼容旧调用而保留；进度在 Actions 展示，不提前写 PR 评论。

迁移时先将业务仓默认分支的调用切换到 `claude-pr-review.yml`，再发布删除旧入口的 template ghcr 版本，避免旧调用引用不存在的文件。
新版需要 Claude Code 支持 `--bare`、`--tools`、`--setting-sources` 等参数；已在本地 CLI 检查，线上 action/代理仍需首次联调。

本地验证：

```sh
python3 tests/review-prepare.test.py
node --test tests/review-publish.test.cjs tests/review-snapshot.test.cjs
```

## Claude Feature Doc Review

当往 **`feature-*`** 分支 push，且 **`dev-doc/docs`**（需求 PRD + 技术设计）有变更时，自动触发 Claude 审核。有关联 PR 时结论发到 **一条 PR 评论**（每条问题附可点击的 `path:line` 文档链接）；否则发到对应 commit comment。

> 说明：`anthropics/claude-code-action@v1` 不支持 `push` 事件，本模板改为直接调用 Claude Code CLI（headless）。

### 业务仓库接入

1. 安装 [Claude GitHub App](https://github.com/apps/claude)
2. Secret：`ANTHROPIC_API_KEY`（代理场景可加 `ANTHROPIC_BASE_URL`）
3. 项目根目录添加 `DOC_REVIEW.md`（可从本库 [DOC_REVIEW.md](DOC_REVIEW.md) 复制）
4. 复制 [examples/claude-feature-doc-review-caller.yml](examples/claude-feature-doc-review-caller.yml) 到业务仓 `.github/workflows/feature-doc-claude-review.yml`

```yaml
on:
  push:
    branches:
      - 'feature-*'
    paths:
      - 'dev-doc/docs/**'

jobs:
  claude-doc-review:
    permissions:
      contents: write
      pull-requests: write
      issues: write
      id-token: write
    uses: YOUR_ORG/template/.github/workflows/claude-feature-doc-review.yml@ghcr
    secrets:
      ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
    with:
      before_sha: ${{ github.event.before }}
      after_sha: ${{ github.sha }}
      branch: ${{ github.ref_name }}
      docs_path: dev-doc/docs
      model: claude-sonnet-4-6
```

将 `YOUR_ORG/template` 换成实际模板库路径。文档目录若不同，改 caller 的 `paths` 与 `docs_path`。

**权限**：caller 须声明上面 `permissions`（无关联 PR 时用 `contents: write` 发 commit comment），且仓库 Actions 设为 **Read and write**。

| input | 默认 | 说明 |
|-------|------|------|
| `before_sha` | （必填） | `github.event.before` |
| `after_sha` | （必填） | `github.sha` |
| `branch` | （必填） | `github.ref_name` |
| `docs_path` | `dev-doc/docs` | 设计文档目录 |
| `base_branch` | `main` | 新建分支时对比基线 |
| `model` | `claude-sonnet-4-6` | 与 API/代理可用模型一致 |
| `max_turns` | `40` | 对话轮数上限 |
| `require_doc_review_md` | `true` | 是否必须有 `DOC_REVIEW.md` |
| `extra_review_instructions` | 空 | 追加审查说明 |

| secret | 必填 | 说明 |
|--------|------|------|
| `ANTHROPIC_API_KEY` | 是 | API Key |
| `ANTHROPIC_BASE_URL` | 否 | 代理地址 |

### 审查规范

| 文件 | 说明 |
|------|------|
| [DOC_REVIEW.md](DOC_REVIEW.md) | 业务仓根目录，需求/技术方案审查规则（Important / Nit） |

## npm 包发布

使用官方 `setup-node` 和显式安装的 pnpm 发布包；私有 scope 指向 GitHub Packages，公共依赖保持从 npmjs 下载。

### 业务仓库接入

1. 复制 [examples/npm-publish-caller.yml](examples/npm-publish-caller.yml) 到业务仓 `.github/workflows/`
2. 按需修改 `paths`、`workdir`、`package_path`、`publish_command`
3. Secret **`NPM_AUTH_TOKEN`**（必填）：有目标包发布权限的 GitHub token；认证文件由 `setup-node` 生成，凭证通过环境变量注入

```yaml
jobs:
  publish:
    uses: iot-daci/template/.github/workflows/npm-publish.yml@ghcr
    with:
      workdir: admin-portal
      package_path: packages/admin-core
      publish_command: pnpm publish:admin-core
    secrets:
      NPM_AUTH_TOKEN: ${{ secrets.NPM_AUTH_TOKEN }}
```

| input | 默认 | 说明 |
|-------|------|------|
| `workdir` | `.` | monorepo 根目录 |
| `package_path` | （必填） | package 相对路径，用于读 `package.json` 做版本检查 |
| `publish_command` | 空 | 自定义发布命令；空则 `pnpm -C <package_path> publish --no-git-checks` |
| `skip_if_exists` | `true` | 同版本已存在则跳过 |
| `registry_url` | `https://npm.pkg.github.com` | publish / npm view 使用的 registry |
| `npm_scope` | 调用方仓库 owner | 私有包 scope，其他包仍使用 npmjs |
| `node_version` / `pnpm_version` | `24` / `10.32.1` | 官方 Node 版本与 pnpm 版本 |

| secret | 必填 | 说明 |
|--------|------|------|
| `NPM_AUTH_TOKEN` | 是 | 有包发布权限的 GitHub token |

### 可选参数

| input | 默认 | 说明 |
|-------|------|------|
| `pr_number` | （必填） | `/review` 时传 `github.event.issue.number` |
| `model` | `claude-sonnet-4-6` | 与 API/代理可用模型一致 |
| `max_turns` | `50` | 对话轮数上限 |
| `post_inline_comments` | `false` | 固定脚本发布最多 8 条 Important 行内评论，不消耗模型轮数 |
| `track_progress` | `true` | 兼容旧参数；实际进度在 Actions 展示 |
| `require_review_md` | `true` | 是否必须有 `REVIEW.md` |
| `extra_review_instructions` | 空 | 追加审查说明 |

| secret | 必填 | 说明 |
|--------|------|------|
| `ANTHROPIC_API_KEY` | 是 | API Key |
| `ANTHROPIC_BASE_URL` | 否 | 代理地址 |

### 审查规范

| 文件 | 说明 |
|------|------|
| [REVIEW.md](REVIEW.md) | 业务仓根目录，审查规则（Important / Nit） |
| [CLAUDE.md](CLAUDE.md) | 可选，通用编码规范 |

### 常见问题

- **`Reached maximum number of turns`**：查看未覆盖范围，增大 `max_turns` 或拆小 PR；部分审查不能作为通过结论
- **`403` 模型无权限**：在 `with` 中设置你有权限的 `model`
- **评论无响应**：确认打在 PR 主对话且内容为 `/review` 或 `/review …` 开头

## API Auto Test（pytest）

可复用模板：对外部 sandbox/staging 跑 **HTTP API 自动化**（如 vcard-auto-test）。  
**定时（每天一次）写在业务仓 caller**（`schedule` 不能挂在 `workflow_call` 上）。跑完写入 **GitHub Job Summary**（用例总数 / 通过 / 失败 / 跳过 + 失败列表），并上传 JUnit artifact。

### 业务仓库接入

1. 配置 Secrets：
   - **`VCARD_AT_TEST_ENV`**（或自命名）：多行 `KEY=VALUE`，写入工作目录 `.env` 后 `source`（账号、密码、`client_id`/`client_secret`、sign secret、base URL 等）
   - **`VCARD_OPEN_CLIENT_CERT`** / **`VCARD_OPEN_CLIENT_KEY`**（可选）：OpenAPI mTLS PEM 全文
2. 复制 [examples/api-auto-test-caller.yml](examples/api-auto-test-caller.yml) 到业务仓 `.github/workflows/api-auto-test.yml`
3. 按仓库结构调整 `workdir` / `pip_requirements` / `pytest_args`

```yaml
on:
  schedule:
    - cron: "0 1 * * *"   # 每天 UTC 01:00 ≈ 北京 09:00
  workflow_dispatch:

jobs:
  api-test:
    permissions:
      contents: read
    uses: iot-daci/template/.github/workflows/api-auto-test.yml@ghcr
    with:
      workdir: "."
      python_version: "3.11"
      pip_requirements: "requirements.txt"
      pytest_args: '-m "smoke or critical" -v --tb=short'
      summary_title: "VCard API Auto Test"
    secrets:
      TEST_ENV: ${{ secrets.VCARD_AT_TEST_ENV }}
      CLIENT_CERT: ${{ secrets.VCARD_OPEN_CLIENT_CERT }}
      CLIENT_KEY: ${{ secrets.VCARD_OPEN_CLIENT_KEY }}
```

| input | 默认 | 说明 |
|-------|------|------|
| `workdir` | `.` | 测试工程目录 |
| `python_version` | `3.11` | Python 版本 |
| `pip_requirements` | `requirements.txt` | 相对 `workdir` |
| `pytest_args` | `-m "smoke or critical" …` | 不含 `--junitxml`（模板自动加） |
| `junit_path` | `report/junit.xml` | JUnit 输出 |
| `artifact_name` | `api-auto-test-report` | artifact 前缀 |
| `summary_title` | `API Auto Test Summary` | Job Summary 标题 |
| `fail_on_test_failure` | `true` | 失败是否让 job 红 |
| `cert_dir` / `cert_filename` / `key_filename` | `certs` / `client.crt` / `client.key` | 证书落盘路径 |

| secret | 必填 | 说明 |
|--------|------|------|
| `TEST_ENV` | 否* | 多行 env；*无则需 runner 上已有所需变量 |
| `CLIENT_CERT` | 否 | mTLS 证书 PEM |
| `CLIENT_KEY` | 否 | mTLS 私钥 PEM |

跑完后在 Actions 运行页打开 **Summary** 查看结果；详细 XML 在 Artifacts。

### Java 应用

`java.yml` 通过 `java_version` 选择 Temurin JDK（默认 `11`，调用方可传入 `17`、`25` 等），沿用现有 Docker 镜像构建、推送和 main 分支通知流程。
支持 `workdir`、`docker_context`、`docker_image`、`generate_changelog` 和 `GH_TOKEN`。
支持 `lifecycle`（默认 `package`）、`projects`、`revision` 和 `update_snapshots`（默认 `true`）；应用从 Maven 仓库解析平台依赖。原 Java 25 调用方显式传入 `lifecycle: verify`。
运行镜像可通过 `JAVA_TOOL_OPTIONS` 配置 JVM 参数，通过 `SPRING_PROFILES_ACTIVE` 配置环境。
调用方启用前，须先将新模板发布到 `ghcr` 分支。旧的按 JDK 版本拆分的模板已删除，所有调用方需同步切换到这两个通用模板。

### Java Maven 发布

`java-lib.yml` 同样通过 `java_version` 选择 JDK（默认 `11`），支持 `lifecycle`（默认 `deploy`）、`modules`、`revision`、`update_snapshots`（默认 `true`），接收 `workdir`，将该 Maven 工程发布至调用仓库的 GitHub Packages。
调用任务需授予 `contents: read` 和 `packages: write`，使用内置 `GITHUB_TOKEN` 认证。
`java.yml` 同样配置 Maven `github` server；消费方 POM 的仓库 ID 必须为 `github`。
Suplax 后端 workflow 使用 `bootstrap_workdir` 先将独立 BOM 安装到本地，再通过 `workdir: yudao-server` 发布完整 Maven reactor（父 POM、BOM、framework、API 和服务模块）。发布成功后才构建镜像；mart-server 从 GitHub Packages 解析平台依赖。

### Workflow runner 选择

原先使用 Ubicloud 的模板统一提供可选 `runner` 参数，默认仍为 `ubicloud-standard-2`，保持现有调用行为。
`artifact-zip.yml` 同样默认使用 Ubicloud。两个 Java 模板也默认使用 `ubicloud-standard-2`；调用方通过 `runner` 保留原有选择。
`auto-sync-gray.yml` 将该参数透传给同步模板。未涉及的轻量检查和通知任务继续使用原有 GitHub 托管 runner。

需要 GitHub 托管 runner 的调用方显式传入：

```yaml
with:
  runner: ubuntu-latest
```

vcard、vpay、foundation-platform 无需修改即可保留原有 runner。
不再使用 `ACTIONS_RUNNER_LABEL` 变量选择 runner。该参数不是在线检测或排队超时回退。
需先将模板发布到 `ghcr` 分支，再发布调用方变更；已排队的旧任务需要取消并重新触发新运行。

### Java 构建测试开关

`java.yml` 与 `java-lib.yml` 支持布尔参数 `skip_tests`，默认 `true`；需要运行测试时显式传入 `false`。
调用方设置 `skip_tests: true` 时，所有 Maven 安装、构建及发布步骤传入
`-DskipTests=true -Dmaven.test.skip=true`，同时跳过测试源码编译和测试执行。
此参数不会跳过 `src/main/java` 的编译，包括作为依赖发布的测试支持组件。

## 单 PR 镜像发布说明

镜像构建成功后，`publish-release.yml` 在关联 PR 发布镜像版本与 Release Notes，详见 [接入与行为说明](examples/image-release-notes.md)。
