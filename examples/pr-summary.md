# /summary：根据 PR diff 更新 AI Summary

在 PR Conversation 新发 `/summary`，由有 write、maintain 或 admin 权限的成员触发。
仅更新正文中唯一且有序的以下标记之间的内容，标记外手写内容保持原样：

```markdown
## Changelog

- 人工填写对外发布说明

<!-- AI-SUMMARY-START -->
## AI 变更摘要（自动生成，勿手动修改）
<!-- 在 PR Conversation 发送 /summary 生成内容。 -->
<!-- AI-SUMMARY-END -->
```

旧 PR 不会自动套用新模板，需先手动添加上述标记。标记缺失、重复或倒置时任务失败，不修改正文。
重复触发覆盖同一区块，不新增评论；历史 Changelog 评论不删除。旧 `/changelog` 指令不再使用。
输入仅来自 PR diff，不读取 commitlog、不使用旧 AI Summary 作为证据。
输出包含改动概览、业务影响、待确认项、PR 文件链接、head/base 版本和实际覆盖范围，不展示 PR 状态行。

过滤锁文件、常见构建产物、图片等；最多获取 1000 个文件，按 hunk 切分超大 diff。
每批约 30 KB，最多 4 批，分析预算 180 秒，多批结果再归并，最多 5 次模型调用。
未覆盖和失败片段明确披露；完全没有可用分析结果时保留原正文。
写入前重读提交、基线、正文和状态；变化后跳过发布，需重新发送指令。
GitHub 正文 API 无原子条件更新，最后检查与写入之间仍有短暂竞态窗口。

公共入口为 `.github/workflows/claude-pr-summary.yml`，调用示例为 `pr-commands-caller.yml`。
先发布新模板，再在业务仓默认分支部署 `/summary` 路由和 PR 模板，确保不再引用旧 workflow。
PR Check 仅校验人工填写的非空 `## Changelog`；AI 标记区块整体排除，不可替代人工发布说明。
机器人通过 GITHUB_TOKEN 修改正文通常不会触发新的 PR Check；如之前检查失败，需重新触发校验。
规范模板真源在 standard-spec-rules/ai-spec/snippets/pull_request_template.md。

验证：`node --test tests/summary.test.cjs`。
