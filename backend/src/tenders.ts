import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { type Actor, asObject, audit, dateOf, fail, idOf, ok, requireAction, tx } from './platform.js';
import {
  type Body, type DB, accessArgs, activeMembers, canManage, canSeeProject, checkVersion,
  date, getProject, idsOf, option, text
} from './project-utils.js';
import { canSeeDocument } from './documents.js';

const resources = {
  tenders:{table:'tenders',view:'tender:view',edit:'tender:edit'},
  materials:{table:'tender_materials',view:'tender:view',edit:'material:edit'},
  maps:{table:'project_mindmaps',view:'mindmap:view',edit:'mindmap:edit'}
} as const;
type Kind = keyof typeof resources;
const final = ['won','lost','void'];
const transitions:Record<string,string[]> = {
  draft:['preparing','void'], preparing:['submitted','void'], submitted:['won','lost','void']
};
const titleOf=(v:unknown)=>text(v,'标题',300);
const bodyText=(v:unknown)=>text(v??'','正文',150000,false);
const value=(input:Body,key:string,def:unknown)=>input[key]===undefined?def:input[key];
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
const can=(actor:Actor,key:string)=>actor.actions.includes(key);
const requireOwner=(authorized:boolean)=>{
  if(!authorized)fail(403,'请由负责人或项目经理处理');
};

interface Common {
  id:string;projectId:string;projectName:string;managerId:string;createdBy:string;author:string;
  title:string;version:number;updatedAt:Date;canEdit:boolean;
}
interface Tender extends Common {
  code:string;ownerId:string;ownerName:string;customer:string;startDate:string|null;endDate:string;
  quote?:number|null;content:string;status:string;nextStatuses:string[];canAnalyze:boolean;
}
interface Material extends Common {category:string;content:string}
interface MapItem extends Common {description:string;revision:number}
type Item={tenders:Tender;materials:Material;maps:MapItem};

// Resource names are defined exclusively in this module. Apply identical visibility
// checks on lists, search, versions, and writes after the owning project is locked.
async function records<K extends Kind>(db:DB, actor:Actor, kind:K, id?:string, projectId?:string) {
  requireAction(actor,'project:view');
  requireAction(actor,resources[kind].view);
  const tender=kind==='tenders';
  const columns={
    tenders:`r.code,r.owner_id AS "ownerId",o.name AS "ownerName",r.customer,r.start_date AS "startDate",
      r.end_date AS "endDate",r.status ${can(actor,'cost:view')?',r.quote::float8 AS quote':''}${id?',r.content':''}`,
    materials:'r.category'+(id?',r.content':''),
    maps:`r.description,(SELECT max(v.revision) FROM project_mindmap_revisions v WHERE v.map_id=r.id) AS revision`
  };
  const result=await db.query<Common & Partial<Tender>>(`
    SELECT r.id,r.title,r.version,r.updated_at AS "updatedAt",r.created_by AS "createdBy",m.name AS author,
      p.id AS "projectId",p.name AS "projectName",p.manager_id AS "managerId",${columns[kind]}
    FROM ${resources[kind].table} r JOIN projects p ON p.id=r.project_id JOIN members m ON m.id=r.created_by
    ${tender?'JOIN members o ON o.id=r.owner_id':''}
    WHERE ${canSeeProject} AND r.archived_at IS NULL
      AND ($4::uuid IS NULL OR r.id=$4) AND ($5::uuid IS NULL OR p.id=$5)
      AND ($2<>'self' OR r.created_by=$1 ${tender?`OR r.owner_id=$1 OR EXISTS
        (SELECT 1 FROM tender_tasks a WHERE a.tender_id=r.id AND a.assignee_id=$1)`:''})
    ORDER BY r.updated_at DESC,r.id`,[...accessArgs(actor),id??null,projectId??null]);
  return result.rows.map(r=>{
    const owner=canManage(actor,r.managerId)||actor.memberId===(tender?r.ownerId:r.createdBy);
    const active=!final.includes(r.status??'');
    r.canEdit=can(actor,resources[kind].edit)&&owner&&active;
    if(tender){
      r.nextStatuses=transitions[r.status!]??[];
      r.canAnalyze=active&&owner&&can(actor,'tender:analyze');
    }
    return r as Item[K];
  });
}
export const listTenders=(db:DB,actor:Actor)=>records(db,actor,'tenders');
export const listMindmaps=(db:DB,actor:Actor)=>records(db,actor,'maps');

