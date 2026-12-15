FROM node:22-bookworm-slim
WORKDIR /app/mcp
COPY mcp/package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY mcp/http.mjs mcp/serve.mjs mcp/session.mjs mcp/tools.mjs ./
ENV NODE_ENV=production MCP_BIND_ALL=1
USER node
EXPOSE 4274
ENTRYPOINT ["node","serve.mjs"]
