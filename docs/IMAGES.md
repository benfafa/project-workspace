# v0.3.0 镜像部署

镜像标签为 `ghcr.io/benfafa/project-workspace:v0.3.0`。Linux amd64 对应常见 Intel / AMD 电脑和服务器，Linux arm64 对应 Apple Silicon 和 ARM64 服务器。镜像仅包含应用，数据库使用 postgres:17-alpine。

## 从 GitHub Release 获取应用镜像

下载 [v0.3.0](https://github.com/benfafa/project-workspace/releases/tag/v0.3.0) 的源码并解压，进入源码根目录。以下命令需要 Bash、curl、shasum 和 Docker Compose。在全新环境执行，数据库镜像仍需单独拉取。

```bash
set -e
base=https://github.com/benfafa/project-workspace/releases/download/v0.3.0
case "$(docker info --format '{{.Architecture}}')" in
  amd64|x86_64) arch=amd64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) echo '暂不支持该架构'; exit 1 ;;
esac
file=project-workspace-v0.3.0-linux-$arch.tar.gz
curl -fLO "$base/$file"
curl -fLO "$base/SHA256SUMS"
grep "  $file$" SHA256SUMS | shasum -a 256 -c -
docker load -i "$file"
docker pull postgres:17-alpine
```

有 GHCR 读取权限时也可直接执行 `docker pull ghcr.io/benfafa/project-workspace:v0.3.0`。如需离线部署，请额外准备数据库镜像。不要把镜像包、数据库密码或备份提交到仓库。

如需远程 AI 接入，使用同一架构的可选 MCP 镜像。沿用上方的 base 和 arch 变量。

```bash
mcp=project-workspace-mcp-v0.3.0-linux-$arch.tar.gz
curl -fLO "$base/$mcp"
grep "  $mcp$" SHA256SUMS | shasum -a 256 -c -
docker load -i "$mcp"
```

先完成工作台安装，再参考 [MCP Compose 配置](MCP-DOCKER.md) 启动网关。离线环境还需提前准备 PostgreSQL 镜像。

## 本机新安装

以下示例使用 Bash。将 POSTGRES_PASSWORD 持久保存到安全配置中，已有库必须沿用原密码。HTTP 示例仅限本机，公网部署请启用 HTTPS、设置 APP_ORIGIN 并恢复 COOKIE_SECURE=1。

```bash
export POSTGRES_PASSWORD="$(openssl rand -hex 32)"
export COOKIE_SECURE=0
compose=(docker compose -p workspace -f deploy/standalone/compose.yaml -f deploy/standalone/image.yaml)
"${compose[@]}" up -d --wait --no-build --pull never
"${compose[@]}" exec app node dist/cli.js admin operator 管理员
curl -fsS http://127.0.0.1:4273/readyz
```

## 从 v0.2.0 升级

先备份数据库和附件，参考[恢复手册](M6-OPS.md)。保留旧项目名、卷、外部配置和原数据库密码。加载新镜像后在上面的 compose 数组中把 workspace 换成原项目名，只执行 up 命令与健康检查。应用自动执行迁移 015 至 017，无需重新建管理员。核对登录、原有项目、附件和收藏读写。若需回退，请用备份在新项目恢复并使用对应版本镜像，避免直接用旧应用连接已升级的库。

开发者可在包含 v0.2.0 标签的 Git 仓库执行 `bash verify/standalone/upgrade.sh` 验证已加载的镜像。脚本仅操作新建的临时 Compose 项目。
