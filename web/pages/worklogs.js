import {
  approvalStatuses, badge, btn, confirmChange, date, daysAfter, dialog, dictionary,
  empty, esc, field, filter, filters, fmtDateTime, grid, head, link, metrics, named,
  notify, panel, query, select, state, table, tabs, today, worklogStatuses
} from '../core.js';

const hours = n => String(Math.round(Number(n || 0) * 100) / 100);
const entryStatusLabels = ctx => dictionary(ctx, 'approval-status', worklogStatuses);
const approvalTypes = { timesheet: '工时审批', weekly_report: '周报审批', requirement: '需求审批', general: '通用申请' };
const notifyCategories = {
  '': '全部分类', task:'任务协作', approval: '审批', requirement: '需求', timesheet: '工时',
  report: '周报', document: '文档', knowledge: '知识', announcement: '公告', evaluation: '评价', system: '系统'
};

function mondayOf(day) {
  const d = new Date(day + 'T12:00:00');
  const diff = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - diff);
  return d.toISOString().slice(0, 10);
}

async function editEntryDialog(ctx, item = null) {
  let targetFields = '';
  if (!item) {
    const [taskList, affairList] = await Promise.all([
      ctx.can('task:view') && ctx.can('project:view') ? ctx.api.get('/tasks') : Promise.resolve([]),
      ctx.can('affair:view') ? ctx.api.get('/affairs?scope=mine') : Promise.resolve([])
    ]);
    const openAffairs = affairList.filter(a => a.status !== 'done');
    const choices = [
      ...taskList.map(t => ['task:' + t.id, `[任务] ${t.projectName} · ${t.title}`]),
      ...openAffairs.map(a => ['affair:' + a.id, `[事务] ${a.title}`])
    ];
    if (!choices.length) return notify('暂无可登记工时的任务或进行中事务');
    targetFields = select('target', '关联任务或事务', choices, choices[0][0], true);
  }
  dialog(
    ctx,
    item ? '编辑工时' : '填报工时',
    targetFields +
      grid(
        date('workDate', '工作日期', item?.workDate || today(), true),
        field('hours', '工时（小时）', item ? hours(item.hours) : '2', { type: 'number', required: true, attrs: 'min="0.02" max="24" step="any"' })
      ) +
      field('description', '工作内容说明', item?.description || '', { type: 'textarea', attrs: 'maxlength="1000"' }),
    async values => {
      if (item) {
        await ctx.api.put('/timesheet/' + item.id, {
          workDate: values.workDate,
          hours: Number(values.hours),
          description: values.description,
          version: item.version
        });
        return '工时已更新';
      }
      const [kind, id] = values.target.split(':');
      const payload = {
        workDate: values.workDate,
        hours: Number(values.hours),
        description: values.description
      };
      if (kind === 'task') payload.taskId = id;
      else payload.affairId = id;
      await ctx.api.post('/timesheet', payload);
      return '工时已保存为草稿';
    }
  );
}

async function submitEntryDialog(ctx, item) {
  const approvers = await ctx.api.get('/approvals/approvers');
  if (!approvers.length) return notify('当前没有可选的另一位审批人，请联系管理员开通审批角色');
  dialog(
    ctx,
    '提交工时审批',
    `<p><strong>${esc(item.targetTitle)}</strong> · ${esc(item.workDate)} · ${esc(hours(item.hours))} 小时</p>` +
      select('approverId', '选择审批人（必须为另一人）', named(approvers), item.approverId || approvers[0].id, true) +
      '<p class="subtle">提交后工时将锁定，等待审批人处理；若被驳回可修改后重新提交。</p>',
    async values => {
      await ctx.api.post('/timesheet/' + item.id + '/submit', {
        approverId: values.approverId,
        version: item.version
      });
      return '已提交工时审批';
    },
    '确认提交'
  );
}

