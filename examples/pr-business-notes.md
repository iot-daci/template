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

模型输入仅包含 PR 正文的 `## Changelog` 章节和 PR 状态，不读取代码 diff，也不传入标题或其他正文章节。
提取时移除 HTML 模板注释，保留三级小标题，在下一个一级或二级标题前结束。
说明只改写已有记录，不验证代码实现；证据不足列待确认，评论中明确标注生成依据。
缺少 Changelog 或只有空列表占位时提示补充；代码变更大小不会影响生成。
Changelog 输入本身超过 300 KB、API 失败、空输出或输出截断时，任务失败并保留上次评论，不能把旧说明当作最新结果。
同一 PR 使用并发取消，并在写评论前复查提交、基线、标题、正文和关闭/合并状态；GitHub 评论 API 不提供原子条件更新，
极短的检查与写入窗口仍可能发生变化，后续最新任务会重新生成。

仅通过 GitHub API 读取 PR，不 checkout、不执行 PR 代码，不向模型提供工具或 GitHub token。
生成内容仍需商务/产品确认，PR 评论不代表已上线或正式对客发布。

## 本地验证

```sh
node --test tests/business-notes.test.cjs
```

## 可选 diff 核对

自动触发仍仅生成 Changelog 草稿。手动 Run workflow 勾选 `check_diff` 后，附加独立的 diff 核对意见；
vpay、vcard 的调用文件和公共模板均需更新，先发布公共模板，再更新调用仓。

增强模式通过 PR files API 分页取 patch（最多 1000 个文件），优先文档、接口及数据库迁移，
按路径排序、按 hunk 分块；超大 hunk 继续切分。锁文件和常见生成产物跳过，API 未提供 patch 的文件列为未覆盖。
不拉取完整代码上下文，API patch 可能不完整，因此结果只是线索，不能当作全量审查。

每批 patch 约 30 KB（JSON 编码后），最多 4 批；每批调用最长 45 秒，整个增强阶段预算 180 秒。
包含草稿与可选汇总在内最多 6 次模型调用。Changelog 另计，沿用原输入限制。
超出预算、文件获取或模型调用失败时，保留 Changelog 草稿并标注部分核对、未覆盖范围；
未覆盖条目最多展示 40 项，其余显示数量。汇总失败时保留各批结论。

核对结果仅列疑似遗漏、矛盾和待确认项及文件证据；不会自动改写 Changelog 或将新发现写成商务事实。
如需采用这些发现，应先由开发/产品确认并补充 Changelog，再重新生成。
