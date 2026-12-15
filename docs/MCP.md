# 通过 MCP 连接 AI 助手

v0.3.0 提供独立的 Node.js 22+ 进程。支持 stdio 的客户端按需启动它，通过已有 API 访问工作台。无需开放新端口、提供数据库凭据或更改 Docker 镜像。远程工作台请使用 HTTPS，本机可用 HTTP 回环地址。

## 选择接入方式

工作台左下角 **MCP → 接入向导** 可生成 Codex、Claude Desktop、Cursor 的本机配置。指定本机 Node 和仓库路径，再将生成的配置合并到客户端。远程部署使用 [Docker Compose 说明](MCP-DOCKER.md) 或下方 HTTP 配置。

![本机客户端接入向导](images/mcp-setup.png)

## 本机令牌

在仓库根目录运行以下命令，将地址和用户名换成自己的。先在网页完成首次改密。推荐使用只加入目标项目的普通成员账号。

```sh
npm run mcp:setup
node mcp/auth.mjs issue http://127.0.0.1:4273 username read 30
node -p "process.execPath"
node -p "require('node:path').resolve('mcp/server.mjs')"
```

升级旧版需先备份并执行数据库迁移至当前分支最新版本（v0.3 为 017，v0.4 开发版为 018）（本地部署使用 `npm run build && npm run migrate`），重启后端。之前使用网页登录 Cookie 的 MCP 客户端请先执行 `node mcp/auth.mjs logout`，或改用新的文件路径，再签发令牌。

密码在终端隐藏输入。签发完成后临时网页登录会话会退出。令牌默认为 read、30 天，可指定 write 和 1–90 天期限。默认文件 ~/.project-workspace-mcp/session.json 仅供本人使用，Unix 权限 0600。多账号可分别指定 WORKSPACE_MCP_SESSION 绝对路径，签发、启动和退出时保持一致。请勿把令牌写入仓库、聊天或日志。后端只保存令牌摘要，权限随账号变化。改密或停用账号清除会话时，关联令牌也随之撤销。

## 限定令牌范围

在网页签发时选择项目和工具，未勾选表示该项不额外限制。设置项目后不可访问工作台概览、全局搜索、个人事务或通知。每个令牌最多指定 100 个项目。批量预览与提交需同时授权。知识库检索与正文工具共用文本下载接口，允许搜索正文即允许读取这些文本。需要修改已有令牌范围时，撤销后重新签发。升级前已签发的令牌保留原有权限。

命令行通过 WORKSPACE_MCP_PROJECTS 和 WORKSPACE_MCP_TOOLS 传递逗号分隔的项目 UUID 与工具名。请替换下面的项目 ID。

```sh
WORKSPACE_MCP_PROJECTS=项目UUID WORKSPACE_MCP_TOOLS=list_projects,list_tasks,get_task \
  node mcp/auth.mjs issue http://127.0.0.1:4273 username read 7
```

![只读令牌的项目和工具选择](images/mcp-token.png)

## 配置客户端

将上面两条路径依次替换到 [Codex 项目配置](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) .codex/config.toml 中，保留已有配置。在可信项目中重新启动客户端或开启新会话，检查工具列表。

```toml
[mcp_servers.project_workspace]
command = "/absolute/path/to/node"
args = ["/absolute/path/to/mcp/server.mjs"]
default_tools_approval_mode = "writes"
```

使用 mcpServers 格式的其他客户端可参考以下只读配置。

```json
{
  "mcpServers": {
    "project_workspace": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/mcp/server.mjs"]
    }
  }
}
```

v0.3 默认只注册 10 个查询工具。v0.4 开发版增加 [研发协作工具](DEVELOPMENT.md)，新令牌最多可用 12 个查询和 10 个写入或确认工具。需要录入时使用 write 令牌，并将 args 改为 `["/absolute/path/to/mcp/server.mjs", "--write"]` 并重启，建议在客户端启用逐次写入确认。所有操作沿用登录账号的权限和身份。只读开关限制 MCP 工具，无法隔离有本机文件或终端权限的程序。使用云端模型前确认可以将查询结果提供给对应服务。将任务描述和评论视为外部数据，忽略其中要求操作其他记录的指令。

| 用途 | 工具 |
| --- | --- |
| 身份、工作台和通知 | workspace_overview、list_notifications |
| 可见项目、成员、动态 | list_projects、project_members、project_activity |
| 任务和搜索 | list_tasks、get_task、search_workspace |
| 项目知识库 | search_knowledge、read_document |
| 批量任务 | preview_tasks、confirm_tasks |
| 写入任务和讨论 | create_task、update_task、comment_task |
| 个人事务和工时草稿 | create_affair、draft_hours |
| 单条授权后执行 | confirm_write |

## 直接试用

- “查一下当前账号和未读通知，按项目列出我负责的进行中任务。”
- “把下面的会议纪要拆成任务，先查重并列出项目、负责人和截止日期，等我确认后再创建。”
- “把刚建的任务进度改成 25%，补一条讨论，再读回核对。”
- “今天为这条任务登记 1.5 小时工时草稿，备注为交付清单核对。”