function editReportDialog(ctx, item = null) {
  const start = item?.weekStart || mondayOf(today());
  const end = item?.weekEnd || daysAfter(start, 6);
  dialog(
    ctx,
    item ? '编辑周报' : '新建周报',
    grid(
      date('weekStart', '周期开始', start, true),
      date('weekEnd', '周期结束', end, true)
    ) +
      field('summary', '本周工作总结', item?.summary || '', { type: 'textarea', required: true, attrs: 'maxlength="20000"' }) +
      field('nextPlan', '下周工作计划', item?.nextPlan || '', { type: 'textarea', attrs: 'maxlength="10000"' }) +
      field('risks', '风险与阻碍', item?.risks || '', { type: 'textarea', attrs: 'maxlength="10000"' }),
    async values => {
      if (item) {
        await ctx.api.put('/member-weekly-reports/' + item.id, {
          summary: values.summary,
          nextPlan: values.nextPlan,
          risks: values.risks,
          version: item.version
        });
        return '周报草稿已更新';
      }
      await ctx.api.post('/member-weekly-reports', values);
      return '周报草稿已创建';
    }
  );
}

async function submitReportDialog(ctx, item) {
  const approvers = await ctx.api.get('/approvals/approvers');
  dialog(
    ctx,
    '提交周报',
    `<p>周期：<strong>${esc(item.weekStart)} 至 ${esc(item.weekEnd)}</strong>（本周工时 ${esc(hours(item.loggedHours))}h）</p>` +
      select('approverId', '审阅人（可选，选择后将进入审批中心）', [['', '不指定审阅人（仅提交归档）'], ...named(approvers)], item.approverId || ''),
    async values => {
      await ctx.api.post('/member-weekly-reports/' + item.id + '/submit', {
        approverId: values.approverId || undefined,
        version: item.version
      });
      return '周报已提交';
    },
    '确认提交'
  );
}

export async function timesheet(ctx) {
  const tab = ctx.q.tab || 'entries';
  const canEntry = ctx.can('timesheet:view') || ctx.can('timesheet:edit');
  const canReport = ctx.can('report:view');
  if (!canEntry && !canReport) return empty('没有查看工时或周报的权限');

  const nav = tabs(
    [
      ...(canEntry ? [['timesheet?tab=entries', '我的工时', 'entries']] : []),
      ...(canReport ? [['timesheet?tab=reports', '我的周报', 'reports']] : []),
      ...(canReport && ctx.me.scope !== 'self' ? [['timesheet?tab=team', '团队周报', 'team']] : [])
    ],
    tab
  );

  if (tab === 'entries' && canEntry) {
    const rows = await ctx.api.get('/timesheet/mine?' + query({ status: ctx.q.status }));
    const find = id => rows.find(r => r.id === id);
    Object.assign(ctx.actions, {
      'new-entry': () => editEntryDialog(ctx),
      'edit-entry': id => editEntryDialog(ctx, find(id)),
      'submit-entry': id => submitEntryDialog(ctx, find(id)),
      'delete-entry': id => confirmChange(ctx, '删除工时', '确认删除这条工时记录？', async () => {
        await ctx.api.del('/timesheet/' + id);
        return '工时已删除';
      })
    });
    const totalHours = rows.filter(r => r.status !== 'rejected').reduce((s, r) => s + Number(r.hours), 0);
    const approvedHours = rows.filter(r => r.status === 'approved').reduce((s, r) => s + Number(r.hours), 0);
    const createBtn = ctx.can('timesheet:edit') ? btn('new-entry', '填报工时', '', 'button primary') : '';
    const labels = worklogStatuses;

    return head('工时与周报', '登记任务与事务工时，提交由另一人审批', createBtn) +
      nav +
      metrics([
        ['工时记录', rows.length],
        ['累计工时（h）', hours(totalHours)],
        ['已通过（h）', hours(approvedHours)],
        ['待审批', rows.filter(r => r.status === 'submitted').length]
      ]) +
      filters(filter('status', '状态', { '': '全部状态', ...labels }, ctx.q.status), 'timesheet?tab=entries') +
      panel(
        '我的工时明细 · ' + rows.length,
        table(
          ['日期', '关联事项', '工时（h）', '说明', '审批人', '状态 / 意见', '操作'],
          rows.map(r => [
            esc(r.workDate),
            `${badge(r.targetType === 'task' ? '任务' : '事务')} ${esc(r.targetTitle)}` +
              (r.projectName ? `<div class="subtle">${esc(r.projectName)}</div>` : ''),
            esc(hours(r.hours)),
            esc(r.description || '—'),
            esc(r.approverName || '—'),
            state(r.status, labels) + (r.reviewComment ? `<div class="subtle">${esc(r.reviewComment)}</div>` : ''),
            `<div class="row-actions">${r.canEdit ? btn('edit-entry', '编辑', r.id, 'link') : ''}` +
              `${r.canSubmit ? btn('submit-entry', '提交审批', r.id, 'link') : ''}` +
              `${r.canEdit ? btn('delete-entry', '删除', r.id, 'link') : ''}</div>`
          ]),
          empty('暂无工时记录', createBtn ? '点击「填报工时」记录任务或事务工时。' : '')
        )
      );
  }

  const isTeam = tab === 'team';
  const reports = await ctx.api.get(isTeam ? '/member-weekly-reports' : '/member-weekly-reports/mine');
  const findRep = id => reports.find(r => r.id === id);
  Object.assign(ctx.actions, {
    'new-report': () => editReportDialog(ctx),
    'edit-report': id => editReportDialog(ctx, findRep(id)),
    'submit-report': id => submitReportDialog(ctx, findRep(id))
  });
  const createBtn = !isTeam && ctx.can('report:create') ? btn('new-report', '新建周报', '', 'button primary') : '';
  return head('工时与周报', isTeam ? '查看授权范围内的成员周报' : '按自然周编写并提交个人周报', createBtn) +
    nav +
    panel(
      (isTeam ? '团队周报' : '我的周报') + ' · ' + reports.length,
      table(
        ['成员', '周期', '工时（h）', '本周总结', '下周计划', '状态', '操作'],
        reports.map(r => [
          esc(r.memberName),
          `${esc(r.weekStart)} ~ ${esc(r.weekEnd)}`,
          esc(hours(r.loggedHours)),
          esc((r.summary || '').slice(0, 80)),
          esc((r.nextPlan || '—').slice(0, 60)),
          state(r.status, worklogStatuses) + (r.reviewComment ? `<div class="subtle">${esc(r.reviewComment)}</div>` : ''),
          `<div class="row-actions">${r.canEdit ? btn('edit-report', '编辑', r.id, 'link') : ''}` +
            `${r.canSubmit ? btn('submit-report', '提交', r.id, 'link') : ''}</div>`
        ]),
        empty('暂无周报', createBtn ? '点击「新建周报」开始编写本周总结。' : '')
      )
    );
}

