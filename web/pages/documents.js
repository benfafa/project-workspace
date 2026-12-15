import {
  badge, btn, check, confirmChange, customForm, customValues, dialog, empty, esc,
  field, filter, filters, fmtDateTime, grid, head, input, kv, link, named, notify,
  options, panel, prdStatuses, query, select, state, table, tabs
} from '../core.js';

const docVisibilities = { project: '项目文档', personal: '个人文档', public: '公开文档' };
const kbVisibilities = { public: '全员公开', project: '项目内可见', department: '部门内可见' };
const annScopes = { all: '全员公告', department: '部门公告', project: '项目公告' };
const evalTypes = { member: '成员评价', weekly_report: '周报评价', task: '任务评价' };

function fmtSize(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(2) + ' MB';
}

// ---- Documents ----
export async function documents(ctx) {
  if (!ctx.can('document:view')) return empty('没有查看文档的权限');
  const { projectId = '', visibility = '', q = '' } = ctx.q;
  const [projects, rows] = await Promise.all([
    ctx.can('project:view') ? ctx.api.get('/projects') : Promise.resolve([]),
    ctx.api.get('/documents?' + query({ projectId, visibility }))
  ]);
  const term = q.trim().toLowerCase();
  const matches = rows.filter(d =>
    !term || [d.title, d.filename, d.projectName, d.category, d.uploaderName].some(v => v?.toLowerCase().includes(term))
  );
  const find = id => rows.find(d => d.id === id);

  Object.assign(ctx.actions, {
    'upload-doc': () => {
      const defaultVis = projects.length ? (visibility || 'project') : 'personal';
      const form = dialog(
        ctx,
        '上传文档附件',
        field('file', '选择文件（最大 20MB）', '', { type: 'file', required: true }) +
          field('title', '文档标题（留空默认文件名）', '', { attrs: 'maxlength="300"' }) +
          grid(
            select('visibility', '可见范围', projects.length ? docVisibilities : { personal: '个人文档', public: '公开文档' }, defaultVis, true),
            select('projectId', '所属项目', [['', '请选择项目'], ...named(projects)], projectId || projects[0]?.id || ''),
            field('category', '文档分类', 'general', { attrs: 'maxlength="64"' })
          ) +
          field('description', '文档说明', '', { type: 'textarea', attrs: 'maxlength="5000"' }) +
          customForm(ctx, 'document'),
        async (_v, formEl) => {
          const fd = new FormData();
          const file = formEl.elements.file.files?.[0];
          if (!file) throw Error('请选择要上传的文件');
          fd.append('file', file);
          fd.append('title', formEl.elements.title.value);
          fd.append('visibility', formEl.elements.visibility.value);
          if (formEl.elements.visibility.value === 'project') {
            if (!formEl.elements.projectId.value) throw Error('项目文档必须选择所属项目');
            fd.append('projectId', formEl.elements.projectId.value);
          }
          fd.append('category', formEl.elements.category.value || 'general');
          fd.append('description', formEl.elements.description.value || '');
          const cf = customValues(ctx, 'document', formEl);
          if (Object.keys(cf).length) fd.append('customFields', JSON.stringify(cf));
          await ctx.api.upload('/documents', fd);
          return '文档已上传';
        },
        '上传'
      );
      if (!form) return;
      const syncProject = () => {
        const isProj = form.elements.visibility.value === 'project';
        form.elements.projectId.disabled = !isProj;
        form.elements.projectId.required = isProj;
        if (!isProj) form.elements.projectId.value = '';
      };
      form.elements.visibility.onchange = syncProject;
      syncProject();
    },
    'download-doc': async id => {
      const doc = find(id);
      if (!doc) return;
      await ctx.api.download('/documents/' + id + '/download', doc.filename);
    },
    'delete-doc': id => {
      const doc = find(id);
      return confirmChange(ctx, '删除文档', `确认归档删除文档「${doc.title}」？`, async () => {
        await ctx.api.del('/documents/' + id);
        return '文档已删除';
      });
    }
  });

  const uploadBtn = ctx.can('document:upload') ? btn('upload-doc', '上传文档', '', 'button primary') : '';
  return head('文档中心', `共 ${rows.length} 份可见文档，下载实时校验项目与可见范围权限`, uploadBtn) +
    filters(
      input(q, '搜索标题、文件名或上传人') +
        filter('visibility', '可见范围', { '': '全部范围', ...docVisibilities }, visibility) +
        (projects.length ? filter('projectId', '项目', [['', '全部项目'], ...named(projects)], projectId) : ''),
      'documents'
    ) +
    panel(
      '文档列表 · ' + matches.length,
      table(
        ['文档标题 / 文件名', '可见范围', '所属项目', '大小', '上传人', '上传时间', '操作'],
        matches.map(d => [
          `<strong>${esc(d.title)}</strong><div class="subtle">${esc(d.filename)}</div>`,
          badge(docVisibilities[d.visibility] || d.visibility),
          d.projectId ? link('project-detail/' + d.projectId, d.projectName) : '—',
          esc(fmtSize(d.sizeBytes)),
          esc(d.uploaderName),
          esc(fmtDateTime(d.createdAt)),
          `<div class="row-actions">${btn('download-doc', '下载', d.id, 'link')}` +
            `${d.canDelete ? btn('delete-doc', '删除', d.id, 'link') : ''}</div>`
        ]),
        empty('暂无文档', uploadBtn ? '点击「上传文档」添加项目或个人附件。' : '')
      )
    );
}

