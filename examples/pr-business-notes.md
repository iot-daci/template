# PR 业务发布说明

业务仓通过独立的 `pr-business-notes.yml` 调用
`iot-daci/template/.github/workflows/claude-pr-business-notes.yml@ghcr`。
完整接入示例见同目录 `pr-business-notes-caller.yml`，修改 `product_name` 即可复用。

## 接入与上线顺序

1. 先将公共 workflow 发布到 template 的 `ghcr` 分支，再合并业务仓调用文件。
2. 调用仓配置 `ANTHROPIC_API_KEY`，可选 `ANTHROPIC_BASE_URL`（HTTPS 服务根地址，不带 `/v1/messages`）。
   接口需兼容 Anthropic Messages API 与 `x-api-key`，沿用现有 Claude 密钥；不需要 Claude Code CLI。
3. 确认业务仓允许调用 template 的 reusable workflow，runner 默认 `ubicloud-standard-2`。
4. 在一个同仓非草稿 PR 上验证自动创建评论，修改 Changelog 后验证原评论更新。
   本地模拟测试不替代真实代理和 GitHub 权限联调。

PR 创建、更新提交、编辑标题或正文、重新打开、转为正式时触发；草稿、fork 和 Dependabot 自动事件跳过。
Actions 的 Run workflow 支持输入 PR 编号手动重跑，也可为已关闭或已合并的同仓非草稿 PR 补生成。
调用文件需先进入默认分支；运行时选择含 `workflow_dispatch` 的 workflow 分支，不必选择 PR 来源分支。
自动事件仍跳过已关闭和已合并的 PR。评论会区分打开中、已关闭未合并和已合并，合并不等于上线。
任务独立于代码审核，不要把该检查配置为分支保护的必需检查。

## 输出与边界

每个 PR 维护一条带隐藏标记的 GitHub Actions 机器人评论，不改 PR 正文或用户评论。
说明按业务主题描述变化内容、适用范围、商务需关注及待确认项，并记录生成提交与运行链接。
提示词集中在公共 workflow，`extra_instructions` 仅用于可信产品术语补充。

输入为 PR 标题、完整正文（含 Changelog）、PR 自身的 diff（含变更文档，支持合并后补生成）。
第一版不额外读取未变更需求文档；证据不足列待确认。
总输入超过 300 KB、API 失败、空输出或输出截断时，任务失败并保留上次评论，不能把旧说明当作最新结果。
同一 PR 使用并发取消，并在写评论前复查提交、基线、标题、正文和关闭/合并状态；GitHub 评论 API 不提供原子条件更新，
极短的检查与写入窗口仍可能发生变化，后续最新任务会重新生成。

仅通过 GitHub API 读取 PR，不 checkout、不执行 PR 代码，不向模型提供工具或 GitHub token。
生成内容仍需商务/产品确认，PR 评论不代表已上线或正式对客发布。

## 本地验证

```sh
node --test tests/business-notes.test.cjs
```
