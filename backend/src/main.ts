import { openPool, assertMigrated } from './database.js';
import { createApp } from './app.js';

const pool=openPool();
try {
  await assertMigrated(pool);
  const app=await createApp(pool, true);
  const server=await app.listen({ host:process.env.HOST || '127.0.0.1', port:Number(process.env.PORT || 4273) });
  console.log('工作台已启动 '+server);
  let exiting=false;
  async function stop() {
    if (exiting) return;
    exiting=true;
    try { await app.close(); } finally { await pool.end(); }
  }
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
} catch(e) {
  console.error('启动失败，请检查数据库连接和迁移', (e as Error).message);
  await pool.end();
  process.exitCode=1;
}