// ---- PRDs ----
export async function prd(ctx) {
  if (!ctx.can('prd:view') || !ctx.can('project:view')) return empty('没有查看 PRD 的权限');
  const { projectId = '', id = '' } = ctx.q;
  const [projects, rows] = await Promise.all([
    ctx.api.get('/projects'),
    ctx.api.get('/prds?' + query({ projectId }))
  ]);
  const detail = id ? rows.find(r => r.id === id) || await ctx.api.get('/prds/' + id).catch(() => null) : null;
  const find = pid => rows.find(r => r.id === pid) || (detail?.id === pid ? detail : null);

  const openEditor = async (item = null) => {
    if (!projects.length) return notify('请先创建或加入项目');
    const chosenProj = item?.projectId || projectId || projects[0].id;
    const loadReqs = pid => ctx.can('requirement:view') ? ctx.api.get('/projects/' + pid + '/requirements') : Promise.resolve([]);
    let reqs = await loadReqs(chosenProj);
    const form = dialog(
      ctx,
      item ? '编辑 PRD' : '新建 PRD',
      grid(
        item
          ? field('projectLabel', '所属项目', item.projectName, { attrs: 'disabled' })
          : select('projectId', '所属项目', named(projects), chosenProj, true),
        select('requirementId', '关联需求（可选）', [['', '不关联'], ...reqs.map(r => [r.id, `${r.code} ${r.title}`])], item?.requirementId || ''),
        field('versionLabel', '版本号', item?.versionLabel || 'v1.0', { required: true, attrs: 'maxlength="32"' }),
        select('status', '状态', prdStatuses, item?.status || 'draft', true)
      ) +
        field('title', 'PRD 标题', item?.title || '', { required: true, attrs: 'maxlength="300" autofocus' }) +
        field('content', 'PRD 正文', item?.content || '', { type: 'textarea', attrs: 'rows="8" maxlength="50000"' }),
      async values => {
        if (item) {
          await ctx.api.patch('/prds/' + item.id, {
            title: values.title, content: values.content, versionLabel: values.versionLabel,
            status: values.status, requirementId: values.requirementId || null, version: item.version
          });
          return 'PRD 已更新';
        }
        await ctx.api.post('/prds', {
          projectId: values.projectId, requirementId: values.requirementId || null,
          title: values.title, content: values.content, versionLabel: values.versionLabel, status: values.status
        });
        return 'PRD 已创建';
      }
    );
    if (!form || item) return;
    form.elements.projectId.onchange = async () => {
      reqs = await loadReqs(form.elements.projectId.value).catch(() => []);
      form.elements.requirementId.innerHTML = options([['', '不关联'], ...reqs.map(r => [r.id, `${r.code} ${r.title}`])], '');
    };
  };

  Object.assign(ctx.actions, {
    'new-prd': () => openEditor(),
    'edit-prd': pid => openEditor(find(pid)),
    'del-prd': pid => confirmChange(ctx, '归档 PRD', '确认归档此 PRD 文档？', async () => {
      await ctx.api.del('/prds/' + pid);
      if (ctx.q.id === pid) ctx.go('prd');
      return 'PRD 已归档';
    })
  });

  const createBtn = ctx.can('prd:edit') && projects.length ? btn('new-prd', '新建 PRD', '', 'button primary') : '';
  const detailHtml = detail
    ? panel(
        `${detail.title}（${detail.versionLabel}）`,
        kv([
          ['所属项目', detail.projectName],
          ['关联需求', detail.requirementTitle || '—'],
          ['状态', prdStatuses[detail.status] || detail.status],
          ['作者', detail.authorName],
          ['更新时间', fmtDateTime(detail.updatedAt)]
        ]) + `<div class="padded"><pre style="white-space:pre-wrap;font-family:inherit;margin:0">${esc(detail.content || '暂无正文')}</pre></div>`,
        (detail.canEdit ? btn('edit-prd', '编辑', detail.id, 'button primary') + btn('del-prd', '归档', detail.id, 'button danger') : '') +
          link('prd?' + query({ projectId }), '关闭详情', 'button')
      )
    : '';

  return head('PRD 管理', `共 ${rows.length} 份产品需求文档`, createBtn) +
    filters(filter('projectId', '项目', [['', '全部项目'], ...named(projects)], projectId), 'prd') +
    detailHtml +
    panel(
      'PRD 清单 · ' + rows.length,
      table(
        ['标题', '所属项目', '关联需求', '版本', '状态', '作者', '操作'],
        rows.map(r => [
          link('prd?' + query({ projectId, id: r.id }), r.title),
          link('project-detail/' + r.projectId, r.projectName),
          r.requirementId ? link('requirements?id=' + r.requirementId, r.requirementTitle || '查看需求') : '—',
          badge(r.versionLabel),
          state(r.status, prdStatuses),
          esc(r.authorName),
          `<div class="row-actions">${link('prd?' + query({ projectId, id: r.id }), '查看')}` +
            `${r.canEdit ? btn('edit-prd', '编辑', r.id, 'link') : ''}</div>`
        ]),
        empty('暂无 PRD 文档', createBtn ? '点击「新建 PRD」编写项目产品规格文档。' : '')
      )
    );
}

