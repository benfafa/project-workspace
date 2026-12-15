import { createHash,randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { asObject,audit,fail,idOf,ok,tx } from './platform.js';
import { createTask } from './tasks.js';

const reads=new Set(['/me','/reports/dashboard','/projects','/projects/:id/members','/projects/:id/insights',
  '/tasks','/tasks/:id','/search','/notifications','/documents','/documents/:id/download','/mcp/access']);
const writes=new Set(['/tasks','/tasks/:id/discussions','/affairs','/timesheet','/mcp/preview','/mcp/confirm']);
export function permitted(scope:string,method:string,path:string){
  if(method==='GET')return reads.has(path);
  if(method==='POST'&&path==='/mcp/revoke-self')return true;
  return scope==='write'&&((method==='POST'&&writes.has(path))||(method==='PATCH'&&path==='/tasks/:id'));
}

export function registerMcp(app:FastifyInstance,pool:Pool){
  const base='/api/v1/mcp';
  app.post(base+'/tokens',async req=>ok(await tx(pool,async db=>{
    const {scope='read',days=30}=asObject(req.body);
    if(!['read','write'].includes(String(scope))||typeof scope!=='string'||typeof days!=='number'||!Number.isInteger(days)||days<1||days>90)
      fail(400,'令牌权限或期限无效');
    const token='pw_'+randomBytes(32).toString('base64url');
    const {rows:[info]}=await db.query(`INSERT INTO sessions(account_id,token_hash,csrf_token,expires_at,mcp_scope)
      VALUES($1,$2,'',now()+$3::int*interval '1 day',$4) RETURNING id,expires_at AS "expiresAt"`,
      [req.actor.id,createHash('sha256').update(token).digest('hex'),days,scope]);
    await audit(db,req.actor,'mcp.issue',info.id,{scope,days});
    return {...info,scope,token};
  })));
  app.get(base+'/tokens',async req=>ok((await pool.query(`SELECT id,mcp_scope AS scope,expires_at AS "expiresAt"
    FROM sessions WHERE account_id=$1 AND mcp_scope IS NOT NULL AND expires_at>now()`,[req.actor.id])).rows));
  for(const path of ['/revoke','/revoke-self']){
    app.post(base+path,async req=>ok(await tx(pool,async db=>{
      const id=path==='/revoke'?idOf(asObject(req.body).id):req.actor.mcpId;
      const result=await db.query('DELETE FROM sessions WHERE id=$1 AND account_id=$2 AND mcp_scope IS NOT NULL',[id,req.actor.id]);
      if(!result.rowCount)fail(404,'令牌不存在');
      await audit(db,req.actor,'mcp.revoke',String(id));
      return {revoked:true};
    })));
  }
  app.get(base+'/access',async req=>{
    if(!req.actor.mcpId)fail(403,'需要 MCP 令牌');
    return ok({scope:req.actor.mcpScope});
  });
  app.get(base+'/pending',async req=>ok((await pool.query(`SELECT p.id,p.summary,p.payload,p.expires_at AS "expiresAt"
    FROM mcp_previews p JOIN sessions s ON p.session_id=s.id WHERE s.account_id=$1 AND s.expires_at>now()
    AND NOT p.approved AND p.expires_at>now() ORDER BY p.expires_at DESC LIMIT 30`,[req.actor.id])).rows));
  app.post(base+'/approve',async req=>ok(await tx(pool,async db=>{
    const id=idOf(asObject(req.body).id);
    const result=await db.query(`UPDATE mcp_previews p SET approved=true FROM sessions s
      WHERE p.id=$1 AND s.id=p.session_id AND s.account_id=$2 AND s.expires_at>now()
      AND NOT p.approved AND p.expires_at>now()`,[id,req.actor.id]);
    if(!result.rowCount)fail(409,'该预览不可授权');
    await audit(db,req.actor,'mcp.approve',id);
    return {approved:true};
  })));
  for(const preview of [true,false]){
    app.post(base+(preview?'/preview':'/confirm'),async req=>ok(await tx(pool,async db=>{
      const actor=req.actor;
      if(actor.mcpScope!=='write')fail(403,'需要可写 MCP 令牌');
      const input=asObject(req.body);
      let items=input.tasks;
      if(preview){
        if(!Array.isArray(items)||items.length<1||items.length>30)fail(400,'每批允许 1 至 30 条任务');
        await db.query('DELETE FROM mcp_previews WHERE expires_at<=now()');
        await db.query('SAVEPOINT simulation');
      }else{
        const {rows:[row]}=await db.query(`DELETE FROM mcp_previews WHERE id=$1 AND session_id=$2
          AND approved AND expires_at>now() RETURNING payload`,[idOf(input.previewId),actor.mcpId]);
        if(!row)fail(409,'请在网页 MCP 面板授权，或检查预览是否已过期、已使用或不属于当前令牌');
        items=row.payload;
      }
      const results=[];
      for(const item of items as unknown[]){
        const t=await createTask(db,actor,asObject(item));
        results.push({id:preview?undefined:t.id,title:t.title,projectName:t.projectName,assignee:t.assignee,assigneeId:t.assigneeId,projectId:t.projectId});
      }
      if(preview){
        await db.query('ROLLBACK TO SAVEPOINT simulation');
        const {rows:[info]}=await db.query(`INSERT INTO mcp_previews(session_id,payload,summary) VALUES($1,$2,$3)
          RETURNING id AS "previewId",expires_at AS "expiresAt"`,[actor.mcpId,JSON.stringify(items),JSON.stringify(results)]);
        await audit(db,actor,'mcp.preview',info.previewId,{count:results.length});
        return {...info,tasks:items,resolved:results};
      }
      await audit(db,actor,'mcp.confirm',String(input.previewId),{count:results.length});
      return {created:results};
    })));
  }
}