async function one<K extends Kind>(db:DB,actor:Actor,kind:K,id:string):Promise<Item[K]> {
  const row=(await records(db,actor,kind,idOf(id)))[0];
  if(!row)fail(404,'记录不存在或无权访问');
  return row;
}
async function locked<K extends Kind>(db:PoolClient,actor:Actor,kind:K,id:string,input:Body) {
  const row=await one(db,actor,kind,id);
  await getProject(db,actor,row.projectId,true);
  const fresh=await one(db,actor,kind,id);
  if(kind==='tenders'&&final.includes((fresh as Tender).status))fail(409,'标书已定案，仅允许查看历史');
  checkVersion(input,fresh);
  if(input.projectId!==undefined&&input.projectId!==fresh.projectId)fail(400,'不支持跨项目移动记录');
  return fresh;
}

async function files(db:DB,actor:Actor,kind:'materials'|'tenders',id:string) {
  if(!can(actor,'document:view'))return [];
  return (await db.query(`SELECT d.id,d.title,d.filename,d.sha256 FROM tender_files f JOIN documents d ON d.id=f.document_id
    WHERE f.${kind==='tenders'?'tender_id':'material_id'}=$4 AND f.removed_at IS NULL AND ${canSeeDocument}
    ORDER BY d.title,d.id`,[...accessArgs(actor),id])).rows;
}

async function setFiles(db:PoolClient,actor:Actor,kind:'materials'|'tenders',id:string,project:string,input:unknown) {
  if(input===undefined)return;
  requireAction(actor,'document:view');
  const ids=idsOf(input);
  const found=await db.query(`SELECT d.id FROM documents d WHERE d.id=ANY($5::uuid[]) AND ${canSeeDocument}
    AND (d.visibility='public' OR d.project_id=$4) ORDER BY d.id FOR SHARE OF d`,[...accessArgs(actor),project,ids]);
  if(found.rowCount!==ids.length)fail(400,'只能引用本项目文档或公开文档');
  const key=kind==='tenders'?'tender_id':'material_id';
  await db.query(`UPDATE tender_files SET removed_at=now() WHERE ${key}=$1 AND removed_at IS NULL AND NOT(document_id=ANY($2))`,[id,ids]);
  await db.query(`INSERT INTO tender_files(${key},document_id) SELECT $1,unnest($2::uuid[]) ON CONFLICT DO NOTHING`,[id,ids]);
}

