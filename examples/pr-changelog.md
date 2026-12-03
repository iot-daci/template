# /changelog：根据提交消息更新 PR 正文

在 PR 会话中发送独立评论：

```text
/changelog
```

具有仓库 write、maintain 或 admin 权限的成员可执行；编辑旧评论、机器人评论和非 PR issue 不执行。
不支持附加参数。直接替换 PR 正文的 `## Changelog` 章节（包含其三级小节）；无该章节时在末尾追加。
其他正文保持原样，重复执行会重新生成。现有 Changelog 的人工内容会被替换，发送指令即表示要求重新生成。
打开、草稿、已关闭和已合并 PR 均可使用；不 checkout 或执行 PR 分支代码。

## 接入

先将 `.github/workflows/claude-pr-changelog.yml` 发布到 template 的 `ghcr` 分支，
再将 `pr-changelog-caller.yml` 示例作为 `.github/workflows/pr-changelog-on-comment.yml` 合并到调用仓默认分支。
`issue_comment` 事件使用默认分支上的配置。vpay、vcard 已提供对应调用文件。

密钥沿用 `ANTHROPIC_API_KEY`，可选 `ANTHROPIC_BASE_URL`（HTTPS 根地址）。
模型默认 `claude-sonnet-4-6`，runner 默认 `ubicloud-standard-2`。
执行结果和失败原因查看 Actions 的 `PR Changelog on /changelog` 运行记录。

## 生成规则与限制

读取属于 PR 的全部提交消息（标题和正文），不读取 diff。合并同一业务的开发、修复和测试，
模糊提交、revert 和相互矛盾的记录列为待确认，不承诺最终代码行为或已上线。
模型 JSON 输出由脚本校验并渲染成列表；正文中的隐藏注释记录生成 head SHA 和提交数量。

PR commits API 最多返回 250 条，本实现超过该数量或获取数量不完整时拒绝写入，避免遗漏冒充全量。
每批提交消息约 30 KB，最多 8 批；单条消息过大、超预算、API 失败、无效或截断输出均保留原正文。
多批结果再次归并，最多 9 次模型调用；模型阶段预算 420 秒，每次最长 60 秒。
写入前复查提交、标题、正文、关闭及合并状态；已变化则要求重新发送命令。
GitHub 正文 API 无原子条件更新，最后检查与写入间仍有极短竞态窗口。

该任务使用 GITHUB_TOKEN 修改正文，通常不会再次触发 `pull_request.edited` 工作流。
需要业务发布说明时，确认生成的 Changelog 后手动运行 `PR Business Notes`，输入同一个 PR 编号。
本任务不会自动将未经确认的 Changelog 串联生成商务说明。

## 本地验证

```sh
node --test tests/changelog.test.cjs tests/business-notes.test.cjs
```

本地使用模拟 GitHub 与模型 API；发布后需用真实 PR 验证权限、代理与正文更新。
