# 独立工作台运维

在仓库根目录执行。以下命令适用于项目自带的 Compose 配置、单应用实例、PostgreSQL 17 和本地上传卷。主机需要 Bash、Docker Compose 和 shasum。宿主机直接运行的 PostgreSQL 不使用本脚本。

## 备份

先用 `docker compose ls` 确认源项目名。沿用该项目的环境变量，包括 POSTGRES_PASSWORD。下例假定源项目名为 workspace。选择仓库外、仅管理员可访问的目录，预留足够空间。确保没有其他进程写入数据库或上传卷。

```bash
snapshot="$HOME/workspace-$(date +%Y%m%d-%H%M%S)"
bash deploy/standalone/snapshot.sh backup workspace "$snapshot"
docker compose -f deploy/standalone/compose.yaml -p workspace ps
```

备份会短暂停止应用，导出数据库和附件，生成 SHA256SUMS 后重新启动应用。异常中断后检查应用是否恢复，必要时用同一项目的 compose start app。只保留成功完成的快照。备份含账号、会话及私人文件，未加密，请加密后离机保存。版本、环境配置和密钥另行保管。

## 恢复到新项目

仅使用可信快照，校验和只能发现内容变化。选择从未使用过的项目名和空闲端口。恢复目标应用会保持停止。数据库包含旧集成开关和队列，测试副本启动前应隔离外网并移除真实凭据及端点，避免重复投递。

```bash
export WORKSPACE_PORT=4274
bash deploy/standalone/snapshot.sh restore workspace-recovered "$snapshot"
docker compose -f deploy/standalone/compose.yaml -p workspace-recovered up -d --wait
curl -fsS http://127.0.0.1:4274/readyz
```

按目标域名重新配置 APP_ORIGIN 和 HTTPS。核对原账号登录、项目、权限、附件下载和审计记录后再决定是否切换。保留原卷。失败时检查新项目日志，修复后换另一个空项目重试。线上切换前需冻结源端写入，快照完成后源应用会自动重启，需在入口继续维持维护状态并控制后台作业。

## 日志

应用及数据库容器各保留最多 5 个 10 MB 的 json-file 日志文件。已有容器重建后生效。使用以下命令检查最近错误，分享前去除敏感内容。

```bash
docker compose -f deploy/standalone/compose.yaml -p workspace logs --since 30m --tail 200 app db
```