function quoteOf(actor:Actor,input:Body,old?:Tender) {
  if(input.quote===undefined)return null;
  requireAction(actor,'cost:edit');
  if(old?.status==='submitted')fail(409,'已递交的报价已锁定');
  if(typeof input.quote!=='number'||!/^\d{1,12}(\.\d{1,2})?$/.test(String(input.quote)))fail(400,'报价以元为单位，最多两位小数');
  return input.quote;
}
async function saveTender(db:PoolClient,a:Actor,b:Body,p:string,old?:Tender) {
  const status=option(b.status??old?.status??'draft',['draft','preparing','submitted','won','lost','void']);
  if(old?old.status!==status&&!old.nextStatuses.includes(status):status!=='draft')fail(409,'请按投标流程更新状态');
  const code=text(value(b,'code',old?.code??''),'标书编号',64,!!old);
  const owner=idOf(value(b,'ownerId',old?.ownerId??a.memberId),'负责人');
  await activeMembers(db,[owner],p);
  const start=date(value(b,'startDate',old?.startDate));
  const end=dateOf(value(b,'endDate',old?.endDate));
  if(start&&end<start)fail(400,'截止日期不能早于开始日期');
  const args=[p,titleOf(value(b,'title',old?.title)),code,owner,status,start,end,
    text(value(b,'customer',old?.customer??''),'客户',200,false),bodyText(value(b,'content',old?.content)),quoteOf(a,b,old)];
  const r=old?await db.query(`UPDATE tenders SET title=$2,code=$3,owner_id=$4,status=$5,start_date=$6,end_date=$7,
    customer=$8,content=$9,quote=COALESCE($10,quote),updated_at=now(),version=version+1 WHERE project_id=$1 AND id=$11 RETURNING id`,[...args,old.id]):
    await db.query(`INSERT INTO tenders(project_id,title,code,owner_id,status,start_date,end_date,customer,content,quote,created_by)
      VALUES($1,$2,COALESCE(NULLIF($3,''),'TB-'||nextval('tender_reference')),$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,[...args,a.memberId]);
  const id=r.rows[0].id as string;
  if(b.materialIds!==undefined) {
    const ids=idsOf(b.materialIds);
    const allowed=await records(db,a,'materials',undefined,p);
    if(ids.some(id=>!allowed.some(row=>row.id===id)))fail(400,'素材不属于当前项目');
    await db.query('DELETE FROM tender_sources WHERE tender_id=$1',[id]);
    await db.query('INSERT INTO tender_sources(tender_id,project_id,material_id) SELECT $1,$2,unnest($3::uuid[])',[id,p,ids]);
  }
  await setFiles(db,a,'tenders',id,p,b.documentIds);
  return id;
}

async function saveMaterial(db:PoolClient,a:Actor,b:Body,p:string,old?:Material) {
  const args=[p,titleOf(value(b,'title',old?.title)),text(value(b,'category',old?.category),'分类',80),bodyText(value(b,'content',old?.content))];
  const result=old?await db.query(`UPDATE tender_materials SET title=$2,category=$3,content=$4,version=version+1,updated_at=now()
    WHERE project_id=$1 AND id=$5 RETURNING id`,[...args,old.id]):
    await db.query(`INSERT INTO tender_materials(project_id,title,category,content,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id`,[...args,a.memberId]);
  const id=result.rows[0].id as string;
  await setFiles(db,a,'materials',id,p,b.documentIds);
  if(!args[3]&&!(await db.query('SELECT 1 FROM tender_files WHERE material_id=$1 AND removed_at IS NULL',[id])).rowCount)
    fail(400,'请填写素材正文或关联文档');
  return id;
}

type Tree={id:string;title:string;note:string;children:Tree[]};
function validateTree(raw:unknown) {
  const seen=new Set<string>();
  function visit(x:unknown,depth:number):Tree {
    const n=asObject(x);
    if(depth>12||seen.size>=400)fail(400,'脑图最多 12 层、400 个节点');
    if(typeof n.id!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(n.id)||seen.has(n.id))fail(400,'节点标识无效或重复');
    seen.add(n.id);
    const list=n.children??[];
    if(!Array.isArray(list))fail(400,'子节点格式无效');
    return {id:n.id,title:text(n.title,'节点名称',120),note:text(n.note??'','节点备注',500,false),children:list.map(i=>visit(i,depth+1))};
  }
  return visit(raw,1);
}
async function saveMap(db:PoolClient,a:Actor,b:Body,p:string,old?:MapItem) {
  const args=[p,titleOf(value(b,'title',old?.title)),text(value(b,'description',old?.description??''),'说明',2000,false)];
  const result=old?await db.query(`UPDATE project_mindmaps SET title=$2,description=$3,updated_at=now(),version=version+1
    WHERE project_id=$1 AND id=$4 RETURNING id`,[...args,old.id]):
    await db.query(`INSERT INTO project_mindmaps(project_id,title,description,created_by) VALUES($1,$2,$3,$4) RETURNING id`,[...args,a.memberId]);
  const id=result.rows[0].id as string;
  if(!old||b.tree!==undefined||b.restoreRevision!==undefined) {
    let tree=value(b,'tree',{id:'root',title:String(args[1]).slice(0,120)});
    if(b.restoreRevision!==undefined){
      if(!old||!Number.isInteger(b.restoreRevision)||b.tree!==undefined)fail(400,'请选择要恢复的历史版本');
      const found=await db.query('SELECT tree FROM project_mindmap_revisions WHERE map_id=$1 AND revision=$2',[id,b.restoreRevision]);
      if(!found.rowCount)fail(404,'历史版本不存在');
      tree=found.rows[0].tree;
    }
    await db.query('INSERT INTO project_mindmap_revisions(map_id,revision,tree,created_by) VALUES($1,$2,$3,$4)',
      [id,(old?.revision??0)+1,validateTree(tree),a.memberId]);
  }
  return id;
}

async function save(db:PoolClient,a:Actor,kind:Kind,b:Body,id?:string) {
  requireAction(a,resources[kind].edit);
  requireAction(a,resources[kind].view);
  const old=id?await locked(db,a,kind,id,b):undefined;
  if(old)requireOwner(old.canEdit);
  const project=old?.projectId??(await getProject(db,a,idOf(b.projectId),true)).id;
  const key=kind==='maps'?await saveMap(db,a,b,project,old as MapItem):
    kind==='materials'?await saveMaterial(db,a,b,project,old as Material):
    await saveTender(db,a,b,project,old as Tender);
  await audit(db,a,kind+'.'+(b.restoreRevision?'restore':id?'update':'create'),key,
    {projectId:project,restoreRevision:b.restoreRevision,version:(old?.version??0)+1});
  return one(db,a,kind,key);
}
async function archive(db:PoolClient,a:Actor,kind:Kind,id:string,b:Body) {
  const row=await locked(db,a,kind,id,b);
  requireOwner(row.canEdit);
  if(kind==='materials'&&(await db.query(`SELECT 1 FROM tender_sources s JOIN tenders t ON t.id=s.tender_id
    WHERE s.material_id=$1 AND t.archived_at IS NULL LIMIT 1`,[row.id])).rowCount)fail(409,'素材仍在标书中使用，请先解除关联');
  await db.query(`UPDATE ${resources[kind].table} SET archived_at=now(),version=version+1 WHERE id=$1`,[row.id]);
  await audit(db,a,kind+'.archive',id);
  return {id};
}

const workFields=`w.id,w.kind,w.title,w.status,w.due_date AS "dueDate",w.assignee_id AS "assigneeId",m.name AS assignee,w.note,w.version`;
async function work(db:PoolClient,a:Actor,id:string,taskId:string|undefined,b:Body,remove=false) {
  const t=await locked(db,a,'tenders',id,b);
  const old=taskId?(await db.query(`SELECT ${workFields} FROM tender_tasks w JOIN members m ON m.id=w.assignee_id
    WHERE w.tender_id=$1 AND w.id=$2 FOR UPDATE OF w`,[t.id,idOf(taskId)])).rows[0]:null;
  if(taskId&&!old)fail(404,'标书任务或检查项不存在');
  if(!t.canEdit) {
    requireAction(a,'tender:task');
    if(!old||remove||old.assigneeId!==a.memberId||Object.keys(b).some(k=>!['version','note','status'].includes(k)))
      fail(403,'仅允许更新自己负责的进度与备注');
  }
  let key=taskId;
  if(remove)await db.query('DELETE FROM tender_tasks WHERE id=$1',[taskId]);
  else {
    const assignee=idOf(value(b,'assigneeId',old?.assigneeId??t.ownerId),'执行人');
    await activeMembers(db,[assignee],t.projectId);
    const args=[t.id,titleOf(value(b,'title',old?.title)),assignee,date(value(b,'dueDate',old?.dueDate)),
      option(value(b,'status',old?.status??'todo'),['todo','progress','done']),text(value(b,'note',old?.note??''),'备注',3000,false)];
    const r=old?await db.query(`UPDATE tender_tasks SET title=$2,assignee_id=$3,due_date=$4,status=$5,note=$6,version=version+1
      WHERE tender_id=$1 AND id=$7 RETURNING id`,[...args,taskId]):
      await db.query(`INSERT INTO tender_tasks(tender_id,title,assignee_id,due_date,status,note,kind)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[...args,option(b.kind??'task',['task','check'])]);
    key=r.rows[0].id;
  }
  await bump(db,t.id);
  await audit(db,a,'tender.task.'+(remove?'delete':old?'update':'create'),t.id,{taskId:key});
  return {id:key,version:t.version+1};
}
async function bump(db:PoolClient,id:string) {
  await db.query('UPDATE tenders SET version=version+1,updated_at=now() WHERE id=$1',[id]);
}

