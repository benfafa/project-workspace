import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { Pool, types } from 'pg';
import { tx } from './platform.js';

// A calendar date is independent of the process timezone.
types.setTypeParser(1082, value => value);
export function openPool(connectionString = process.env.DATABASE_URL): Pool {
  if (!connectionString && !(process.env.PGHOST && process.env.PGDATABASE)) {
    throw new Error('请设置独立数据库 DATABASE_URL，或指定 PGHOST 与 PGDATABASE');
  }
  const pool = new Pool({
    connectionString, max: 12, connectionTimeoutMillis: 3500, idleTimeoutMillis: 30000,
    application_name: 'project-workspace', statement_timeout: 15000,
    options: '-c timezone=Asia/Shanghai -c lock_timeout=5000'
  });
  pool.on('error', e => console.error('数据库连接断开', e.name));
  return pool;
}

async function migrations() {
  const dir = new URL('../db/migrations/', import.meta.url);
  const files = (await readdir(dir)).filter(x => /^\d+_[\w-]+\.sql$/.test(x)).sort();
  if (!files.length) throw new Error('未找到数据库迁移文件');
  return Promise.all(files.map(async file => {
    const sql = await readFile(new URL(file,dir),'utf8');
    return {file, sql, digest: createHash('sha256').update(sql).digest('hex')};
  }));
}

export async function migrate(pool:Pool) {
  const entries = await migrations();
  return tx(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock(719453091)');
    await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied:string[] = [];
    for(const entry of entries) {
      const previous=(await db.query('SELECT checksum FROM schema_migrations WHERE name=$1',[entry.file])).rows[0];
      if (previous) {
        if (previous.checksum!==entry.digest) throw new Error('已应用的迁移文件发生变化 '+entry.file+'，请使用新的增量迁移');
        continue;
      }
      await db.query(entry.sql);
      await db.query('INSERT INTO schema_migrations(name,checksum) VALUES ($1,$2)', [entry.file,entry.digest]);
      applied.push(entry.file);
    }
    return applied;
  });
}

export async function assertMigrated(pool:Pool) {
  const entries=await migrations();
  const existing=await pool.query('SELECT name,checksum FROM schema_migrations');
  const index=new Map(existing.rows.map(r=>[r.name,r.checksum]));
  if(entries.some(e=>index.get(e.file)!==e.digest)) throw new Error('数据库版本不匹配，请检查迁移');
}