// ---- Knowledge Base ----
export async function knowledge(ctx) {
  if (!ctx.can('knowledge:view')) return empty('没有查看知识库的权限');
  const tab = ctx.q.tab || 'all';
  const { q = '', id = '' } = ctx.q;

  if (tab === 'recommendations') {
    const recs = await ctx.api.get('/knowledge/recommendations');
    return head('知识库', '沉淀团队经验，支持收藏与推荐给同事') +
      tabs([['knowledge?tab=all', '全部知识', 'all'], ['knowledge?tab=favorites', '我的收藏', 'favorites'], ['knowledge?tab=recommendations', '推荐给我', 'recommendations']], tab) +
      panel(
        '收到的推荐 · ' + recs.length,
        table(
          ['知识标题', '分类', '推荐人', '推荐语', '时间'],
          recs.map(r => [
            link('knowledge?id=' + r.articleId, r.title),
            badge(r.category),
            esc(r.senderName),
            esc(r.note || '—'),
            esc(fmtDateTime(r.createdAt))
          ]),
          empty('暂无收到的推荐')
        )
      );
  }

  const [rows, projects, depts] = await Promise.all([
    ctx.api.get('/knowledge?' + query({ favorite: tab === 'favorites' ? '1' : '' })),
    ctx.can('project:view') ? ctx.api.get('/projects') : Promise.resolve([]),
    ctx.api.get('/departments').catch(() => [])
  ]);
  const term = q.trim().toLowerCase();
  const matches = rows.filter(k =>
    !term || [k.title, k.category, k.authorName, k.content, ...(k.tags || [])].some(v => v?.toLowerCase().includes(term))
  );
  const detail = id ? rows.find(k => k.id === id) : null;
  const find = kid => rows.find(k => k.id === kid);

  const openEditor = (item = null) => {
    const form = dialog(
      ctx,
      item ? '编辑知识' : '新建知识',
      field('title', '知识标题', item?.title || '', { required: true, attrs: 'maxlength="300" autofocus' }) +
        grid(
          field('category', '分类', item?.category || 'general', { required: true, attrs: 'maxlength="64"' }),
          field('tags', '标签（逗号分隔）', (item?.tags || []).join(', '), { placeholder: '如：规范, 架构' }),
          item ? '' : select('visibility', '可见范围', kbVisibilities, 'public', true),
          item ? '' : select('projectId', '所属项目', [['', '不适用'], ...named(projects)], ''),
          item ? '' : select('departmentId', '所属部门', [['', '不适用'], ...named(depts)], ctx.user.departmentId || '')
        ) +
        field('content', '正文内容', item?.content || '', { type: 'textarea', attrs: 'rows="8" maxlength="50000"' }),
      async values => {
        const tags = (values.tags || '').split(/[,，]/).map(s => s.trim()).filter(Boolean);
        if (item) {
          await ctx.api.put('/knowledge/' + item.id, {
            title: values.title, category: values.category, content: values.content, tags, version: item.version
          });
          return '知识条目已更新';
        }
        await ctx.api.post('/knowledge', {
          title: values.title, category: values.category, content: values.content, tags,
          visibility: values.visibility,
          projectId: values.visibility === 'project' ? values.projectId : undefined,
          departmentId: values.visibility === 'department' ? values.departmentId : undefined
        });
        return '知识条目已发布';
      }
    );
    if (!form || item) return;
    const sync = () => {
      const v = form.elements.visibility.value;
      form.elements.projectId.disabled = v !== 'project';
      form.elements.projectId.required = v === 'project';
      form.elements.departmentId.disabled = v !== 'department';
      form.elements.departmentId.required = v === 'department';
    };
    form.elements.visibility.onchange = sync;
    sync();
  };

  Object.assign(ctx.actions, {
    'new-kb': () => openEditor(),
    'edit-kb': kid => openEditor(find(kid)),
    'del-kb': kid => confirmChange(ctx, '删除知识', '确认归档此知识条目？', async () => {
      await ctx.api.del('/knowledge/' + kid);
      if (ctx.q.id === kid) ctx.go('knowledge');
      return '知识条目已归档';
    }),
    'toggle-fav': async kid => {
      const item = find(kid);
      if (!item) return;
      if (item.favorited) await ctx.api.del('/knowledge/' + kid + '/favorite');
      else await ctx.api.post('/knowledge/' + kid + '/favorite', {});
      notify(item.favorited ? '已取消收藏' : '已收藏');
      await ctx.refresh();
    },
    'recommend-kb': async kid => {
      const people = (await ctx.api.get('/team/members')).filter(m => m.status === 'active' && m.id !== ctx.user.memberId);
      if (!people.length) return notify('没有可推荐的其他成员');
      dialog(
        ctx,
        '推荐知识给同事',
        select('recipientId', '接收人', named(people), people[0].id, true) +
          field('note', '推荐语', '', { type: 'textarea', attrs: 'maxlength="500"' }),
        async values => {
          await ctx.api.post('/knowledge/' + kid + '/recommend', values);
          return '已发送推荐通知';
        },
        '发送推荐'
      );
    }
  });

  const createBtn = ctx.can('knowledge:edit') ? btn('new-kb', '新建知识', '', 'button primary') : '';
  const detailHtml = detail
    ? panel(
        detail.title,
        kv([
          ['分类', detail.category],
          ['可见范围', kbVisibilities[detail.visibility] || detail.visibility],
          ['标签', (detail.tags || []).join('、') || '—'],
          ['作者', detail.authorName],
          ['收藏数', detail.favoriteCount]
        ]) + `<div class="padded"><pre style="white-space:pre-wrap;font-family:inherit;margin:0">${esc(detail.content || '暂无正文')}</pre></div>`,
        btn('toggle-fav', detail.favorited ? '取消收藏' : '收藏', detail.id) +
          btn('recommend-kb', '推荐给同事', detail.id) +
          (detail.canEdit ? btn('edit-kb', '编辑', detail.id, 'button primary') + btn('del-kb', '归档', detail.id, 'button danger') : '') +
          link('knowledge?tab=' + tab, '关闭详情', 'button')
      )
    : '';

  return head('知识库', `共 ${rows.length} 篇可见知识`, createBtn) +
    tabs([['knowledge?tab=all', '全部知识', 'all'], ['knowledge?tab=favorites', '我的收藏', 'favorites'], ['knowledge?tab=recommendations', '推荐给我', 'recommendations']], tab) +
    filters(input(q, '搜索标题、分类、标签或正文'), 'knowledge?tab=' + tab) +
    detailHtml +
    panel(
      '知识列表 · ' + matches.length,
      table(
        ['标题', '分类', '可见范围', '作者', '收藏', '更新时间', '操作'],
        matches.map(k => [
          link('knowledge?' + query({ tab, id: k.id }), k.title),
          badge(k.category),
          badge(kbVisibilities[k.visibility] || k.visibility),
          esc(k.authorName),
          esc(k.favoriteCount),
          esc(fmtDateTime(k.updatedAt)),
          `<div class="row-actions">${btn('toggle-fav', k.favorited ? '已收藏' : '收藏', k.id, 'link')}` +
            `${btn('recommend-kb', '推荐', k.id, 'link')}` +
            `${k.canEdit ? btn('edit-kb', '编辑', k.id, 'link') : ''}</div>`
        ]),
        empty('暂无知识条目', createBtn ? '点击「新建知识」沉淀团队经验。' : '')
      )
    );
}