export async function approvals(ctx) {
  if (!ctx.can('approval:view')) return empty('没有查看审批的权限');
  const tab = ctx.q.tab || 'pending';
  const rows = await ctx.api.get('/approvals?' + query({ tab }));
  const labels = dictionary(ctx, 'approval-status', approvalStatuses);
  const find = id => rows.find(r => r.id === id);

  const decide = (id, action) => {
    const item = find(id);
    const approve = action === 'approve';
    dialog(
      ctx,
      approve ? '同意审批' : '驳回审批',
      `<p><strong>${esc(item.title)}</strong></p><p class="subtle">${esc(item.summary || '')}</p>` +
        field('comment', '审批意见', '', { type: 'textarea', placeholder: approve ? '可选填写意见' : '请说明驳回原因', attrs: 'maxlength="2000"' }),
      async values => {
        await ctx.api.post('/approvals/' + id + '/' + action, { comment: values.comment, version: item.version });
        return approve ? '审批已通过' : '审批已驳回';
      },
      approve ? '同意' : '驳回'
    );
  };

  Object.assign(ctx.actions, {
    'approve-item': id => decide(id, 'approve'),
    'reject-item': id => decide(id, 'reject'),
    'new-approval': async () => {
      const approvers = await ctx.api.get('/approvals/approvers');
      if (!approvers.length) return notify('没有可选的审批人');
      dialog(
        ctx,
        '发起通用申请',
        field('title', '申请标题', '', { required: true, attrs: 'maxlength="300" autofocus' }) +
          select('approverId', '审批人', named(approvers), approvers[0].id, true) +
          field('summary', '申请说明', '', { type: 'textarea', attrs: 'maxlength="2000"' }),
        async values => {
          await ctx.api.post('/approvals', values);
          return '申请已发起';
        },
        '提交申请'
      );
    }
  });

  return head('审批中心', '工时、周报与日常申请由另一人审批并自动回写结果', btn('new-approval', '发起申请', '', 'button primary')) +
    tabs([
      ['approvals?tab=pending', '待我审批', 'pending'],
      ['approvals?tab=mine', '我发起的', 'mine'],
      ['approvals?tab=handled', '我已处理', 'handled'],
      ['approvals?tab=all', '全部可见', 'all']
    ], tab) +
    panel(
      '审批清单 · ' + rows.length,
      table(
        ['类型', '标题 / 摘要', '发起人', '审批人', '状态 / 意见', '发起时间', '操作'],
        rows.map(r => [
          badge(approvalTypes[r.type] || r.type),
          `<strong>${esc(r.title)}</strong><div class="subtle">${esc(r.summary || '')}</div>`,
          esc(r.applicantName),
          esc(r.approverName),
          state(r.status, labels) + (r.decisionComment ? `<div class="subtle">${esc(r.decisionComment)}</div>` : ''),
          esc(fmtDateTime(r.createdAt)),
          r.canApprove
            ? `<div class="row-actions">${btn('approve-item', '同意', r.id, 'button primary')}${btn('reject-item', '驳回', r.id, 'button danger')}</div>`
            : '—'
        ]),
        empty('当前没有审批记录')
      )
    );
}

