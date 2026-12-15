# Project Workspace

[Connect an AI assistant via MCP](docs/MCP.md) · Optional in v0.3.0. Read-only by default. Setup guide in Chinese.

[中文](README.md) · [Contributing](CONTRIBUTING.md) · [Report a vulnerability privately](https://github.com/benfafa/project-workspace/security/advisories/new)

A self-hosted, single-workspace project management app with a Chinese interface. Built with TypeScript, Fastify, PostgreSQL and vanilla JavaScript. Plan milestones, assign tasks, review timesheets, track costs and manage defects from the first failed test through retesting.

![Task board with synthetic test data](docs/images/tasks.png)

## v0.4.0 in development

Link repositories to projects, connect signed GitHub events to tasks, claim unassigned work and prepare weekly drafts via MCP. [Setup guide in Chinese](docs/DEVELOPMENT.md). Requires migration 018 on the development branch.

## v0.3.0 · Team collaboration and AI assistants

This release adds task watches, mentions, replies, attachments, a filtered inbox with bulk read actions, activity history filters, and per-account dashboard preferences. Demo users demo and partner share the generated temporary password. The published v0.2.0 images do not include migrations 015–017 or these features. The MCP panel supports scoped tokens, per-account write approvals, editable batches, audit filters and client setup. See [optional MCP container](docs/MCP-DOCKER.md).

## Project tracking and images

Star projects and revisit recently opened projects from the dashboard. Project details include a timeline of 30 visible events per page and 14-day charts for new tasks, completions and logged hours. Hours include drafts and exclude rejected entries.

Download the Linux amd64 or arm64 Docker archive and SHA256SUMS from [v0.3.0](https://github.com/benfafa/project-workspace/releases/tag/v0.3.0). Verify the archive and import it using docker load. See the [image deployment guide](docs/IMAGES.md).

## Shortcuts

Press Ctrl+K or Command+K to find a menu or record. Use the arrow keys and Enter to navigate. Open a task from the board to edit or comment in the side panel, then press Escape to return. Project cards share filters with list and Gantt views.

## Try the demo

With Node.js 22 and PostgreSQL 17 tools on PATH, run `npm --prefix backend ci` and then `npm run demo` from the cloned repository. Use the local URL and temporary password printed in the terminal to sign in as demo. The preview creates three fictional projects in an isolated temporary cluster. Press Ctrl+C to stop it and discard changes. Regular installations still start empty.

![Project overview](docs/images/project.png)

## Run locally

Use Node.js 22, npm and PostgreSQL 17 on Linux or macOS as a non-root user. Put initdb, pg_ctl and psql on your PATH. The following commands create a private local database.

```sh
git clone https://github.com/benfafa/project-workspace.git
cd project-workspace
unset DATABASE_URL
npm run setup
npm run admin -- operator Administrator
npm start
```

Enter a password twice when prompted. Open [the local workspace](http://127.0.0.1:4273) and sign in as operator. There are no default users or demo records. External integrations are disabled by default.

## Try Docker Compose locally

From the repository root, use a new project and save the generated database password securely for subsequent starts.

```sh
export COMPOSE_FILE=deploy/standalone/compose.yaml
export POSTGRES_PASSWORD="$(openssl rand -hex 32)"
export COOKIE_SECURE=0
docker compose up -d --build --wait
docker compose exec app node dist/cli.js admin operator Administrator
```

Use secure cookies and HTTPS for deployment. Set APP_ORIGIN to the public origin. Store backups of both the database and uploads off-host. See the [operations guide in Chinese](docs/M6-OPS.md).

## Tests

Run `npm --prefix backend ci`, then `npm test` for isolated PostgreSQL tests. Use `npm run verify` with CHROME_PATH set to a Chrome executable for browser tests. The Compose recovery drill runs with `npm run verify:restore`.

[MIT License](LICENSE)
