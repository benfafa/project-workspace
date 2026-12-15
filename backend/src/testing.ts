import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { type Actor, asObject, audit, fail, idOf, ok, requireAction, tx } from './platform.js';
import { activeMembers, canManage, checkManager, checkVersion, date, getProject, option, text } from './project-utils.js';

async function overview(db:PoolClient,actor:Actor,projectId:string){
  const p=await getProject(db,actor,projectId);
  const query=async(sql:string)=>(await db.query(sql,[projectId])).rows;
  const members=await query(`SELECT m.id,m.name FROM members m JOIN project_members pm ON pm.member_id=m.id
      WHERE pm.project_id=$1 AND m.status='active' ORDER BY m.name`);
  const plans=await query(`SELECT p.id,p.title,p.due,p.closed,m.name AS owner FROM qa_plans p
    JOIN members m ON m.id=p.owner_id WHERE p.project_id=$1 ORDER BY p.closed,p.created_at DESC`);
  const cases=await query(`SELECT c.id,c.title,c.steps,c.expected,c.version,c.plan_id AS "planId"
    FROM qa_cases c JOIN qa_plans p ON p.id=c.plan_id WHERE p.project_id=$1 ORDER BY c.created_at`);
  const runs=await query(`SELECT r.id,r.case_id AS "caseId",r.passed,r.actual,m.name AS tester,r.created_at AS "createdAt",
      d.id AS "defectId",d.version,d.status,d.severity,d.assignee_id AS "assigneeId",a.name AS assignee
    FROM qa_runs r JOIN qa_cases c ON c.id=r.case_id JOIN qa_plans p ON p.id=c.plan_id
    JOIN members m ON m.id=r.tester_id LEFT JOIN qa_defects d ON d.run_id=r.id
    LEFT JOIN members a ON a.id=d.assignee_id WHERE p.project_id=$1 ORDER BY r.sequence DESC`);
  const changes=await query(`SELECT x.defect_id AS "defectId",x.action,x.note,m.name AS actor,x.created_at AS "createdAt"
    FROM qa_changes x JOIN members m ON m.id=x.actor_id JOIN qa_defects d ON d.id=x.defect_id
    JOIN qa_runs r ON r.id=d.run_id JOIN qa_cases c ON c.id=r.case_id JOIN qa_plans p ON p.id=c.plan_id
    WHERE p.project_id=$1 ORDER BY x.id DESC`);
  return {members,plans,cases,runs,changes,manage:canManage(actor,p.manager_id)&&actor.actions.includes('qa:plan')};
}