type Rule={name:string;points:number;keywords:string[];mode:'any'|'all'};
function positive(v:unknown,max:number,label:string) {
  if(typeof v!=='number'||!Number.isInteger(v)||v<1||v>max)fail(400,label+'须为 1 到 '+max+' 的整数');
  return v;
}
function ruleSet(input:unknown):Rule[] {
  if(!Array.isArray(input)||input.length===0||input.length>50)fail(400,'请设置 1 至 50 条规则');
  const names=new Set<string>();
  return input.map(raw=>{
    const row=asObject(raw);
    const name=text(row.name,'规则名称',100);
    if(names.has(name))fail(400,'规则名称不能重复');
    names.add(name);
    const words=row.keywords;
    if(!Array.isArray(words)||!words.length||words.length>20)fail(400,'每条规则应填写 1 至 20 个关键词');
    const keywords=[...new Set(words.map(s=>text(s,'关键词',60)))];
    return {name,points:positive(row.points,100,'分值'),keywords,mode:option(row.mode??'any',['any','all'] as const)};
  });
}
interface RuleRevision {revision:number;rules:Rule[]}
async function rules(db:DB,id:string) {
  return (await db.query<RuleRevision>(`SELECT h.revision,h.rules,h.created_at AS "createdAt",m.name AS author
    FROM tender_rules h JOIN members m ON m.id=h.created_by WHERE h.tender_id=$1 ORDER BY h.revision DESC`,[id])).rows;
}
async function changeRules(db:PoolClient,a:Actor,id:string,b:Body,preview=false) {
  const t=await locked(db,a,'tenders',id,b);
  requireOwner(t.canEdit);
  const history=await rules(db,id);
  const source=b.restoreRevision===undefined?null:history.find(r=>r.revision===b.restoreRevision);
  if(b.restoreRevision!==undefined&&!source)fail(404,'规则版本不存在');
  const next=ruleSet(source?.rules??b.rules);
  const prior=history[0]?.rules??[];
  if(preview) {
    const before=new Map(prior.map(rule=>[rule.name,rule]));
    const changed=(r:Rule)=>{
      const prev=before.get(r.name);
      return prev&&(prev.mode!==r.mode||prev.points!==r.points||JSON.stringify(prev.keywords)!==JSON.stringify(r.keywords));
    };
    return {
      added:next.filter(r=>!before.has(r.name)).map(r=>r.name),
      changed:next.filter(changed).map(r=>r.name),
      removed:prior.filter(r=>!next.some(n=>n.name===r.name)).map(r=>r.name),
      max:next.reduce((n,r)=>n+r.points,0)
    };
  }
  const revision=(history[0]?.revision??0)+1;
  await db.query('INSERT INTO tender_rules(tender_id,revision,rules,created_by) VALUES($1,$2,$3,$4)',[id,revision,JSON.stringify(next),a.memberId]);
  await bump(db,id);
  await audit(db,a,'tender.rules.save',id,{revision,restoredFrom:source?.revision});
  return {revision,rules:next,version:t.version+1};
}

