import {
  btn, checks, confirmChange, customForm, customRows, customValues, dialog, dictionary,
  empty, esc, field, filter, filters, fmtDateTime, grid, head, input, kv, link, named,
  notify, options, panel, priorities, query, requirementStatuses, select, state, table, tasks as taskLabels
} from '../core.js';

const reqStatusLabels = ctx => dictionary(ctx, 'requirement-status', requirementStatuses);
const priorityLabels = ctx => dictionary(ctx, 'priority', priorities);

async function editRequirement(ctx, projects, item = null, defaultProjectId = '') {
  if (!projects.length) return notify('请先创建或加入项目后再新建需求');
  const chosenProject = item?.projectId || defaultProjectId || projects[0].id;
  const projectMap = new Map(projects.map(p => [p.id, p]));
  const loadMeta = async pid => {
    const [detail, projectTasks] = await Promise.all([
      ctx.api.get('/projects/' + pid),
      ctx.can('task:view') ? ctx.api.get('/tasks?projectId=' + pid) : Promise.resolve([])
    ]);
    return { members: detail.memberList || [], tasks: projectTasks };
  };
  let meta = await loadMeta(chosenProject);

  const form = dialog(
    ctx,
    item ? '编辑需求' : '新建需求',
    grid(
      item
        ? field('projectLabel', '所属项目', projectMap.get(chosenProject)?.name || item.projectName, { attrs: 'disabled' })
        : select('projectId', '所属项目', named(projects), chosenProject, true),
      field('code', '需求编号', item?.code || '', { placeholder: '留空自动生成', attrs: 'maxlength="64"' }),
      select('priority', '优先级', priorityLabels(ctx), item?.priority || 'medium', true),
      select('assigneeId', '负责人', [['', '未指派'], ...named(meta.members)], item?.assigneeId || ''),
      select('reviewerId', '评审人', [['', '默认项目负责人'], ...named(meta.members)], item?.reviewerId || '')
    ) +
      field('title', '需求标题', item?.title || '', { required: true, attrs: 'maxlength="300" autofocus' }) +
      field('description', '需求描述', item?.description || '', { type: 'textarea', attrs: 'maxlength="20000"' }) +
      customForm(ctx, 'requirement', item?.customFields) +
      `<div id="req-task-picker">${checks('taskIds', '关联同项目任务', named(meta.tasks), item?.taskIds || [])}</div>`,
    async (values, formEl) => {
      const payload = {
        title: values.title,
        code: values.code || undefined,
        description: values.description,
        priority: values.priority,
        assigneeId: values.assigneeId || null,
        reviewerId: values.reviewerId || null,
        taskIds: new FormData(formEl).getAll('taskIds'),
        customFields: customValues(ctx, 'requirement', formEl)
      };
      if (item) {
        await ctx.api.patch('/requirements/' + item.id, { ...payload, version: item.version });
        return '需求已更新';
      }
      await ctx.api.post('/requirements', { ...payload, projectId: values.projectId });
      return '需求已创建';
    }
  );
  if (!form || item) return;
  const projectSelect = form.elements.projectId;
  projectSelect.onchange = async () => {
    try {
      meta = await loadMeta(projectSelect.value);
      form.elements.assigneeId.innerHTML = options([['', '未指派'], ...named(meta.members)], '');
      form.elements.reviewerId.innerHTML = options([['', '默认项目负责人'], ...named(meta.members)], '');
      form.querySelector('#req-task-picker').innerHTML = checks('taskIds', '关联同项目任务', named(meta.tasks), []);
    } catch (e) {
      notify(e.message);
    }
  };
}

function reviewDialog(ctx, item) {
  dialog(
    ctx,
    '需求评审',
    `<p><strong>${esc(item.code)}</strong> · ${esc(item.title)}</p>` +
      select('decision', '评审结论', [
        ['approved', '通过评审'],
        ['changes_requested', '退回草稿修改'],
        ['rejected', '驳回需求']
      ], 'approved', true) +
      field('comment', '评审意见', '', { type: 'textarea', placeholder: '记录评审结论或修改建议', attrs: 'maxlength="2000"' }),
    async values => {
      await ctx.api.post('/requirements/' + item.id + '/review', {
        decision: values.decision,
        comment: values.comment,
        version: item.version
      });
      return '评审结果已记录';
    },
    '提交评审'
  );
}

