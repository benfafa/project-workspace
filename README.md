# 独立项目工作台

单工作区 Web 应用。Node.js 22、TypeScript、Fastify、PostgreSQL 17，浏览器使用原生 JavaScript。应用只发布 `web/` 和 `backend/` 的运行文件。首次迁移仅预置角色、权限、菜单、字典和设置，成员、账号与业务表为空。无需配置 TeamPM 或导入旧数据。

当前覆盖组织、账号、角色、系统配置、工作项字段、项目、里程碑、版本、任务、排期、个人事务、工时审批、搜索和总览。M3 已增加需求评审、周报、通知、文档附件、PRD、知识、公告和评价，详见[M3 验收记录](docs/M3-ACCEPTANCE.md)。M4 和 M5 增加了测试与缺陷管理、成本与资源报表、组合和模板、标书、脑图、事件自动化与可选外部服务。见[M4/M5 使用与验收说明](docs/M4-M5-ACCEPTANCE.md)和[集成设置](docs/CONNECTORS.md)。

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
