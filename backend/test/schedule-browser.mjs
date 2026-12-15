import assert from 'node:assert/strict';

export async function scheduleFlow(page,memberPage,base,{taskId,title,projectId,startDate}){
  const date=startDate?'?date='+startDate:'';
  await page.goto(base+'/#/team-schedule'+date);
  const selector=`[data-item-id="${taskId}"]`;
  const row=page.locator('.calendar-row').filter({has:page.locator(selector)}).first();
  const item=row.locator(selector).first();
  await item.waitFor();
  assert.equal(await item.locator('.item-title').innerText(),title);
  const destination=row.locator('[data-drop-date]').last();
  const targetDate=await destination.getAttribute('data-drop-date');
  const firstDate=await row.locator('[data-drop-date]').first().getAttribute('data-drop-date');
  const wasLast=await destination.locator(selector).count()===1 && await row.locator(selector).count()===1;
  const newDate=wasLast?firstDate:targetDate;
  const response=page.waitForResponse(r=>r.request().method()==='PATCH'&&r.url().endsWith('/tasks/'+taskId));
  await item.dragTo(wasLast?row.locator('[data-drop-date]').first():destination);
  const {data}=await (await response).json();
  assert.equal(data.startDate,newDate);
  assert.equal(data.assignee,'李协作');
  await page.locator(`[data-drop-date="${newDate}"] ${selector}`).first().waitFor();
  await page.goto(base+'/#/team-schedule?groupBy=project&view=month&date='+newDate);
  await page.locator('.month '+selector).first().waitFor();
  await page.goto(base+'/#/team-schedule?groupBy=project&view=day&date='+newDate);
  await page.locator('.day '+selector).first().waitFor();

  const member=memberPage;
  await member.goto(base+'/#/my-affairs');
  await member.click('[data-action=new-affair]');
  const form=member.locator('#page-form');
  const submit=async()=>{
    await form.locator('[type=submit]').click();
    await form.waitFor({state:'hidden'});
  };
  const name='联调验收记录';
  await form.locator('[name=title]').fill(name);
  await form.locator('[name=estimatedHours]').fill('2.5');
  await form.locator('label').filter({hasText:'张经理'}).locator('input').check();
  await submit();
  const entry=member.locator('.affair-row').filter({hasText:name});
  await entry.locator('[data-action=record-hours]').click();
  await form.locator('[name=hours]').fill('1.25');
  await submit();
  await entry.getByText('1.25 / 2.5 小时',{exact:true}).waitFor();
  await entry.locator('[data-action=convert-affair]').click();
  await form.locator('[name=projectId]').selectOption(projectId);
  await form.locator('[name=taskId]').selectOption(taskId);
  const converted=member.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/convert'));
  await submit();
  const task=(await (await converted).json()).data;
  assert.equal(task.parentId,taskId);
  assert.equal(task.level,'subtask');
  assert.equal(task.actualHours,1.25);
  assert.equal(task.participantIds.length,1);
  await entry.locator('a[href="#/task-detail/'+task.id+'"]').click();
  await member.getByText(name,{exact:true}).first().waitFor();
  assert.equal(new URL(member.url()).hash,'#/task-detail/'+task.id);
}