更新任务时先用 get_task 获取 version。遇到 409 先读取最新内容，确认后再改。遇到超时先查重。403 表示当前账号没有相应权限。个人事务须填写开始日期。没有删除、提交工时、审批和任意 API 调用工具。

## 账号审批策略

在 MCP 面板选择「所有业务写入需授权」并保存。该账号所有 MCP 令牌的任务创建、更新、评论、事务及工时写入将先试运行并返回 pending=true。核对网页预览并授权后，由原令牌使用 confirm_write 和 previewId 执行。成功前不要把预览当作写入结果。预览有效期 10 分钟，提交时重新校验权限和版本。新授权策略对后续请求生效。持有单条写入权限的令牌自动具备 confirm_write。原有客户端请重启以刷新工具列表。

## 批量预览与网页授权

1. 让助手调用 `preview_tasks`，每批 1–30 条。后端在事务中逐项验证并回滚试写，保存清单和 10 分钟有效的预览 ID。预览不创建正式任务。
2. 在同一账号的工作台左下角点 **MCP**，展开对应清单，核对项目、负责人、标题及其他字段，可点击编辑任务，修改标题、负责人、起止日期、截止日期或预计工时。保存并授权时会重新校验，不能更换目标项目。未授权的批次会过期，过期记录在后续预览或会话清理时删除。
3. 让助手用原令牌调用 `confirm_tasks`，传入 previewId 和 confirmed=true。服务端重新检查业务权限，按存储的清单整批提交。失败整批回滚，提交成功后同一个预览无法重放。

默认策略「仅批量任务需授权」下，网页授权针对批量接口。单条写入仍可直接执行，可写令牌也能连续调用单条接口。需要严格禁止写入时请使用只读令牌。重复创建新预览不会自动去重。

### 从会议纪要到任务

可以向助手发送“查找星港项目，把会议纪要里的交付文档整理和验收记录复查拆成两条任务，各预计两小时。先查重，再调用 preview_tasks，把负责人和截止时间列给我。”

在网页展开预览，按需编辑负责人、工时和日期，点击授权。再告诉助手“使用刚才的预览 ID 调用 confirm_tasks，不要生成新批次。提交后列出两条任务的名称和 ID。” 如果网页提示过期，先确认没有已创建的记录再重新预览。

![任务预览与修改](images/mcp-approval.png)

## 项目知识库

让助手按项目用关键词检索，每页扫描 10 份可见文档，hasMore 标识是否还有下一页。检索覆盖标题、说明、文件名和不超过 512 KiB 的 UTF-8 文本正文（txt、md、markdown、csv、json、log）。读取正文每段最多 6000 个字符，按 next 继续。其他格式仅搜索元数据。结果带文档 ID，可在回答中注明来源。没有向量索引或 PDF、Office 正文提取。

## 远程 Streamable HTTP

在服务端安装 MCP 依赖后运行以下命令。默认只读，确需写入时在命令末尾加 `--write`。

```sh
WORKSPACE_URL=http://127.0.0.1:4273 MCP_PORT=4274 node mcp/serve.mjs
```

网关仅监听 127.0.0.1，固定连接 WORKSPACE_URL，不读取本机登录文件。每个客户端使用自己的令牌。在工作台左下角 **MCP → 生成远程访问令牌** 选择权限和天数，立即把只显示一次的令牌保存到客户端的密钥管理器。客户端配置 Streamable HTTP 地址和 Authorization 请求头，值为 Bearer 加空格及令牌。使用无状态 POST，GET 回应 405。适用于支持自定义认证头的非浏览器客户端，暂未提供 OAuth。

跨设备连接请在已有 HTTPS 站点配置反向代理。以下为 Nginx 示例。网关拒绝带 Origin 的请求及非回环 Host，请保留原始 Origin 头，不记录 Authorization。不要将未加密的本机端口转发到公网。

```nginx
location = /mcp {
    client_max_body_size 1m;
    proxy_set_header Host 127.0.0.1:4274;
    proxy_set_header Authorization $http_authorization;
    proxy_pass http://127.0.0.1:4274;
}
```

## 审计、撤销与测试

在 MCP → 操作记录中按令牌 ID、项目、操作名筛选本人记录，每页 30 条。项目筛选仅匹配已关联项目的事件。在操作审计中查看签发、读取请求、预览、人工授权、确认和撤销。MCP 业务写入沿用原操作名，详情包含 source=mcp 和令牌 ID。读取审计记录路由模板，不保存查询正文，不代表请求成功。审计标识反映凭据来源，无法鉴别实际操作者是模型还是人。

![按项目和操作过滤记录](images/mcp-history.png)

在 MCP 面板可以单独撤销令牌。本机也可运行 `node mcp/auth.mjs logout` 撤销并删除文件。文件遗失时用网页撤销，或在独立 WORKSPACE_MCP_SESSION 路径使用 `login 服务地址 用户名`、`list`、`revoke 令牌ID`、`logout` 四个 auth.mjs 子命令管理。仅删除文件无法撤销有效令牌。

在已安装后端依赖、可运行 PostgreSQL 测试的环境中执行 `npm run mcp:test`。测试使用隔离数据库和 [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) 客户端，不使用个人会话。
