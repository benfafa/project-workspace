# 独立版集成与自动化

系统按空库启动。迁移只建立开关、权限和数据表，七个开关初始均为关闭。没有目标地址、账号绑定、自动化规则、模型会话或定时拉取任务。项目与任务操作无须配置这些服务。

## 启用步骤

1. 运维人员按下表设置所需的环境变量，并重启独立版进程。请给每个服务设置独立凭证，避免将生产凭证写入版本库。
2. 管理员打开「集成与自动化 → 服务开关」。点击「配置」可查看缺失的环境变量、修改显示名称、启用或停用单项服务。显示“已启用”仅说明开关已打开且本地配置齐全。
3. 在测试环境用无敏感信息的消息、提问或信息源执行一次，在「执行记录」核对结果和重试历史。Webhook 和群消息是真实发送操作，先核对目标。
4. 按需在「管理中心 → 角色授权」开放菜单和权限。系统管理员默认有管理权。其他角色需同时有“集成管理与自动化”权限（`connector:manage`）和“全部数据”范围才能配置与投递。授予 `connector:use` 和 `connectors` 菜单可使用个人对话、向量生成和共享信息源。企业登录与账号绑定仅系统管理员可操作。

### 服务端配置

| 开关 | 环境变量 | 接口约定 |
| --- | --- | --- |
| 事件自动化 | 无 | 允许对新事件执行规则。站内通知可以单独使用。 |
| Webhook | `CONNECTOR_WEBHOOK_URL`、`CONNECTOR_WEBHOOK_SECRET` | 向完整地址 POST JSON，接收端验证下文的 HMAC 签名。HTTP 2xx 视为送达。 |
| 企微群机器人 | `CONNECTOR_WECOM_URL` | 含机器人凭据的完整地址。POST 文本消息，要求 JSON 返回 `errcode=0`。 |
| AI 对话 | `CONNECTOR_AI_URL`、`CONNECTOR_AI_MODEL`、可选 `CONNECTOR_AI_TOKEN` | 完整聊天接口，接收 `model`、`messages`、`stream=false`，返回 `choices[0].message.content`。 |
| 向量模型 | `CONNECTOR_EMBEDDING_URL`、`CONNECTOR_EMBEDDING_MODEL`、可选 `CONNECTOR_EMBEDDING_TOKEN` | 独立文本向量生成，POST `model`、`input`，读取 `data[0].embedding`，最多 8192 维。 |
| 信息源 | `CONNECTOR_FEED_URL`、可选 `CONNECTOR_FEED_TOKEN` | 管理员手动读取一个部署指定的 JSON 源。接收数组或 `items` 数组。 |
| 企微登录 | `APP_ORIGIN`、`CONNECTOR_WECOM_CORP_ID`、`CONNECTOR_WECOM_AGENT_ID`、`CONNECTOR_WECOM_SECRET`、`CONNECTOR_WECOM_AUTHORIZE_URL`、`CONNECTOR_WECOM_TOKEN_URL`、`CONNECTOR_WECOM_USER_URL` | 独立企业授权入口、取应用令牌接口、以授权码换企业成员标识的接口，详见下节。 |

生产地址必须使用 HTTPS。非生产环境只额外允许 `127.0.0.1`、`[::1]` 的 HTTP 模拟服务。目标地址由部署环境决定，不允许在网页或作业请求内传入 URL。应用发起的外部请求超时为 8 秒，禁止跟随重定向。解析 JSON 响应时按读取字节限制在 512 KiB。模型和信息源的可选令牌通过 Bearer 请求头传送。配置页只显示模型名、开关及缺少的变量名。更换地址或密钥时，先停用并检查正在执行的作业，再修改部署环境和重启。

### 企业登录和绑定

先保留可用的本地管理员密码。设置 `APP_ORIGIN` 为用户访问的 HTTPS 来源，在授权端登记该来源加 `/api/v1/auth/wecom/callback` 作为回调地址。使用与该应用匹配的企业成员授权接口。授权入口必须接受 `appid`、`agentid`、`redirect_uri`、`response_type=code`、`scope=snsapi_base` 和 `state`。令牌接口接收 `corpid`、`corpsecret`，返回 `access_token`。成员接口接收 `access_token`、`code`，返回 `userid` 或 `UserId`。令牌请求与成员请求均为后端 GET，代理层应屏蔽查询串日志。