export async function registerTesting(app:FastifyInstance,pool:Pool){
  const prefix='/api/v1/testing/:projectId';
  app.get<{Params:{projectId:string}}>(prefix,async req=>{
    requireAction(req.actor,'qa:view');
    return ok(await tx(pool,async db=>{
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      return overview(db,req.actor,idOf(req.params.projectId));
    }));
  });
  app.post<{Params:{projectId:string,action:string}}>(prefix+'/:action',async req=>{
    const actor=req.actor, input=asObject(req.body), {projectId,action}=req.params;
    requireAction(actor,'qa:view');
    const op=option(action,['plans','cases','close','run','assign','fix','retest'] as const);
    return ok(await tx(pool,async db=>{
      // One lock order for membership changes, case execution and plan closure.
      const project=await getProject(db,actor,projectId,true);
      await activeMembers(db,[actor.memberId]);
      if(['plans','cases','close'].includes(op))checkManager(actor,project,'qa:plan');
      else requireAction(actor,'qa:run');
      const title=()=>text(input.title,'标题');
      const owner=async()=>{
        const id=idOf(input.assigneeId,'负责人');
        await activeMembers(db,[id],project.id);
        return id;
      };
      async function record(id:string,detail:object={}){
        await audit(db,actor,'testing.'+op,id,{projectId,...detail});
        return {id,...detail};
      }
      if(op==='plans'){
        const {rows:[p]}=await db.query('INSERT INTO qa_plans(project_id,title,due,owner_id) VALUES ($1,$2,$3,$4) RETURNING id',
          [project.id,title(),date(input.due),actor.memberId]);
        return record(p.id);
      }
      const planId=idOf(input.planId);
      const {rows:[plan]}=await db.query('SELECT closed FROM qa_plans WHERE id=$1 AND project_id=$2',[planId,project.id]);
      if(!plan)fail(404,'找不到测试计划');
      if(plan.closed)fail(409,'计划已结束');
      if(op==='cases'){
        const {rows:[item]}=await db.query('INSERT INTO qa_cases(plan_id,title,steps,expected) VALUES ($1,$2,$3,$4) RETURNING id',
          [planId,title(),text(input.steps,'操作步骤',5000),text(input.expected,'预期结果',5000)]);
        return record(item.id);
      }
      if(op==='close'){
        const {rows:[status]}=await db.query(`SELECT count(*)::int AS total,
          bool_and(coalesce((SELECT passed FROM qa_runs r WHERE r.case_id=c.id ORDER BY sequence DESC LIMIT 1),false)
          AND NOT EXISTS(SELECT 1 FROM qa_defects d JOIN qa_runs r ON r.id=d.run_id WHERE r.case_id=c.id AND d.status!='closed')) AS ready
          FROM qa_cases c WHERE plan_id=$1`,[planId]);
        if(!status.total||!status.ready)fail(409,'请完成所有用例并关闭缺陷');
        await db.query('UPDATE qa_plans SET closed=true WHERE id=$1',[planId]);
        return record(planId);
      }
      const caseId=idOf(input.caseId);
      const {rows:[item]}=await db.query('SELECT version FROM qa_cases WHERE plan_id=$1 AND id=$2',[planId,caseId]);
      if(!item)fail(404,'找不到测试用例');
      const {rows:[defect]}=await db.query(`SELECT d.* FROM qa_defects d JOIN qa_runs r ON r.id=d.run_id
         WHERE r.case_id=$1 AND d.status!='closed'`,[caseId]);
      const note=text(input.note??'','处理说明',4000,op!=='assign');
      const log=(id:string,event:string,detail=note)=>db.query(
        'INSERT INTO qa_changes(defect_id,actor_id,action,note) VALUES ($1,$2,$3,$4)',[id,actor.memberId,event,detail]);
      async function execute(){
        if(typeof input.passed!=='boolean')fail(400,'请选择测试结果');
        await db.query('UPDATE qa_cases SET version=version+1 WHERE id=$1',[caseId]);
        const {rows:[run]}=await db.query('INSERT INTO qa_runs(case_id,tester_id,passed,actual) VALUES ($1,$2,$3,$4) RETURNING id',
          [caseId,actor.memberId,input.passed,note]);
        return run.id;
      }
      if(op==='run'){
        checkVersion(input,item);
        if(defect)fail(409,'已有未关闭的缺陷，请先处理或复测');
        const runId=await execute();
        if(input.passed)return record(runId,{caseId});
        const {rows:[bug]}=await db.query('INSERT INTO qa_defects(run_id,assignee_id,severity) VALUES ($1,$2,$3) RETURNING id',
          [runId,await owner(),option(input.severity??'medium',['high','medium','low'])]);
        await log(bug.id,'创建',note);
        return record(runId,{caseId,defectId:bug.id});
      }
      if(!defect||defect.id!==idOf(input.defectId))fail(404,'找不到待处理的缺陷');
      checkVersion(input,defect);
      if(op==='assign'){
        checkManager(actor,project,'qa:plan');
        const id=await owner();
        await db.query('UPDATE qa_defects SET assignee_id=$1,version=version+1 WHERE id=$2',[id,defect.id]);
        const {rows:[m]}=await db.query('SELECT name FROM members WHERE id=$1',[id]);
        await log(defect.id,'改派',m.name+' '+note);
        return record(defect.id,{assigneeId:id});
      }
      if(op==='fix'){
        if(actor.memberId!==defect.assignee_id)fail(403,'请由缺陷负责人提交修复');
        if(defect.status!=='open')fail(409,'该缺陷已提交修复');
      }else{
        if(defect.status!=='fixed')fail(409,'请先提交修复');
        await execute();
      }
      const status=op==='fix'?'fixed':input.passed?'closed':'open';
      await db.query('UPDATE qa_defects SET status=$1,version=version+1 WHERE id=$2',[status,defect.id]);
      await log(defect.id,status==='fixed'?'提交修复':status==='closed'?'复测通过':'重新打开');
      return record(defect.id,{status});
    }));
  });
}