async function settings(db:DB,lock=false) {
  return (await db.query('SELECT extraction,scoring,version FROM tender_settings WHERE singleton'+(lock?' FOR SHARE':''))).rows[0];
}
async function configure(db:PoolClient,a:Actor,b:Body) {
  requireAction(a,'tender:config');
  if(typeof b.extraction!=='boolean'||typeof b.scoring!=='boolean')fail(400,'开关值必须为布尔值');
  await db.query('SELECT 1 FROM tender_settings FOR UPDATE');
  checkVersion(b,await settings(db));
  await db.query('UPDATE tender_settings SET extraction=$1,scoring=$2,version=version+1',[b.extraction,b.scoring]);
  await audit(db,a,'tender.configure','tenders',{extraction:b.extraction,scoring:b.scoring});
  return settings(db);
}

// Only user-supplied plain text is processed. No remote URL, user-provided regex,
// external model, file path, or document storage credential enters this service.
function extract(content:string) {
  const lines=content.split(/[\r\n]+/).map(x=>x.trim()).filter(Boolean);
  const select=(pattern:RegExp)=>lines.filter(line=>pattern.test(line)).slice(0,20).map(line=>line.slice(0,240));
  return {
    lines:lines.length,characters:content.length,
    sections:[
      {name:'时间节点',lines:select(/截止|交付|开标|工期|期限|日期|\d{4}[-年/.]\d{1,2}/)},
      {name:'主体与联系',lines:select(/投标人|采购人|招标人|联系人|联系方式|电话|地址/)},
      {name:'资格与合规',lines:select(/资格|资质|证书|许可|签章|盖章|保证金|废标/)},
      {name:'技术与验收',lines:select(/功能|参数|技术|验收|实施|售后|运维|质量/)}
    ]
  };
}
function calculate(kind:string,b:Body,content:string,criteria:Rule[]) {
  if(kind==='extract')return extract(content);
  if(!criteria.length)fail(400,'请先配置评分规则');
  const values=b.scores;
  const manual=kind==='manual';
  if(manual&&(!Array.isArray(values)||values.length!==criteria.length))fail(400,'请为每项规则填写分数');
  const lower=content.toLowerCase();
  const details=criteria.map((r,i)=>{
    const matches=manual?[]:r.keywords.filter(word=>lower.includes(word.toLowerCase()));
    const hit=r.mode==='all'?matches.length===r.keywords.length:matches.length>0;
    const points=manual&&Array.isArray(values)?values[i]:(hit?r.points:0);
    if(!Number.isInteger(points)||points<0||points>r.points)fail(400,'得分须为 0 至各项满分的整数');
    return {name:r.name,points,max:r.points,matches};
  });
  return {total:details.reduce((n,x)=>n+x.points,0),max:details.reduce((n,x)=>n+x.max,0),details,
    note:manual?text(b.note??'','评分依据',2000):'按规则关键词进行字面匹配，需人工复核。'};
}
const resultColumns=`h.id,h.kind,h.tender_version AS "tenderVersion",h.rule_revision AS "ruleRevision",
 h.result,h.source_hash AS "sourceHash",h.created_at AS "createdAt",m.name AS author`;
