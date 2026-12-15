# 用 Docker Compose 运行 MCP

已有工作台沿用原部署目录、Compose 项目名与数据库密码，升级前备份。新部署请先按工作台部署说明设置 POSTGRES_PASSWORD 并初始化管理员。以下命令在仓库根目录运行。

## 从源码启动

```sh
cd deploy/standalone
docker compose -f compose.yaml -f mcp.yaml up -d --build --wait
docker compose -f compose.yaml -f mcp.yaml ps
```

基础 compose.yaml 保持原样。叠加 mcp.yaml 会重建 app 容器以映射端口，应用可能短时中断。MCP 容器与 app 共用网络命名空间，通过回环地址访问后端。主机只发布 127.0.0.1 上的工作台与 MCP 端口。MCP 不挂载上传目录，不接收数据库密码或个人令牌。

客户端连接 `http://127.0.0.1:4274/mcp`，使用个人 Bearer 令牌。未携带令牌的 POST 应返回 401。跨设备请使用 [HTTPS 反向代理](MCP.md)，保留代理到网关的回环 Host。网关健康检查验证认证入口，app 健康检查验证后端就绪。

默认仅开放读取工具。在 Compose 的 .env 中设 MCP_WRITE=1 并重新执行启动命令可允许写入，仍受令牌和账号授权限制。MCP_PORT 可修改主机映射端口。停用 MCP 可在相同目录与项目名下运行以下命令，保留数据卷。

```sh
docker compose -f compose.yaml -f mcp.yaml stop mcp
docker compose -f compose.yaml -f mcp.yaml rm -f mcp
docker compose -f compose.yaml up -d --wait
```

## 使用发布镜像

仅适用于已同时发布两个镜像的版本。v0.2.0 不含 MCP。先将 VERSION 设置为已发布的同一版本标签，在 deploy/standalone 下执行以下命令。

```sh
export VERSION=v0.3.0
export WORKSPACE_IMAGE="ghcr.io/benfafa/project-workspace:${VERSION:?请指定版本标签}"
export MCP_IMAGE="ghcr.io/benfafa/project-workspace-mcp:$VERSION"
docker compose -f compose.yaml -f image.yaml -f mcp.yaml -f mcp-image.yaml up -d --no-build --wait
```

发布工作流同时生成 amd64 和 arm64 镜像及离线包。离线部署须提前加载对应平台的两个镜像和 PostgreSQL 镜像。
