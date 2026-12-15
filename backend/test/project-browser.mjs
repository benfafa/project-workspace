import assert from 'node:assert/strict';

async function save(page,path,method='POST') {
  const form=page.locator('#page-form');
  const response=page.waitForResponse(r=>r.request().method()===method&&r.url().endsWith('/api/v1'+path));
  await form.locator('[type=submit]').click();
  const {code,data,message}=await (await response).json();
  assert.equal(code,200,message);
  await form.waitFor({state:'hidden'});
  return data;
}

export async function projectFlow(page,memberPage,base) {
  const name='交付验收项目',title='跨月联调',startDate='2028-02-28',endDate='2028-03-01';
  await page.goto(base+'/#/projects');
  await page.click('[data-action=new-project]');
  const form=page.locator('#page-form');
  assert.equal(await form.locator('[name=budget]').count(),0);
  await form.locator('[name=name]').fill(name);
  await form.locator('[name=startDate]').fill(startDate);
  await form.locator('[name=endDate]').fill('2028-03-31');
  const project=await save(page,'/projects');
  const projectId=project.id;
  assert.equal(project.manager,'张经理');
  await page.getByRole('link',{name,exact:true}).click();
  await page.getByRole('link',{name:'项目成员',exact:true}).click();
  await page.click('[data-action=add-project-member]');
  await form.locator('[name=memberId]').selectOption({label:'李协作 · 研发部'});
  const {memberId}=await save(page,'/projects/'+projectId+'/members');
  await page.locator('tbody').getByText('李协作',{exact:true}).waitFor();
  for(const [key,label,record] of [['milestones','里程碑','内部验收'],['versions','版本','首发版']]){
    await page.getByRole('link',{name:label,exact:true}).click();
    await page.click('[data-action=edit-'+key+']');
    await form.locator('[name=name]').fill(record);
    await save(page,'/projects/'+projectId+'/'+key);
    await page.locator('tbody').getByText(record,{exact:true}).waitFor();
  }
  await page.getByRole('link',{name:'任务清单',exact:true}).click();
  await page.click('[data-action=new-task]');
  await form.locator('[name=title]').fill(title);
  await form.locator('[name=assigneeId]').selectOption(memberId);
  await form.locator('[name=startDate]').fill(startDate);
  await form.locator('[name=endDate]').fill('2028-02-29');
  const task=await save(page,'/tasks');
  assert.equal(task.assignee,'李协作');
  const taskId=task.id;
  const taskLink='a[href="#/task-detail/'+taskId+'"]';
  await page.locator(taskLink).waitFor();
  await page.getByRole('link',{name:'甘特图',exact:true}).click();
  await page.locator('.gantt-bar[data-id="'+taskId+'"]').waitFor();
  await page.click('[data-action=edit-dates]');
  await form.locator('[name=endDate]').fill(endDate);
  const adjusted=await save(page,'/tasks/'+taskId,'PATCH');
  assert.equal(adjusted.endDate,endDate);
  await page.locator('.timeline-dates').filter({hasText:endDate}).waitFor();
  await page.locator(taskLink).click();

  let previous=task;
  for(const [level,label] of [['subtask','检查接口'],['minitask','复核返回值']]){
    await page.click('[data-action=new-child][data-value="'+previous.id+'"]');
    await form.locator('[name=title]').fill(label);
    if(level==='minitask')await form.locator('[name=dependencies][value="'+taskId+'"]').check();
    const child=await save(page,'/tasks');
    assert.equal(child.parentId,previous.id);
    assert.equal(child.level,level);
    if(level==='minitask')assert.deepEqual(child.dependencies,[taskId]);
    previous=child;
    await page.locator('a[href="#/task-detail/'+child.id+'"]').first().click();
  }
  await page.locator('.task-links').locator(taskLink).waitFor();
  assert.equal(await page.locator('[data-action=new-child]').count(),0);
  await memberPage.goto(base+'/#/tasks');
  const card=memberPage.locator('.task-card[data-id="'+taskId+'"]');
  await card.waitFor();
  const moving=memberPage.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/tasks/'+taskId+'/status'));
  await card.dragTo(memberPage.locator('[data-column=progress]'));
  assert.equal((await (await moving).json()).data.status,'in_progress');
  await memberPage.locator('[data-column=progress]').locator(taskLink).click();
  await memberPage.click('.task-drawer [data-action=edit-task][data-value="'+taskId+'"]');
  const memberForm=memberPage.locator('#page-form');
  assert.equal(await memberForm.locator('[name=assigneeId]').count(),0);
  await memberForm.locator('[name=progress]').fill('40');
  const updated=await save(memberPage,'/tasks/'+taskId,'PATCH');
  assert.equal(updated.progress,40);
  assert.equal(updated.assignee,'李协作');
  await memberPage.locator('.item-progress').filter({hasText:'40%'}).waitFor();
  await memberPage.click('[data-action=new-discussion]');
  await memberForm.locator('[name=content]').fill('接口核对完成。');
  await save(memberPage,'/tasks/'+taskId+'/discussions');
  await memberPage.locator('.discussion').filter({hasText:'接口核对完成。'}).waitFor();
  await memberPage.keyboard.press('Escape');
  await memberPage.locator('.task-drawer').waitFor({state:'detached'});
  await page.fill('#quick-search [name=q]',title);
  await page.click('#quick-search button');
  await page.locator('.search-results').locator(taskLink).click();
  await page.locator('.item-progress').filter({hasText:'40%'}).waitFor();
  await page.locator('.discussion').filter({hasText:'接口核对完成。'}).waitFor();
  return {taskId,title,projectId,startDate};
}
