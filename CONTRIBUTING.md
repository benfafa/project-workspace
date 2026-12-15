# 参与开发

请先搜索已有 Issue。报告权限绕过、数据泄露等问题时，使用[私密报告渠道](SECURITY.md)。

## 本地验证

使用普通用户运行 Node.js 22 和 PostgreSQL 17。确保 initdb、pg_ctl 和 psql 在 PATH 中。浏览器测试需要 Chrome 或 Chromium，可通过 CHROME_PATH 指定可执行文件。

```sh
npm --prefix backend ci
npm run verify:independence
npm run check
npm test
npm run verify
```

测试创建独立 PostgreSQL 临时集群。不要注入生产数据库地址、密码或外部集成凭据。涉及容器、存储或迁移时，再用 Docker Compose 运行 `npm run verify:restore`。

在根目录执行 `npm run build && DOC_SCREENSHOTS=1 node backend/test/browser.mjs`，可用模拟账号更新 docs/images 下的两张截图。运行 `DOC_SCREENSHOTS=1 node backend/test/demo-browser.mjs` 可更新项目概览截图。请检查画面后再提交。

## 提交变更

从最新 main 建立分支。一个 PR 聚焦一个问题，说明复现步骤、改动和实测结果。新增 API 应覆盖授权和拒绝场景，界面调整请附桌面和窄屏截图。数据库升级请新增迁移文件，已发布文件有校验值。提交前检查暂存区，避免附带运行数据、访问凭据和备份。
