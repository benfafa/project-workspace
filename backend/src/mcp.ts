import { createHash,randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { asObject,audit,fail,idOf,ok,tx } from './platform.js';
import { createTask } from './tasks.js';

import { tools,restricted,effective,perform,allowedProject,checkFields,taskFields } from './mcp-policy.js';
import { getProject } from './project-utils.js';
export {authorizeMcp} from './mcp-policy.js';

export function registerMcp(app:FastifyInstance,pool:Pool){
  const base='/api/v1/mcp';
  app.get(base+'/settings',async req=>ok({approval:req.actor.mcpApproval,tools,restricted}));
  app.post(base+'/settings',async req=>ok(await tx(pool,async db=>{
    const {approval}=asObject(req.body);
    if(approval!=='batch'&&approval!=='all')fail(400,'无效的审批策略');
    await db.query('UPDATE accounts SET mcp_approval=$1 WHERE id=$2',[approval,req.actor.id]);
    await audit(db,req.actor,'mcp.settings',req.actor.id,{approval});
    return {approval};
  })));
  app.get(base+'/history',async req=>{
    const q=asObject(req.query);
    const page=Number(q.page??1);
    if(!Number.isSafeInteger(page)||page<1||page>100000)fail(400,'页码无效');
    const {rows}=await pool.query(`SELECT created_at AS at,action,target,detail->>'tokenId' AS "tokenId",
      detail->>'projectId' AS "projectId" FROM audit_events WHERE account_id=$1
      AND (action LIKE 'mcp.%' OR detail->>'source'='mcp')
      AND ($2::text IS NULL OR detail->>'tokenId'=$2)
      AND ($3::text IS NULL OR detail->>'projectId'=$3)
      AND strpos(lower(action),lower($4))>0 ORDER BY id DESC LIMIT 31 OFFSET $5`,
      [req.actor.id,q.tokenId?idOf(q.tokenId):null,q.projectId?idOf(q.projectId):null,String(q.action??'').slice(0,100),(page-1)*30]);
    return ok({items:rows.slice(0,30),hasMore:rows.length>30});
  });
  app.post(base+'/execute',async req=>ok(await tx(pool,async db=>{
    const actor=req.actor;
    const id=idOf(asObject(req.body).previewId);
    const {rows:[row]}=await db.query(`DELETE FROM mcp_previews WHERE id=$1 AND session_id=$2
      AND operation<>'batch' AND approved AND expires_at>now() RETURNING operation,summary,payload`,[id,actor.mcpId]);
    if(!row)fail(409,'审批尚未通过、已过期或已执行');
    if(!effective(actor).includes(row.operation))fail(403,'令牌无此权限');
    if(row.summary.projectId){
      allowedProject(actor,row.summary.projectId);
      actor.mcpProject=row.summary.projectId;
    }
    const result=await perform(db,actor,row.operation,row.payload,row.summary);
    await audit(db,actor,'mcp.execute',id,{operation:row.operation});
    return result;
  })));
  app.post(base+'/tokens',async req=>ok(await tx(pool,async db=>{
    const {scope='read',days=30}=asObject(req.body);
    if((scope!=='read'&&scope!=='write')||typeof days!=='number'||!Number.isInteger(days)||days<1||days>90)
      fail(400,'令牌权限或期限无效');
    const {projects,tools:requested}=asObject(req.body);
    if(projects!==undefined&&(!Array.isArray(projects)||!projects.length||projects.length>100))fail(400,'请选择 1 至 100 个项目');
    const ids=Array.isArray(projects)?projects.map(v=>idOf(v)):null;
    for(const id of ids??[])await getProject(db,req.actor,id);
    const available=effective({...req.actor,mcpScope:scope,mcpProjects:ids});
    if(requested!==undefined&&(!Array.isArray(requested)||!requested.length||
      requested.some(name=>!tools.includes(name)||!available.includes(name))))fail(400,'工具列表与权限或项目范围不匹配');
    if(Array.isArray(requested)&&requested.includes('preview_tasks')!==requested.includes('confirm_tasks'))
      fail(400,'批量预览和提交需同时授权');
    const token='pw_'+randomBytes(32).toString('base64url');
    const {rows:[info]}=await db.query(`INSERT INTO sessions(account_id,token_hash,csrf_token,expires_at,mcp_scope,mcp_projects,mcp_tools)
      VALUES($1,$2,'',now()+$3::int*interval '1 day',$4,$5,$6) RETURNING id,expires_at AS "expiresAt"`,
      [req.actor.id,createHash('sha256').update(token).digest('hex'),days,scope,ids,requested??null]);
    await audit(db,req.actor,'mcp.issue',info.id,{scope,days,tokenId:info.id,projects:ids,tools:requested});
    return {...info,scope,token};
  })));
  app.get(base+'/tokens',async req=>ok((await pool.query(`SELECT id,mcp_scope AS scope,mcp_projects AS projects,mcp_tools AS tools,expires_at AS "expiresAt"
    FROM sessions WHERE account_id=$1 AND mcp_scope IS NOT NULL AND expires_at>now()`,[req.actor.id])).rows));
  for(const path of ['/revoke','/revoke-self']){
    app.post(base+path,async req=>ok(await tx(pool,async db=>{
      const id=path==='/revoke'?idOf(asObject(req.body).id):req.actor.mcpId;
      const result=await db.query('DELETE FROM sessions WHERE id=$1 AND account_id=$2 AND mcp_scope IS NOT NULL',[id,req.actor.id]);
      if(!result.rowCount)fail(404,'令牌不存在');
      await audit(db,req.actor,'mcp.revoke',String(id),{tokenId:id});
      return {revoked:true};
    })));
  }
  app.get(base+'/access',async req=>{
    if(!req.actor.mcpId)fail(403,'需要 MCP 令牌');
    return ok({scope:req.actor.mcpScope,approval:req.actor.mcpApproval,tools:effective(req.actor),projects:req.actor.mcpProjects});
  });
  app.get(base+'/pending',async req=>ok((await pool.query(`SELECT p.id,p.operation,p.summary,p.payload,p.expires_at AS "expiresAt"
    FROM mcp_previews p JOIN sessions s ON p.session_id=s.id WHERE s.account_id=$1 AND s.expires_at>now()
    AND NOT p.approved AND p.expires_at>now() ORDER BY p.expires_at DESC LIMIT 30`,[req.actor.id])).rows));
  app.post(base+'/approve',async req=>ok(await tx(pool,async db=>{
    const id=idOf(asObject(req.body).id);
    const {rows:[row]}=await db.query(`SELECT p.*,s.mcp_projects FROM mcp_previews p JOIN sessions s ON s.id=p.session_id
      WHERE p.id=$1 AND s.account_id=$2 AND s.expires_at>now() AND NOT p.approved AND p.expires_at>now() FOR UPDATE OF p`,[id,req.actor.id]);
    if(!row)fail(409,'该预览不可授权');
    const {tasks}=asObject(req.body);
    if(tasks!==undefined){
      if(row.operation!=='batch'||!Array.isArray(tasks)||tasks.length!==row.payload.length)fail(400,'只能修改原批次任务');
      await db.query('SAVEPOINT validation');
      for(const [index,item] of tasks.entries()){
        const input=asObject(item);
        checkFields(input,taskFields);
        const project=idOf(input.projectId);
        if(project!==row.summary[index].projectId||(row.mcp_projects&&!row.mcp_projects.includes(project)))fail(403,'不能更换目标项目');
        await createTask(db,req.actor,input);
      }
      await db.query('ROLLBACK TO SAVEPOINT validation');
    }
    await db.query('UPDATE mcp_previews SET approved=true,payload=$2 WHERE id=$1',[id,JSON.stringify(tasks??row.payload)]);
    await audit(db,req.actor,'mcp.approve',id,{tokenId:row.session_id,edited:tasks!==undefined,projectId:row.summary.projectId});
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
          AND operation='batch' AND approved AND expires_at>now() RETURNING payload`,[idOf(input.previewId),actor.mcpId]);
        if(!row)fail(409,'请在网页 MCP 面板授权，或检查预览是否已过期、已使用或不属于当前令牌');
        items=row.payload;
      }
      const results=[];
      for(const item of items as unknown[]){
        const input=asObject(item);
        checkFields(input,taskFields);
        allowedProject(actor,idOf(input.projectId));
        const t=await createTask(db,actor,input);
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