async function linkTaskDialog(ctx, item) {
  const allTasks = await ctx.api.get('/tasks?projectId=' + item.projectId);
  const available = allTasks.filter(t => !item.taskIds.includes(t.id));
  if (!available.length) return notify('当前项目内没有可新增关联的任务');
  dialog(
    ctx,
    '关联同项目任务',
    checks('taskIds', '选择要关联的任务（仅限本项目）', named(available), []),
    async (_v, formEl) => {
      const taskIds = new FormData(formEl).getAll('taskIds');
      if (!taskIds.length) throw Error('请至少选择一个任务');
      await ctx.api.post('/requirements/' + item.id + '/tasks', { taskIds });
      return '任务已关联';
    },
    '确认关联'
  );
}

export async function requirements(ctx) {
  if (!ctx.can('requirement:view') || !ctx.can('project:view')) return empty('没有查看需求的权限');
  const { projectId = '', status = '', q = '', id = '' } = ctx.q;
  const [projects, rows] = await Promise.all([
    ctx.api.get('/projects'),
    ctx.api.get('/requirements?' + query({ projectId, status }))
  ]);
  const detail = id ? await ctx.api.get('/requirements/' + id).catch(() => null) : null;
  const labels = reqStatusLabels(ctx);
  const pLabels = priorityLabels(ctx);
  const term = q.trim().toLowerCase();
  const matches = rows.filter(r =>
    !term || [r.code, r.title, r.projectName, r.proposerName, r.assigneeName].some(v => v?.toLowerCase().includes(term))
  );

  const find = reqId => rows.find(r => r.id === reqId) || (detail?.id === reqId ? detail : null);
  Object.assign(ctx.actions, {
    'new-req': () => editRequirement(ctx, projects, null, projectId),
    'edit-req': reqId => editRequirement(ctx, projects, find(reqId)),
    'review-req': reqId => reviewDialog(ctx, find(reqId)),
    'link-task': reqId => linkTaskDialog(ctx, find(reqId)),
    'unlink-task': async val => {
      const [reqId, taskId] = val.split(':');
      await ctx.api.del('/requirements/' + reqId + '/tasks/' + taskId);
      notify('已解除任务关联');
      await ctx.refresh();
    },
    'status-req': async val => {
      const [reqId, nextStatus] = val.split(':');
      const item = find(reqId);
      await ctx.api.patch('/requirements/' + reqId + '/status', { status: nextStatus, version: item.version });
      notify('需求状态已更新');
      await ctx.refresh();
    },
    'archive-req': reqId => {
      const item = find(reqId);
      return confirmChange(ctx, '归档需求', `确认归档需求「${item.title}」？`, async () => {
        await ctx.api.del('/requirements/' + reqId);
        if (ctx.q.id === reqId) ctx.go('requirements');
        return '需求已归档';
      });
    }
  });

  const createBtn = ctx.can('requirement:create') && projects.length
    ? btn('new-req', '新建需求', '', 'button primary')
    : '';
  const header = head('需求管理', `共 ${rows.length} 条需求`, createBtn);
  if (!projects.length) {
    return header + empty('暂无可用项目', '请先创建或加入项目，再维护项目需求。');
  }

  const filterBar = filters(
    input(q, '搜索编号、标题或提出人') +
      filter('projectId', '项目', [['', '全部项目'], ...named(projects)], projectId) +
      filter('status', '状态', { '': '全部状态', ...labels }, status),
    'requirements'
  );

  let detailHtml = '';
  if (detail) {
    const actions = [];
    if (detail.canEdit && ['draft', 'rejected'].includes(detail.status)) {
      actions.push(btn('status-req', '提交评审', detail.id + ':reviewing', 'button primary'));
    }
    if (detail.canReview && detail.status === 'reviewing') {
      actions.push(btn('review-req', '评审需求', detail.id, 'button primary'));
    }
    if (detail.canEdit && detail.status === 'approved') {
      actions.push(btn('status-req', '进入研发', detail.id + ':implementing', 'button primary'));
    }
    if (detail.canEdit && detail.status === 'implementing') {
      actions.push(btn('status-req', '标记完成', detail.id + ':completed', 'button primary'));
    }
    if (detail.canEdit && detail.status !== 'closed') {
      actions.push(btn('edit-req', '编辑', detail.id));
    }
    if (detail.canEdit && ctx.can('task:view')) {
      actions.push(btn('link-task', '关联任务', detail.id));
    }
    if (detail.canEdit) {
      actions.push(btn('archive-req', '归档', detail.id, 'button danger'));
    }

    const linkedTaskTable = table(
      ['任务名称', '负责人', '状态', '进度', '操作'],
      (detail.tasks || []).map(t => [
        link('task-detail/' + t.id, t.title),
        esc(t.assignee || '未分配'),
        state(t.status, taskLabels),
        esc(t.progress + '%'),
        detail.canEdit ? btn('unlink-task', '移除', detail.id + ':' + t.id, 'link') : '—'
      ]),
      empty('暂未关联同项目任务')
    );

    const reviewList = table(
      ['评审人', '结论', '状态变更', '评审意见', '时间'],
      (detail.reviews || []).map(r => [
        esc(r.reviewerName),
        state(r.decision === 'changes_requested' ? 'reviewing' : r.decision, {
          approved: '通过', rejected: '驳回', changes_requested: '退回修改'
        }),
        `${esc(labels[r.fromStatus] || r.fromStatus)} → ${esc(labels[r.toStatus] || r.toStatus)}`,
        esc(r.comment || '—'),
        esc(fmtDateTime(r.createdAt))
      ]),
      empty('暂无评审记录')
    );

    detailHtml = panel(
      `${detail.code} · ${detail.title}`,
      kv([
        ['所属项目', detail.projectName],
        ['状态', labels[detail.status] || detail.status],
        ['优先级', pLabels[detail.priority] || detail.priority],
        ['提出人', detail.proposerName],
        ['负责人', detail.assigneeName || '未指派'],
        ['评审人', detail.reviewerName || '待定'],
        ['评审意见', detail.reviewComment || '—'],
        ['需求描述', detail.description || '—'],
        ...customRows(ctx, 'requirement', detail.customFields)
      ]) +
        `<div class="padded"><h3>关联同项目任务（${(detail.tasks || []).length}）</h3>${linkedTaskTable}` +
        `<h3 style="margin-top:16px">评审记录（${(detail.reviews || []).length}）</h3>${reviewList}</div>`,
      actions.join('') + link('requirements?' + query({ projectId, status }), '关闭详情', 'button')
    );
  }

  const listPanel = panel(
    '需求清单 · ' + matches.length,
    table(
      ['编号 / 标题', '所属项目', '优先级', '状态', '提出人', '负责人', '关联任务', '操作'],
      matches.map(r => [
        link('requirements?' + query({ projectId, status, id: r.id }), r.title) + `<div class="subtle">${esc(r.code)}</div>`,
        link('project-detail/' + r.projectId, r.projectName),
        state(r.priority, pLabels),
        state(r.status, labels),
        esc(r.proposerName),
        esc(r.assigneeName || '—'),
        esc(r.taskCount),
        `<div class="row-actions">${link('requirements?' + query({ projectId, status, id: r.id }), '详情')}` +
          `${r.canEdit ? btn('edit-req', '编辑', r.id, 'link') : ''}` +
          `${r.canReview && r.status === 'reviewing' ? btn('review-req', '评审', r.id, 'link') : ''}</div>`
      ]),
      empty('暂无需求', createBtn ? '点击「新建需求」在项目内创建第一条需求。' : '')
    )
  );

  return header + filterBar + detailHtml + listPanel;
}
