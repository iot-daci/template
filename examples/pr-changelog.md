# /changelog：基于 diff 的 AI 核查评论

开发者负责填写 PR 正文中的 `## Changelog`。AI 不生成或覆盖正文，也不根据 commitlog 推断最终改动。
具有 write、maintain 或 admin 权限的成员在 PR Conversation 新发一条 `/changelog` 评论即可触发。
不支持附加参数，编辑旧评论不触发。草稿、打开、已关闭和已合并 PR 均可核查。

## 输出

机器人维护一条 `Changelog · PR #编号` 评论，重新发送指令会更新同一条评论。
内容包含 diff 改动概览、业务影响、与开发者 Changelog 的差异、待确认项及文件证据。
正文 Changelog 只作对照；缺失时仍可分析 diff。结果仅供核查，不能代替开发者说明或代表已经上线。
评论明确分析对象为整个 PR 的文件净变化，附生成时 head/base 版本及运行链接，不展示 PR 状态行。
覆盖范围区分 PR 总变更文件数、已获取文件数、成功分析涉及的去重文件数及片段数；涉及文件不代表该文件全部片段已覆盖。
已有 business-notes 评论保留为历史记录，新任务不会修改它或用户评论。

## 大 PR

从 GitHub PR files API 分页读取 patch，最多 1000 个文件；优先文档、接口及数据库迁移，按路径排序。
跳过常见锁文件和生成产物，未提供 patch 的文件列为未覆盖。按 hunk 切分，超大 hunk 按字符进一步分块。
每批 patch 约 30 KB（JSON 编码后），最多 4 批；开发者 Changelog 另计，上限 30 KB。
每次模型调用最长 45 秒，总分析预算 180 秒，多批时再归并，最多 5 次模型调用。
API patch 可能不完整且不含完整代码上下文，因此不能将分析结果视为全量代码审核。

部分批次失败或超预算时，保留成功批次证据并明确“部分核对”；未覆盖范围最多显示 40 项，其余显示数量。
所有批次都失败、无可用 patch 或输出为空时，任务失败并保留上次评论，不能把旧评论当作新结果。
汇总失败时保留各批结论。发布前重新检查提交、基线、正文和状态；变化后跳过发布，需重新发送命令。
GitHub 评论 API 不支持原子条件更新，最后检查与写入之间仍有极短竞态窗口。

## 接入及旧版本迁移

公共入口为 `.github/workflows/claude-pr-changelog.yml`，调用示例为 `pr-changelog-caller.yml`。
vpay、vcard 使用 `.github/workflows/pr-changelog-on-comment.yml`，必须部署在默认分支才能响应评论。
密钥沿用 `ANTHROPIC_API_KEY`，可选 `ANTHROPIC_BASE_URL`（HTTPS 根地址）。
模型默认 `claude-sonnet-4-6`，runner 默认 `ubicloud-standard-2`。

已取消独立 business-notes 工作流、自动 PR 事件及 check_diff 选项；每次 /changelog 都分析 diff。
迁移时先在两个业务仓默认分支删除 `pr-business-notes.yml`，再发布 template 的 ghcr 分支，
避免旧调用文件引用已删除的 `claude-pr-business-notes.yml`。迁移完成前不要运行旧版 /changelog（会改正文）。
不需要自动串联其他任务，也不会自动修改或恢复历史 PR 正文。

## 验证

```sh
node --test tests/changelog.test.cjs
```

本地使用模拟 GitHub 与模型 API；发布后需用真实 PR 验证权限、代理和评论更新。
