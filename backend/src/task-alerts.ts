import type {DB} from './project-utils.js';
import type {PoolClient} from 'pg';
import {type Actor,fail} from './platform.js';
import {sendNotification} from './notifications.js';

// Recheck each recipient's current role and membership before dispatching.
export async function alertTask(db:PoolClient,actor:Actor,id:string,action:string,mentions:string[]=[],reply?:string){
  const rows=await recipients(db,id,mentions,reply);
  if(mentions.length){
    const valid=await db.query('SELECT member_id FROM project_members WHERE project_id=(SELECT project_id FROM tasks WHERE id=$1) AND member_id=ANY($2::uuid[])',[id,mentions]);
    if(valid.rowCount!==mentions.length||mentions.some(m=>!rows.some(r=>r.id===m)))fail(400,'提醒对象需要是有任务访问权限的项目成员');
  }
  for(const row of rows){
    const title=mentions.includes(row.id)?'有人在任务讨论中提到了你':reply===row.id?'有人回复了你的讨论':
      action==='task.comment'?'关注的任务有新讨论':action==='task.file'?'关注的任务有新附件':'关注的任务有更新';
    await sendNotification(db,{recipientId:row.id,senderId:actor.memberId,title,category:'task',targetType:'task',targetId:id,route:'#/task-detail/'+id});
  }
}

export async function recipients(db:DB,id:string,mentions:string[]=[],reply?:string,all=false){
  const {rows}=await db.query(`SELECT m.id FROM tasks t JOIN projects p ON p.id=t.project_id
    JOIN accounts a ON a.enabled JOIN members m ON m.id=a.member_id AND m.status='active'
    JOIN account_roles ar ON ar.account_id=a.id JOIN roles r ON r.code=ar.role_code
    LEFT JOIN project_members pm ON pm.project_id=p.id AND pm.member_id=m.id
    WHERE t.id=$1 AND p.archived_at IS NULL AND t.archived_at IS NULL
    AND (($4 AND pm.member_id IS NOT NULL) OR (NOT $4 AND (m.id=ANY($2::uuid[]) OR m.id=$3 OR EXISTS(
      SELECT 1 FROM task_watches w WHERE w.task_id=t.id AND w.member_id=m.id))))
    AND (r.data_scope='all' OR (r.data_scope='department' AND m.department_id=p.department_id)
      OR (r.data_scope IN ('project','self') AND pm.member_id IS NOT NULL))
    AND (r.data_scope<>'self' OR m.id=t.assignee_id OR EXISTS(
      SELECT 1 FROM task_participants tp WHERE tp.task_id=t.id AND tp.member_id=m.id))
    AND (SELECT count(*) FROM role_permissions rp WHERE rp.role_code=r.code AND permission_key IN ('project:view','task:view'))=2
    AND EXISTS(SELECT 1 FROM role_menus rm JOIN menus n ON n.key=rm.menu_key AND n.enabled
      WHERE rm.role_code=r.code AND rm.menu_key='tasks')`,[id,mentions,reply??null,all]);
  return rows;
}