// ---- Announcements ----
export async function announcements(ctx) {
  if (!ctx.can('announcement:view')) return empty('没有查看公告的权限');
  const { id = '', scope = '' } = ctx.q;
  const [rows, projects, depts] = await Promise.all([
    ctx.api.get('/announcements?' + query({ scope })),
    ctx.can('project:view') ? ctx.api.get('/projects') : Promise.resolve([]),
    ctx.api.get('/departments').catch(() => [])
  ]);
  let detail = null;
  if (id) {
    detail = await ctx.api.get('/announcements/' + id).catch(() => null);
    if (detail && !detail.read) {
      await ctx.api.post('/announcements/' + id + '/read', {}).catch(() => {});
      detail.read = true;
    }
  }
  const find = aid => rows.find(a => a.id === aid) || (detail?.id === aid ? detail : null);

  const openEditor = (item = null) => {
    const form = dialog(
      ctx,
      item ? '编辑公告' : '发布公告',
      field('title', '公告标题', item?.title || '', { required: true, attrs: 'maxlength="300" autofocus' }) +
        (item
          ? ''
          : grid(
              select('scope', '发布范围', annScopes, 'all', true),
              select('departmentId', '指定部门', [['', '不适用'], ...named(depts)], ctx.user.departmentId || ''),
              select('projectId', '指定项目', [['', '不适用'], ...named(projects)], '')
            )) +
        check('pinned', '置顶显示', item?.pinned || false) +
        field('content', '公告正文', item?.content || '', { type: 'textarea', required: true, attrs: 'rows="6" maxlength="50000"' }),
      async (values, formEl) => {
        const pinned = formEl.elements.pinned.checked;
        if (item) {
          await ctx.api.put('/announcements/' + item.id, { title: values.title, content: values.content, pinned, version: item.version });
          return '公告已更新';
        }
        await ctx.api.post('/announcements', {
          title: values.title, content: values.content, scope: values.scope, pinned,
          departmentId: values.scope === 'department' ? values.departmentId : undefined,
          projectId: values.scope === 'project' ? values.projectId : undefined
        });
        return '公告已发布';
      }
    );
    if (!form || item) return;
    const sync = () => {
      const s = form.elements.scope.value;
      form.elements.departmentId.disabled = s !== 'department';
      form.elements.departmentId.required = s === 'department';
      form.elements.projectId.disabled = s !== 'project';
      form.elements.projectId.required = s === 'project';
    };
    form.elements.scope.onchange = sync;
    sync();
  };

  Object.assign(ctx.actions, {
    'new-ann': () => openEditor(),
    'edit-ann': aid => openEditor(find(aid)),
    'del-ann': aid => confirmChange(ctx, '删除公告', '确认删除此公告？删除后将从列表和搜索移除。', async () => {
      await ctx.api.del('/announcements/' + aid);
      if (ctx.q.id === aid) ctx.go('announcements');
      return '公告已删除';
    }),
    'comment-ann': aid => dialog(
      ctx,
      '发表评论',
      field('content', '评论内容', '', { type: 'textarea', required: true, attrs: 'maxlength="5000" autofocus' }),
      async values => {
        await ctx.api.post('/announcements/' + aid + '/comments', values);
        return '评论已发表';
      },
      '发表'
    ),
    'del-ann-comment': async cid => {
      await ctx.api.del('/announcements/comments/' + cid);
      notify('评论已删除');
      await ctx.refresh();
    }
  });

  const createBtn = ctx.can('announcement:publish') ? btn('new-ann', '发布公告', '', 'button primary') : '';
  const detailHtml = detail
    ? panel(
        (detail.pinned ? '[置顶] ' : '') + detail.title,
        kv([
          ['发布范围', annScopes[detail.scope] || detail.scope],
          ['发布人', detail.authorName],
          ['发布时间', fmtDateTime(detail.createdAt)],
          ['已读人数', detail.readCount]
        ]) +
          `<div class="padded"><pre style="white-space:pre-wrap;font-family:inherit;margin:0 0 16px">${esc(detail.content)}</pre>` +
          `<h3>评论（${(detail.comments || []).length}）</h3>` +
          table(
            ['评论人', '内容', '时间', '操作'],
            (detail.comments || []).map(c => [
              esc(c.memberName),
              esc(c.content),
              esc(fmtDateTime(c.createdAt)),
              c.canDelete ? btn('del-ann-comment', '删除', c.id, 'link') : '—'
            ]),
            empty('暂无评论')
          ) + '</div>',
        btn('comment-ann', '写评论', detail.id, 'button primary') +
          (detail.canEdit ? btn('edit-ann', '编辑', detail.id) + btn('del-ann', '删除', detail.id, 'button danger') : '') +
          link('announcements', '关闭详情', 'button')
      )
    : '';

  return head('公告栏', `共 ${rows.length} 条可见公告`, createBtn) +
    filters(filter('scope', '范围', { '': '全部范围', ...annScopes }, scope), 'announcements') +
    detailHtml +
    panel(
      '公告列表 · ' + rows.length,
      table(
        ['状态', '标题', '范围', '发布人', '已读 / 评论', '发布时间', '操作'],
        rows.map(a => [
          (a.pinned ? badge('置顶', 'warning') + ' ' : '') + (a.read ? badge('已读') : badge('未读', 'processing')),
          link('announcements?' + query({ scope, id: a.id }), a.title),
          badge(annScopes[a.scope] || a.scope) + (a.projectName ? ` ${esc(a.projectName)}` : a.departmentName ? ` ${esc(a.departmentName)}` : ''),
          esc(a.authorName),
          `${esc(a.readCount)} / ${esc(a.commentCount)}`,
          esc(fmtDateTime(a.createdAt)),
          `<div class="row-actions">${link('announcements?' + query({ scope, id: a.id }), '查看')}` +
            `${a.canEdit ? btn('edit-ann', '编辑', a.id, 'link') : ''}</div>`
        ]),
        empty('暂无公告', createBtn ? '点击「发布公告」向团队发布通知。' : '')
      )
    );
}