async function analyze(db:PoolClient,a:Actor,id:string,b:Body) {
  const t=await locked(db,a,'tenders',id,b);
  requireOwner(t.canAnalyze);
  const kind=option(b.kind,['manual','extract','auto']);
  const switches=await settings(db,true);
  if(kind==='extract'&&!switches.extraction)fail(409,'本地文本解析未启用');
  if(kind==='auto'&&!switches.scoring)fail(409,'自动评分未启用');
  if(kind!=='manual'&&!t.content)fail(400,'请先填写或导入标书正文');
  const current=kind==='extract'?null:(await rules(db,id))[0];
  const result=calculate(kind,b,t.content,current?.rules??[]);
  const sourceHash=digest(t.content);
  const request=digest(JSON.stringify([kind,t.version,current?.revision,sourceHash,result,kind==='manual'?a.memberId:null]));
  const saved=await db.query(`INSERT INTO tender_results(tender_id,tender_version,rule_revision,kind,source_hash,request_hash,result,created_by)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id`,[id,t.version,current?.revision??null,kind,sourceHash,request,result,a.memberId]);
  if(saved.rowCount)await audit(db,a,'tender.'+kind,id,{resultId:saved.rows[0].id,version:t.version,revision:current?.revision});
  return (await db.query(`SELECT ${resultColumns} FROM tender_results h JOIN members m ON m.id=h.created_by
    WHERE h.tender_id=$1 AND h.request_hash=$2`,[id,request])).rows[0];
}


