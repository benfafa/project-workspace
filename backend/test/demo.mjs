// Each preview owns its cluster, uploads and credentials. No external pool is accepted.
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { tx } from '../dist/platform.js';
import { cluster } from './cluster.mjs';
import { migrate } from '../dist/database.js';
import { createAdmin,insertAccount } from '../dist/identity.js';
import { createApp } from '../dist/app.js';

export async function demo(){
  for(const key of Object.keys(process.env)){
    if(key.startsWith('CONNECTOR_')||['APP_ORIGIN','DATABASE_URL','WORKSPACE_UPLOAD_DIR'].includes(key))delete process.env[key];
  }
  process.env.COOKIE_SECURE='0';
  const pg=await cluster();
  const password=randomBytes(14).toString('hex');
  let app;
  const close=async()=>{try{await app?.close();}finally{await pg.close();}};
  try{
    await migrate(pg.pool);
    await createAdmin(pg.pool,'demo',password,'林澄');
    await pg.pool.query(`
      DO $$
      DECLARE
        lead_id uuid := (SELECT id FROM members);
        dept uuid;
        people uuid[];
        pid uuid;
        tid uuid;
        titles text[] := ARRAY['确认业务范围','设计交互原型','完成数据迁移演练','联调核心接口','核对移动端布局','补充导出用例','整理发布说明','安排上线复核'];
        owners int[] := ARRAY[1,2,3,1,2,3,1,4];
        days int[] := ARRAY[-8,-6,-4,-1,0,2,4,6];
        phases text[] := ARRAY['completed','completed','completed','in_progress','in_progress','submitted','pending','pending'];
        names text[] := ARRAY['星港 · 客户服务台','青禾 · 移动巡检','云帆 · 供应商门户'];
      BEGIN
        INSERT INTO departments(name) VALUES ('产品研发部') RETURNING id INTO dept;
        UPDATE members SET department_id=dept WHERE id=lead_id;
        INSERT INTO members(name,department_id) VALUES ('苏禾',dept),('沈砚',dept),('顾宁',dept);
        SELECT array_agg(id ORDER BY id=lead_id DESC,name) INTO people FROM members;
        FOR i IN 1..3 LOOP
          INSERT INTO projects(code,name,department_id,manager_id,created_by,start_date,end_date,description)
          VALUES ('DEMO-00'||i,names[i],dept,lead_id,lead_id,current_date-14,current_date+12,'演示项目 · 从需求评审到交付验收')
          RETURNING id INTO pid;
          INSERT INTO project_members(project_id,member_id) SELECT pid,unnest(people);
          INSERT INTO milestones(project_id,name,owner_id,end_date,status) VALUES
            (pid,'需求冻结',lead_id,current_date-8,'completed'),
            (pid,'集成验证',people[2],current_date+3,'in_progress'),
            (pid,'交付验收',lead_id,current_date+12,'pending');
          FOR j IN 1..8 LOOP
            INSERT INTO tasks(project_id,title,assignee_id,created_by,start_date,end_date,due,status,progress,estimated_minutes,priority,created_at)
            VALUES (pid,titles[j],people[owners[j]],lead_id,current_date+days[j]-3,current_date+days[j]+i-1,current_date+days[j]+i-1,
              CASE WHEN j<i+3 THEN 'completed' ELSE phases[j] END,
              CASE WHEN j<i+3 THEN 100 ELSE (ARRAY[100,100,100,65,35,90,0,0])[j] END,
              480,CASE WHEN j=4 THEN 'high' ELSE 'medium' END,now()-(15-j)*interval '1 day') RETURNING id INTO tid;
            INSERT INTO task_events(task_id,actor_id,action,detail,created_at)
              SELECT id,lead_id,'task.create','{}',created_at FROM tasks WHERE id=tid;
            INSERT INTO task_events(task_id,actor_id,action,detail,created_at)
              SELECT id,assignee_id,'task.status_changed',
                jsonb_build_object('previousStatus','pending','status',status,'previousProgress',0,'progress',progress),
                now()-(7-j)*interval '1 day' FROM tasks WHERE id=tid AND status<>'pending';
            IF j<=4 THEN
              INSERT INTO time_entries(task_id,member_id,work_date,minutes,description,status)
              VALUES(tid,people[owners[j]],current_date+days[j],240,titles[j],'draft');
            END IF;
          END LOOP;
        END LOOP;
      END $$;
    `);
    await tx(pg.pool,async db=>{
      const member=(await db.query("SELECT id FROM members WHERE name='苏禾'")).rows[0];
      await insertAccount(db,member.id,{username:'partner',password,roleCode:'member'});
    });
    app=await createApp(pg.pool,false,{uploadDir:join(pg.dir,'uploads')});
    const url=await app.listen({host:'127.0.0.1',port:0});
    return {url,password,close,dir:pg.dir};
  }catch(error){await close();throw error;}
}
