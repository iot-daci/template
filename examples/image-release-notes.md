# 单 PR 镜像发布说明

main 镜像构建成功后，现有 publish-release job 将镜像版本和本 PR Release Notes 一起存档到 PR 评论。
无需创建 Git Tag 或 GitHub Release。镜像就绪不代表部署成功，不记录或推断生产上线时间。

输入为 PR 标题、人工 Changelog 和版本可核实的 AI 摘要。AI 摘要缺失、过期或无法核实则不用，
不额外抓取 diff；人工说明缺失时提示补充，不凭 AI 摘要编造发布事实。
只选择 merge_commit_sha 与构建 SHA 一致、合并到目标分支的唯一 PR；歧义或无关联时仅写 Job Summary。
针对 squash/merge 的单 PR 构建设计，rebase、直接提交、多 PR 批量构建不能冒充单 PR 发布。

评论按 PR + 服务 + 镜像版本定位，重跑同版本覆盖同一条评论，新版本保留独立记录。
只更新当前 GH_TOKEN 身份创建的评论；不覆盖历史旧格式通知或用户评论。
同一 PR 多服务构建分别记录镜像，Release Notes 标注为整个 PR 的说明，不保证所有变更属于单个服务。

ANTHROPIC_API_KEY / ANTHROPIC_BASE_URL 需从业务 caller 经构建模板传到 publish-release。
已接入 java/java-17/java-25/js/docker/cpp 以及 vpay、vcard 对应镜像调用文件。
默认模型 claude-sonnet-4-6。AI 超时、无权限、输出截断时回退人工 Changelog，继续发布镜像通知。
未配置 AI 密钥也可继续使用原有镜像通知。GH_TOKEN 仍用于 GitHub PR 评论写入。

先发布 template ghcr，再发布业务仓调用配置。尚未接入飞书/钉钉/企微；本次使用已有 PR 通知渠道。
验证：node --test tests/publish-release.test.cjs。首次 main 构建需验证真实权限、代理与 PR 关联。