async function details(db:DB,a:Actor,kind:Kind,id:string,revision?:string) {
  const row=await one(db,a,kind,id);
  if(kind==='maps') {
    const versions=(await db.query(`SELECT v.revision,v.created_at AS "createdAt",m.name AS author FROM project_mindmap_revisions v
      JOIN members m ON m.id=v.created_by WHERE v.map_id=$1 ORDER BY v.revision DESC`,[id])).rows;
    const selected=revision?positive(Number(revision),2147483647,'版本号'):versions[0].revision;
    const found=await db.query('SELECT tree FROM project_mindmap_revisions WHERE map_id=$1 AND revision=$2',[id,selected]);
    if(!found.rowCount)fail(404,'历史版本不存在');
    return {...row,tree:found.rows[0].tree,versions,selected};
  }
  const documents=await files(db,a,kind,id);
  if(kind==='materials')return {...row,documents};
  const tasks=(await db.query(`SELECT ${workFields} FROM tender_tasks w JOIN members m ON m.id=w.assignee_id
    WHERE w.tender_id=$1 ORDER BY w.created_at,w.id`,[id])).rows;
  const materials=await records(db,a,'materials',undefined,row.projectId);
  const ids=(await db.query('SELECT material_id FROM tender_sources WHERE tender_id=$1',[id])).rows.map(r=>r.material_id);
  const results=(await db.query(`SELECT ${resultColumns} FROM tender_results h JOIN members m ON m.id=h.created_by
    WHERE h.tender_id=$1 ORDER BY h.created_at DESC,h.id`,[id])).rows;
  return {...row,tasks,documents,materials:materials.filter(m=>ids.includes(m.id)),rules:await rules(db,id),results,settings:await settings(db)};
}

export async function registerTenders(app:FastifyInstance,pool:Pool) {
  const root='/api/v1/tenders';
  const params=(req:FastifyRequest)=>req.params as Record<string,string>;
  const id=(req:FastifyRequest)=>idOf(params(req).id);
  const body=(req:FastifyRequest)=>asObject(req.body);
  app.get(root+'/settings',async req=>{
    requireAction(req.actor,'tender:config');
    return ok(await settings(pool));
  });
  app.put(root+'/settings',async req=>ok(await tx(pool,db=>configure(db,req.actor,body(req)))));

  for(const kind of ['tenders','materials','maps'] as const) {
    const path=kind==='tenders'?root:root+'/'+kind;
    app.get(path,async req=>{
      const q=req.query as Record<string,string>;
      return ok(await records(pool,req.actor,kind,undefined,q.projectId?idOf(q.projectId):undefined));
    });
    app.get(path+'/:id',async req=>ok(await details(pool,req.actor,kind,id(req),(req.query as Record<string,string>).revision)));
    app.post(path,async req=>ok(await tx(pool,db=>save(db,req.actor,kind,body(req)))));
    app.patch(path+'/:id',async req=>ok(await tx(pool,db=>save(db,req.actor,kind,body(req),id(req)))));
    app.post(path+'/:id/archive',async req=>ok(await tx(pool,db=>archive(db,req.actor,kind,id(req),body(req)))));
  }
  app.post(root+'/:id/tasks',async req=>ok(await tx(pool,db=>work(db,req.actor,id(req),undefined,body(req)))));
  app.patch(root+'/:id/tasks/:taskId',async req=>ok(await tx(pool,db=>work(db,req.actor,id(req),params(req).taskId,body(req)))));
  app.post(root+'/:id/tasks/:taskId/remove',async req=>ok(await tx(pool,db=>work(db,req.actor,id(req),params(req).taskId,body(req),true))));
  app.post(root+'/:id/rules/preview',async req=>ok(await tx(pool,db=>changeRules(db,req.actor,id(req),body(req),true))));
  app.post(root+'/:id/rules',async req=>ok(await tx(pool,db=>changeRules(db,req.actor,id(req),body(req)))));
  app.post(root+'/:id/results',async req=>ok(await tx(pool,db=>analyze(db,req.actor,id(req),body(req)))));
}
