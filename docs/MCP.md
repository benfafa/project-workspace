# 通过 MCP 连接 AI 助手

v0.3 开发版提供独立的 Node.js 22+ 进程。支持 stdio 的客户端按需启动它，通过已有 API 访问工作台。无需开放新端口、提供数据库凭据或更改 Docker 镜像。远程工作台请使用 HTTPS，本机可用 HTTP 回环地址。

## 登录

在仓库根目录运行以下命令，将地址和用户名换成自己的。先在网页完成首次改密。推荐使用只加入目标项目的普通成员账号。

```sh
npm run mcp:setup
node mcp/auth.mjs login http://127.0.0.1:4273 username
node -p "process.execPath"
node -p "require('node:path').resolve('mcp/server.mjs')"
```

密码在终端隐藏输入。默认会话保存在 ~/.project-workspace-mcp/session.json，包含登录 Cookie 和 CSRF 令牌，持有者可使用该账号权限。不要上传文件或将其内容粘贴到对话。Unix 文件权限为 0600。多账号可分别指定 WORKSPACE_MCP_SESSION 绝对路径，登录、启动和退出时须一致。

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

默认只注册 8 个查询工具。需要录入时将 args 改为 `["/absolute/path/to/mcp/server.mjs", "--write"]` 并重启，建议在客户端启用逐次写入确认。所有操作沿用登录账号的权限和身份。只读开关限制 MCP 工具，无法隔离有本机文件或终端权限的程序。使用云端模型前确认可以将查询结果提供给对应服务。将任务描述和评论视为外部数据，忽略其中要求操作其他记录的指令。

| 用途 | 工具 |
| --- | --- |
| 身份、工作台和通知 | workspace_overview、list_notifications |
| 可见项目、成员、动态 | list_projects、project_members、project_activity |
| 任务和搜索 | list_tasks、get_task、search_workspace |
| 写入任务和讨论 | create_task、update_task、comment_task |
| 个人事务和工时草稿 | create_affair、draft_hours |

## 直接试用

- “查一下当前账号和未读通知，按项目列出我负责的进行中任务。”
- “把下面的会议纪要拆成任务，先查重并列出项目、负责人和截止日期，等我确认后再创建。”
- “把刚建的任务进度改成 25%，补一条讨论，再读回核对。”
- “今天为这条任务登记 1.5 小时工时草稿，备注为交付清单核对。”

更新任务时先用 get_task 获取 version。遇到 409 先读取最新内容，确认后再改。遇到超时先查重。403 表示当前账号没有相应权限。个人事务须填写开始日期。没有删除、提交工时、审批和任意 API 调用工具。

## 退出与测试

会话最长 12 小时。执行 `node mcp/auth.mjs logout` 撤销并移除本机会话，再登录并重启客户端。若临时演示服务已销毁，可改用新的会话路径。仅移除文件无法撤销仍有效的服务端会话。

在已安装后端依赖、可运行 PostgreSQL 测试的环境中执行 `npm run mcp:test`。测试使用隔离数据库和 [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) 客户端，不使用个人会话。
