# 研发协作 · v0.4 开发版

源码部署先备份数据库与附件，运行 `npm run build && npm run migrate` 并重启。迁移 018 添加仓库绑定和开发事件表，原有 MCP 令牌保留升级前的工具范围。新工具需要新令牌。原 v0.3.0 镜像仍可独立使用。

## 关联 GitHub

1. 具备项目编辑权限的项目负责人或全局管理人员从「项目详情 → 研发协作」选择「绑定仓库」，输入 GitHub.com 的 owner/repo。一个项目可以绑定多个仓库。
2. 保存仅显示一次的密钥，复制接收地址。GitHub 必须能访问部署的 HTTPS 地址，例如 `https://workspace.example.org/hooks/github/<绑定ID>`。本机回环地址无法直接接收 GitHub 的投递。
3. 在对应仓库的 Settings → Webhooks 添加接收地址，选择 application/json，填入 Secret，启用 SSL 验证，订阅 Push、Pull requests、Pull request reviews 和 Issues。检查 ping 投递及面板最近接收时间。代理应原样传递正文和签名头，限制单次请求不超过 25 MiB。
4. 从任务详情复制关联标记，将完整的 `PW-<任务 UUID>` 放入提交消息、PR 或 Issue 标题或正文。只关联绑定项目中未归档的任务。已关联的 PR 或 Issue 之后可按同一绑定和编号继续匹配。任务详情展示最近 100 条记录。

服务使用 [GitHub 签名校验规则](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) 对原始正文进行 HMAC-SHA256 校验，按绑定和已签名的正文摘要去重，按任务和提交哈希避免重复提交记录。[事件类型和字段](https://docs.github.com/en/webhooks/webhook-events-and-payloads) 以 GitHub.com 为准。保存标题、作者、编号、事件状态和接收时间，不保存整份事件正文。没有历史回填、定时拉取或 GitHub 写入。事件仅供参考，不自动关单或推断耗时。

任务可见成员也能看到关联事件的标题和作者，绑定私有仓库前请核对两边授权范围。外部标题和描述是不可信输入。工作台需要保留每个绑定的原始共享密钥进行验签，请保护数据库和备份。解绑会清除该密钥并停止接收，原开发记录保留。轮换时重新绑定并更新 GitHub 端地址和密钥。解绑后也请移除失效的 GitHub Webhook。

## 任务领取、工时与报告

- 具备任务编辑权限且属于项目的成员，可以领取本人可见、未分配、待办状态的任务。领取后开始处理，任务版本变化会拒绝旧请求。
- 研发协作页可查看今天或近 7 天摘要。操作按本人任务事件计数，工时统计本人登记的非驳回记录，进度取当前值。关联开发事件按接收日期统计，包含他人贡献。日报可以复制到剪贴板。
- MCP 的 `list_tasks` 新增 `scope=unassigned`。用 `claim_task` 传 taskId 和 version 领取，用 `task_development` 查询标记及开发事件，使用原有 `draft_hours` 按本人确认的时长登记草稿。
- `work_summary` 接受 projectId、from 和可选 to，按北京时间取连续 1 至 7 个自然日。`draft_weekly_report` 使用 weekStart、summary、nextPlan、risks 创建个人周报草稿。同一周期已存在时不覆盖。个人周报跨项目，所以限定项目的令牌不能调用该写入工具。领取和周报草稿均受账号审批策略约束，返回 pending 时需本人网页授权再用 confirm_write 执行。

试用指令示例：

> 列出星港项目中我能看到的未分配待办。按优先级排列，先让我选择，再领取并给出可放在提交信息里的任务标记。

> 汇总本周我参与的任务、登记工时和关联开发记录，把其他人的工作单独说明。给我看草稿，等我确认再保存周报，不要提交审批。

## 本地验证

在安装后端和 MCP 依赖后运行 `npm test`、`npm run mcp:test` 和 `npm run verify`。测试用临时 PostgreSQL、模拟签名投递和 Chrome，不需要连接真实 GitHub 仓库。