// ---- Evaluations ----
export async function evaluations(ctx) {
  if (!ctx.can('evaluation:view')) return empty('没有查看评价的权限');
  const tab = ctx.q.tab || 'mine';
  const rows = await ctx.api.get(tab === 'all' ? '/evaluations' : '/evaluations/mine');

  Object.assign(ctx.actions, {
    'new-eval': async () => {
      const [people, reports] = await Promise.all([
        ctx.api.get('/team/members'),
        ctx.can('report:view') ? ctx.api.get('/member-weekly-reports').catch(() => []) : Promise.resolve([])
      ]);
      const candidates = people.filter(m => m.status === 'active' && m.id !== ctx.user.memberId);
      if (!candidates.length) return notify('没有可评价的其他在职成员');
      const otherReports = reports.filter(r => r.memberId !== ctx.user.memberId);
      const form = dialog(
        ctx,
        '提交工作评价',
        grid(
          select('targetType', '评价对象类型', otherReports.length ? { member: '成员评价', weekly_report: '周报评价' } : { member: '成员评价' }, 'member', true),
          select('memberId', '被评价成员', named(candidates), candidates[0].id, true),
          select('targetId', '关联周报', [['', '不适用'], ...otherReports.map(r => [r.id, `${r.memberName} · ${r.weekStart}`])], ''),
          select('score', '评分（1-5分）', [['5', '5 分 · 优秀'], ['4', '4 分 · 良好'], ['3', '3 分 · 合格'], ['2', '2 分 · 待改进'], ['1', '1 分 · 不合格']], '5', true)
        ) +
          field('period', '评价周期', '', { placeholder: '如：2026-W50 或 2026-12', attrs: 'maxlength="64"' }) +
          field('comment', '评价内容', '', { type: 'textarea', required: true, attrs: 'maxlength="5000"' }),
        async values => {
          const payload = {
            targetType: values.targetType,
            score: Number(values.score),
            period: values.period,
            comment: values.comment
          };
          if (values.targetType === 'weekly_report') payload.targetId = values.targetId;
          else payload.memberId = values.memberId;
          await ctx.api.post('/evaluations', payload);
          return '评价已提交';
        },
        '提交评价'
      );
      if (!form) return;
      const sync = () => {
        const isReport = form.elements.targetType.value === 'weekly_report';
        form.elements.targetId.disabled = !isReport;
        form.elements.targetId.required = isReport;
        form.elements.memberId.disabled = isReport;
      };
      form.elements.targetType.onchange = sync;
      sync();
    }
  });

  const createBtn = ctx.can('evaluation:create') ? btn('new-eval', '提交评价', '', 'button primary') : '';
  return head('工作评价', '对成员表现与周报进行量化评分和反馈', createBtn) +
    tabs([
      ['evaluations?tab=mine', '与我相关', 'mine'],
      ...(ctx.me.scope !== 'self' ? [['evaluations?tab=all', '授权范围内全部', 'all']] : [])
    ], tab) +
    panel(
      '评价记录 · ' + rows.length,
      table(
        ['类型', '被评价人', '评分', '周期', '评价意见', '评价人', '时间'],
        rows.map(e => [
          badge(evalTypes[e.targetType] || e.targetType),
          esc(e.memberName),
          badge(e.score + ' 分', e.score >= 4 ? 'success' : e.score <= 2 ? 'error' : 'warning'),
          esc(e.period || '—'),
          esc(e.comment || '—'),
          esc(e.evaluatorName),
          esc(fmtDateTime(e.createdAt))
        ]),
        empty('暂无工作评价', createBtn ? '点击「提交评价」记录对成员或周报的反馈。' : '')
      )
    );
}
