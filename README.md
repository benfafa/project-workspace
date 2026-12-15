<img src="docs/images/mark.svg" width="68" alt="Project Workspace">

# Project Workspace · 独立项目工作台

[连接 AI 助手](docs/MCP.md) · v0.3.0 支持通过 MCP 查询项目、录入任务和登记工时草稿。

[![CI](https://github.com/benfafa/project-workspace/actions/workflows/ci.yml/badge.svg)](https://github.com/benfafa/project-workspace/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-176b55)](LICENSE)
[English](README.en.md) · [下载 v0.3.0](https://github.com/benfafa/project-workspace/releases/tag/v0.3.0) · [Docker 镜像部署](docs/IMAGES.md) · [参与开发](CONTRIBUTING.md) · [安全反馈](SECURITY.md)

为团队自托管的项目管理系统。项目经理可以拆分里程碑、安排成员和跟踪交付，成员可以在看板上更新任务、提交工时、复测缺陷。管理员可单独授权成本查看权限。

![项目经理的任务看板，展示派发、进行中和验收状态](docs/images/tasks.png)

## 能用它做什么

| 场景 | 功能 |
| --- | --- |
| 计划与交付 | 项目模板、任务分解、里程碑、团队排期、资源负载 |
| 研发与协作 | 需求评审、测试计划、缺陷复测、周报、文档、知识库 |
| 经营管理 | 工时审批、费率、成本对账、预算、项目组合、标书和脑图 |
| 系统管理 | 角色授权、离职交接、操作审计、可选企业微信、AI 和 Webhook |

<details>
<summary>查看总览看板</summary>

![演示项目的任务汇总与待办](docs/images/dashboard.png)

</details>

截图来自浏览器测试的临时数据。首次启动为空工作区，没有默认账号。外部集成默认关闭。[协作模块](docs/M3-ACCEPTANCE.md) · [专项管理](docs/M4-M5-ACCEPTANCE.md) · [集成设置](docs/CONNECTORS.md)

## v0.4.0 开发中 · 研发协作

项目详情新增「研发协作」。绑定 GitHub 仓库后，可通过任务标记关联提交、PR、评审及 Issue。支持领取未分配的待办任务、复制个人工作摘要，以及通过 MCP 保存周报草稿。详见 [GitHub 接入和演示](docs/DEVELOPMENT.md)。使用源码需迁移至 018，已发布的 v0.3.0 镜像不含这些功能。

## v0.3.0 · 团队协作与 AI 助手

从 v0.2.0 升级前请备份数据库和附件。新版应用镜像启动时执行迁移 015 至 017。源码部署请先构建并执行迁移。

- **AI 助手**　从左下角 MCP 进入。可限定令牌项目与工具，为全部写入启用人工授权，编辑批量任务，并按令牌、项目或操作筛选记录。[客户端接入](docs/MCP.md) · [可选 Docker 部署](docs/MCP-DOCKER.md)

![在 MCP 助手中修订任务再授权](docs/images/mcp-approval.png)

- **任务协作**　在任务详情或抽屉中关注任务，使用任务范围「我关注的」筛选。在讨论表单勾选 @ 提醒对象，可引用回复。上传附件需要任务编辑与文档上传权限，文件最大 20 MB，下载按任务和文档权限校验。
- **消息中心**　从消息通知进入，按分类查看未读、勾选批量已读、标记当前分类全部已读。点「查看」自动标为已读并跳转。同一事件触发多个提醒时每个账号只收一条。
- **个人工作台**　点「自定义工作台」设置单栏或双栏、模块显示和常用入口，按账号保存。个人统计只计自己负责的任务，待办还包含参与的任务。

<details>
<summary>查看消息中心与个人工作台设置</summary>

![任务协作提醒](docs/images/inbox.png)
![工作台设置](docs/images/preferences.png)

</details>

## 项目跟踪

在项目列表、卡片或项目概览中点击「☆ 收藏」，从总览进入个人收藏或最近访问。记录按账号保存，撤销项目权限后该项目不再出现在列表里。

- **活动时间线**按类型、操作人和日期筛选，每页展示 30 条可见操作，点击任务名称查看详情。仅展示讨论动作，正文留在任务内。
- **数据趋势**按北京时间显示最近 14 天的新增任务、完成次数与工时。重复完成按次计算。工时按工作日期汇总，包含草稿，不含已驳回记录。统计限当前可见且未归档的任务。

<details>
<summary>查看项目动态和趋势图</summary>

![项目活动时间线](docs/images/activity.png)
![任务变化和填报工时](docs/images/trends.png)

</details>

## 快捷操作

- **任务抽屉**　点击任务看板、任务清单或项目概览中的任务标题，在右侧查看详情、处理子任务和讨论。保存后关闭抽屉会刷新原页面。需要分享链接时点「打开完整页面」。
- **项目卡片**　在「项目管理」切换列表、卡片和甘特图。卡片沿用当前筛选条件，进度条表示任务平均进度。
- **快捷搜索**　按 Ctrl+K 或 ⌘K 打开，输入关键词查菜单和业务记录。用 ↑ ↓ 选择，Enter 跳转，Esc 关闭。手机点顶部「搜索」。编辑弹窗打开时不会打断输入。

<details>
<summary>查看任务抽屉、项目卡片与快捷搜索</summary>

![任务详情抽屉](docs/images/drawer.png)
![项目卡片](docs/images/cards.png)
![快捷搜索](docs/images/palette.png)

</details>

## 体验演示项目

![项目概览与里程碑](docs/images/project.png)

在 macOS 或 Linux 安装 Node.js 22 和 PostgreSQL 17，确保 initdb、pg_ctl 在 PATH 中。克隆仓库后，以普通用户在仓库根目录运行以下命令。

```sh
npm --prefix backend ci
npm run demo
```

打开终端显示的本机地址，使用 demo 和本次随机密码登录。点击总览的「星港 · 客户服务台」查看工时、任务和交付里程碑。演示包含 3 个项目、4 名成员、24 项任务、9 个里程碑和 12 条工时草稿，管理员 demo 与普通成员 partner 共用本次随机密码，可通过两个浏览器配置文件分别登录。日期相对启动日生成。

演示使用独立的临时数据库与附件目录，忽略 DATABASE_URL。按 Ctrl+C 正常退出会清理演示数据，强制终止或断电可能留下临时文件。正式安装仍从空库开始。

任务完成率按可见任务的完成数量计算，与任务平均进度分开。填报工时包含草稿、已提交及已批准记录，不含驳回记录。成员条形图按未完成任务的预计工时排序，最长条代表本项目中最高的预计工时，不能据此判断是否超负载。

## 本机从空库启动

在 macOS 或 Linux 使用普通用户，确保 Node.js 22、npm、PostgreSQL 17 命令行工具在 PATH 中。以下命令从仓库根目录运行，先确认环境未设置其他系统的 DATABASE_URL。

```sh
git clone https://github.com/benfafa/project-workspace.git
cd project-workspace
unset DATABASE_URL
npm run setup
npm run admin -- operator 工作台管理员
npm start
```

按提示输入两次管理员密码，打开 [本机工作台](http://127.0.0.1:4273)。没有预设账号，首位管理员只能创建一次。先进入团队管理创建部门、项目经理和普通成员，再以项目经理身份建项目并指派任务。新账号建议勾选首次修改密码。

- 默认将 PostgreSQL 数据写到当前用户的 `~/.local/share/project-workspace/pgdata`，通过同一私有目录内的 Unix 套接字访问，数据库不监听 TCP。可为所有命令统一指定 `WORKSPACE_HOME` 为新的私有目录，路径限英文、数字、点、横线、下划线和斜杠。
- Ctrl+C 停止应用。执行 `npm run db:stop` 停止本地专用数据库，数据保留。下次执行 `npm start` 自动拉起数据库。应用端口可通过 PORT 修改。更新源码后重新执行 `npm run setup`，迁移按版本和校验值执行。
- 自管数据库可显式设置 `DATABASE_URL` 指向为本系统单独创建的空库。此时上述命令不管理数据库进程。启动前请备份已有独立库，避免把迁移应用到其他系统。
- `npm run health` 检查数据库就绪接口 `/readyz`，进程探活使用 `/healthz`。新 API 统一位于 `/api/v1`。前端静态文件在服务启动时读取，修改页面后应重启服务。

## 从 M3 升级

先暂停写入并备份当前独立库和上传目录，升级前核对所用数据库及工作目录。使用本机专用库时保留原 WORKSPACE_HOME，运行 `npm run setup`，再执行 `npm start`。Compose 方式使用原有项目名、命名卷及密码重新构建并启动，应用会自动执行迁移。已有管理员无需重建。迁移编号 010 至 013 直接接在 004 之后，执行器按文件名和校验值识别已应用版本。

新集成默认为关闭。开发或测试环境请勿注入生产集成凭据。部署前参考[集成设置](docs/CONNECTORS.md)逐项确认授权、地址和回调来源。恢复启用了外部集成的备份时，先隔离网络和生产凭据，并在允许队列执行前核对未完成作业。

## 容器试点

先通过部署环境注入随机且持久保存的 POSTGRES_PASSWORD。HTTPS 反代场景设置 APP_ORIGIN 为浏览器实际访问的完整来源，含协议和非标准端口。保留默认的安全 Cookie。仅在本地 HTTP 试用时设置 COOKIE_SECURE=0。

```sh
export COMPOSE_FILE=deploy/standalone/compose.yaml
docker compose up -d --build --wait
docker compose exec app node dist/cli.js admin operator 工作台管理员
```

默认仅发布 127.0.0.1:4273，可用 WORKSPACE_PORT 修改。数据库仅在 Compose 网络内可用，数据库与文档附件分别保存在命名卷 `database` 与 `uploads`（挂载至容器 `/app/uploads`，由 `node` 用户读写），应用容器重建后数据与附件均会保留。日常停止使用 `docker compose down`，保留卷。生产前需接入 HTTPS、配置日志监控和异机备份，并按实际数据量压测。当前容器示例使用初始化数据库角色，正式上线前应单独配置受限的运行角色和迁移角色。

### 备份及恢复演练

参见 [Compose 备份与恢复](docs/M6-OPS.md)。备份包含账号、会话和附件，请加密并离机保存。

## 自动验收

安装依赖后运行。数据库用例需要本机 PostgreSQL 工具，可使用全新临时集群，无需提供现有库密码。浏览器用例默认使用 macOS Google Chrome 或 Linux 的 /usr/bin/chromium，也可设置 CHROME_PATH。

```sh
npm test
bash verify/standalone/local.sh
npm run verify
bash verify/standalone/compose.sh
bash verify/standalone/attachments.sh
```

## M6 独立性检查与恢复

- `npm run verify:independence` 检查独立入口的旧品牌、旧端口和前端固定外部地址。独立部署只使用 deploy/standalone 和 Dockerfile 指定的构建文件。
- `npm run verify` 包含三角色浏览器验证，检查测试、经营、标书和集成入口，对经营报表、成本和集成接口直接请求，并验证项目经理访问成本深链接时看不到成本页签。
- `npm run verify:restore` 在两个临时 Compose 项目中演练上传、容器重建、备份、拒绝覆盖、恢复和下载校验。运行前请清空外部集成环境变量。
- [Compose 备份恢复和日志操作](docs/M6-OPS.md)

## 许可证

[MIT](LICENSE)
