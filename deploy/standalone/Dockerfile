FROM node:22-bookworm-slim AS build
WORKDIR /app/backend
COPY backend/package*.json ./
RUN npm ci --no-audit --no-fund
COPY backend/tsconfig.json ./
COPY backend/src src
RUN npm run build && npm prune --omit=dev --no-audit
FROM node:22-bookworm-slim
WORKDIR /app/backend
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4273 WORKSPACE_UPLOAD_DIR=/app/uploads
COPY --from=build /app/backend/node_modules node_modules
COPY --from=build /app/backend/dist dist
COPY backend/package.json ./
COPY backend/db db
COPY web /app/web
RUN mkdir -p /app/uploads && chown node:node /app/uploads && chmod 0700 /app/uploads
USER node
EXPOSE 4273
CMD ["sh","-c","node dist/cli.js migrate && exec node dist/main.js"]