管理员在「企微绑定」逐一核对本地账号和企业成员 UserID，绑定完成后启用企微登录。系统只登录已有、在职、启用且企业标识匹配的账号，不自动开户。单次授权状态保存 5 分钟，与发起登录的浏览器 Cookie 绑定，成功校验后原子消费。更换或解除绑定会注销该账号的现有会话。关闭企微登录会清除未完成的授权状态，不终止已登录用户的本地会话。

## 自动化和队列

打开「自动化规则 → 新增规则」，选择事件和动作。任务、事务创建和需求状态变化可按目标状态筛选。规则启用后只处理新提交的事件。站内通知需要选择在职接收人。企微与 Webhook 还需要对应渠道开关。服务端限定可选事件，拒绝订阅登录、授权配置等事件。

审计事件和作业在同一数据库事务中写入。事务回滚不会产生投递。每个“规则与事件”组合只有一个作业，记录的是事件码、目标 ID 和可用状态。执行时再次检查发起账号、角色、规则及服务开关。停用渠道或规则会取消等待中的作业，已经发出的请求可能完成。再次开启后如需补发，在执行记录中逐条重试。

监听服务后，进程每 1.5 秒检查一次队列，一轮最多顺序处理 8 个作业。多个进程用数据库行锁跳过其他进程已领取的作业。单次执行租约 45 秒，重启后可接管到期租约。每轮最多尝试 3 次，失败后分别等待约 10 秒和 60 秒。手动重试复用作业 ID 并保留先前尝试记录。站内通知与作业完成状态在同一事务提交。

### Webhook 载荷和去重

事件投递中的 `id` 是作业 UUID，`eventId` 是审计记录编号，`event` 是业务动作，`target` 是对象 UUID，`status` 是状态。手动消息只含 `id`、空的 `eventId` 和 `text`。接收方可按以下约定校验来源并去重。

- `X-Workspace-Signature` 是固定前缀 `sha256=` 加上用 `CONNECTOR_WEBHOOK_SECRET` 对原始请求体计算的 HMAC-SHA256 小写十六进制结果。
- `Idempotency-Key` 为作业 UUID，同一作业重试保持不变。接收端应按此字段建立唯一约束并对重复请求返回成功。网络超时后即使未收到回执，远端仍可能已执行操作。企微机器人等没有接收方去重保证的渠道可能出现重复通知。

## 数据范围与保留

- AI 对话只发送当前输入以及本会话最近五轮成功问答，单条问题最多 8000 字符，每轮历史回答取前 4000 字符，结果保留前 32000 字符。没有自动读取项目、文档或人员数据的操作。会话和向量结果按账号隔离，集成管理员也无法读取其他账号的模型作业。
- 信息源每次读取前 100 项。条目必须包含 `title`，可提供 `id`、`url`、`summary`、`content_text`、`description`、`date_published` 或 `published`。按来源域名与路径和条目 ID 去重，缺少 ID 时用 URL 或标题与日期。不同用户可以分别配置最多 20 个关注词，只对标题和摘要进行本地匹配。
- 作业输入、结果、信息源摘要和投递历史存储在独立 PostgreSQL 中，纳入备份和数据保留管理。停用开关不会删除数据。此版未提供通用入站 API 密钥、模型自动修改业务记录、RSS/XML 解析或定时信息源轮询。

## 本地验证

在 `backend` 目录运行以下命令。测试需要 Node.js、PostgreSQL 客户端工具与本机临时数据库权限。测试清除本进程中外部集成配置，使用独立临时 PostgreSQL 和仅监听本机回环地址的 HTTP 模拟服务。

```sh
npm run build
node --test test/connectors.test.mjs test/identity.test.mjs
node test/connectors-browser.mjs
```

接口测试覆盖默认关闭、越权拒绝、会话隔离、模型上下文、信息源去重、并发执行、重定向拒绝、失败重试、Webhook 签名、事件回滚、任务状态过滤、停用取消、企业授权防重放及解绑注销。最后一条命令使用本机 Chrome 或 `CHROME_PATH` 指定的 Chromium，验证配置、规则、会话续问、信息源、关注词和窄屏页面。真实企业应用、模型、信息源和外部接收端的联网兼容性仍需针对部署环境验证。
