import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash,randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {cluster} from './cluster.mjs';
import {assertMigrated,migrate} from '../dist/database.js';
import {createAdmin} from '../dist/identity.js';

test('M3 已有数据升级，默认不启动外部集成，不变更已有角色授权',async t=>{
  const pg=await cluster();
  t.after(()=>pg.close());
  const {pool}=pg;
  await pool.query('CREATE TABLE schema_migrations(name text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
  for(const name of ['001_identity.sql','002_projects.sql','003_affairs.sql','004_collaboration.sql']){
    const sql=await readFile(new URL('../db/migrations/'+name,import.meta.url),'utf8');
    await pool.query(sql);
    await pool.query('INSERT INTO schema_migrations(name,checksum) VALUES($1,$2)',[name,createHash('sha256').update(sql).digest('hex')]);
  }
  await createAdmin(pool,'operator',randomBytes(16).toString('hex'),'管理员');
  await pool.query("DELETE FROM role_permissions WHERE role_code='member' AND permission_key='task:edit'");
  const member=(await pool.query('SELECT id FROM members')).rows[0].id;
  const project=(await pool.query("INSERT INTO projects(name,code,manager_id,created_by,budget) VALUES('升级前项目','ABC',$1,$1,10110.89) RETURNING id",[member])).rows[0].id;
  await pool.query("INSERT INTO requirements(project_id,title,code,proposer_id) VALUES($1,'升级前需求','REQ-1',$2)",[project,member]);
  const snapshot=async()=> (await pool.query('SELECT p.id,p.name,p.budget,r.title,r.proposer_id FROM projects p JOIN requirements r ON r.project_id=p.id')).rows;
  const before=await snapshot();
  const [a,b]=await Promise.all([migrate(pool),migrate(pool)]);
  assert.equal(Math.min(a.length,b.length),0);
  assert.ok(a.length+b.length>=4);
  await assertMigrated(pool);
  assert.deepEqual(await snapshot(),before);
  assert.equal((await pool.query("SELECT 1 FROM role_permissions WHERE role_code='member' AND permission_key='task:edit'")).rowCount,0);
  assert.equal((await pool.query('SELECT 1 FROM connector_settings WHERE enabled')).rowCount,0);
  for(const table of ['qa_plans','project_expenses','portfolios','project_templates','tenders','project_mindmaps','connector_jobs']){
    assert.equal((await pool.query('SELECT 1 FROM '+table)).rowCount,0);
  }
});