export async function notifications(ctx) {
  const unread = ctx.q.unread || '';
  const category = ctx.q.category || '';
  const page=Number(ctx.q.page||1);
  const data = await ctx.api.get('/notifications?' + query({ unread, category,page,limit:30 }));
  const items = data.items || [];

  Object.assign(ctx.actions, {
    'open-message':async id=>{
      const item=items.find(n=>n.id===id);
      if(!item.read)await ctx.api.put('/notifications/'+id+'/read',{});
      if(item.route.startsWith('#/'))ctx.go(item.route.slice(2));
    },
    'mark-selected':async()=>{
      const ids=[...ctx.root.querySelectorAll('[name=notice]:checked')].map(n=>n.value);
      if(!ids.length)return notify('请先勾选未读消息');
      await ctx.api.put('/notifications/read-selected',{ids});
      await ctx.refresh();
    },
    'mark-read': async id => {
      await ctx.api.put('/notifications/' + id + '/read', {});
      await ctx.refresh();
    },
    'mark-all-read': async () => {
      await ctx.api.put('/notifications/read-all', category ? { category } : {});
      notify('已全部标记为已读');
      await ctx.refresh();
    }
  });

  return head(
    '消息中心',
    `当前有 ${data.unreadCount || 0} 条未读消息`,
    data.unreadCount ? btn('mark-selected','选中标为已读')+btn('mark-all-read', category?'本类全部已读':'全部标为已读', '', 'button primary') : ''
  ) + '<nav class="project-shortcuts">'+link('notifications?unread=1','全部未读 · '+data.unreadCount,'button')+
    Object.entries(data.byCategory).map(([key,n])=>link('notifications?unread=1&category='+key,notifyCategories[key]+' · '+n,'button')).join('')+'</nav>'+
    filters(
      filter('unread', '阅读状态', [['', '全部'], ['1', '仅未读']], unread) +
        filter('category', '分类', notifyCategories, category),
      'notifications'
    ) +
    panel(
      '站内通知 · ' + items.length,
      table(
        ['状态', '分类', '标题 / 内容', '发送人', '时间', '操作'],
        items.map(n => [
          n.read ? badge('已读', 'default') : `<input type="checkbox" name="notice" value="${esc(n.id)}" aria-label="选择消息 ${esc(n.title)}"> `+badge('未读', 'warning'),
          badge(notifyCategories[n.category] || n.category),
          `<strong>${esc(n.title)}</strong><div class="subtle">${esc(n.content || '')}</div>`,
          esc(n.senderName),
          esc(fmtDateTime(n.createdAt)),
          `<div class="row-actions">${n.route ? btn('open-message','查看',n.id,'link') : ''}` +
            `${!n.read ? btn('mark-read', '标为已读', n.id, 'link') : ''}</div>`
        ]),
        empty('暂无站内通知')
      )
    )+
    `<nav class="row-actions">${page>1?link(ctx.url({page:page-1}),'上一页'):''}${data.hasMore?link(ctx.url({page:page+1}),'下一页'):''}</nav>`;
}
