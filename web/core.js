export function esc(v) {
  return String(v === null || v === undefined ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
export const pad = (n) => String(n).padStart(2, '0');
export const iso = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
export const fmtDate = (v) => {
  if (!v) return '—';
  const d = new Date(v);
  if (isNaN(d.getTime())) return String(v);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
};
export const fmtDateTime = (v) => {
  if (!v) return '—';
  const d = new Date(v);
  if (isNaN(d.getTime())) return String(v);
  return fmtDate(v) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
};
export function exportCsv(filename, headers, rows) {
  const cell = (v) => {
    const raw = v === null || v === undefined ? '' : String(v);
    const s = /^\s*[=+@-]/u.test(raw) ? "'" + raw : raw;
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const cols = (headers || []).map(h => (typeof h === 'object' && h !== null ? h : { label: String(h), key: String(h) }));
  const lines = [cols.map(c => cell(c.label)).join(',')];
  (rows || []).forEach(row => {
    lines.push(cols.map(c => cell(c.get ? c.get(row) : row[c.key])).join(','));
  });
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename || 'export.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// Requests always use the current same-origin session. No business records are cached.
export function client(token = '', signal) {
  async function request(path, method = 'GET', body) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET' && token) headers['X-CSRF-Token'] = token;
    let response;
    try {
      response = await fetch('/api/v1' + path, {
        credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
        method, headers, body: body === undefined ? undefined : JSON.stringify(body)
      });
    } catch (e) {
      if (signal?.aborted) throw e;
      throw Error('无法连接工作台服务，请检查网络后重试。');
    }
    if (response.status === 204) return null;
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.code !== 200) {
      const error = new Error(result?.message || `服务请求失败（HTTP ${response.status}）`);
      error.status = response.status;
      if (response.status === 401 && token && !signal?.aborted) {
        window.dispatchEvent(new Event('session-expired'));
      }
      throw error;
    }
    return result.data;
  }
  return {
    get: path => request(path),
    post: (path, body = {}) => request(path, 'POST', body),
    patch: (path, body) => request(path, 'PATCH', body),
    put: (path, body) => request(path, 'PUT', body),
    del: path => request(path, 'DELETE'),
    upload: async (path, formData) => {
      const headers = { Accept: 'application/json' };
      if (token) headers['X-CSRF-Token'] = token;
      let response;
      try {
        response = await fetch('/api/v1' + path, {
          credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
          method: 'POST', headers, body: formData
        });
      } catch (e) {
        if (signal?.aborted) throw e;
        throw Error('无法连接工作台服务，请检查网络后重试。');
      }
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.code !== 200) {
        const error = new Error(result?.message || `上传失败（HTTP ${response.status}）`);
        error.status = response.status;
        if (response.status === 401 && token && !signal?.aborted) {
          window.dispatchEvent(new Event('session-expired'));
        }
        throw error;
      }
      return result.data;
    },
    download: async (path, filename = 'download') => {
      let response;
      try {
        response = await fetch('/api/v1' + path, {
          credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal, method: 'GET'
        });
      } catch (e) {
        if (signal?.aborted) throw e;
        throw Error('无法连接工作台服务，请检查网络后重试。');
      }
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        const error = new Error(result?.message || `下载失败（HTTP ${response.status}）`);
        error.status = response.status;
        if (response.status === 401 && token && !signal?.aborted) {
          window.dispatchEvent(new Event('session-expired'));
        }
        throw error;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    }
  };
}

export const priorities = { high: '高', medium: '中', low: '低' };
export const tasks = { pending: '待处理', in_progress: '进行中', submitted: '已提交', reviewing: '审核中', completed: '已完成' };
export const projects = { developing: '开发中', testing: '测试中', releasing: '发布中', maintaining: '维护中', paused: '已暂停', completed: '已完成' };
export const affairs = { todo: '待处理', progress: '进行中', done: '已完成' };
export const requirementStatuses = { draft: '草稿', reviewing: '评审中', approved: '已通过', rejected: '已驳回', implementing: '研发中', completed: '已完成', closed: '已关闭' };
export const approvalStatuses = { pending: '待审批', approved: '已通过', rejected: '已驳回' };
export const worklogStatuses = { draft: '草稿', submitted: '待审批', approved: '已通过', rejected: '已驳回' };
export const prdStatuses = { draft: '草稿', reviewing: '评审中', approved: '已定稿', archived: '已归档' };
export const levels = { task: '任务', subtask: '子任务', minitask: '小任务', affair: '事务', weekly_report: '周报', tender: '标书' };
export const scopes = { all: '全部数据', department: '本部门', project: '相关项目', self: '仅本人' };
export function dictionary(ctx, key, fallback) {
  const items = ctx.me.dictionaries?.[key] ?? [];
  const has = items.some(x => Object.hasOwn(fallback, x.value));
  return has ? Object.fromEntries(items.filter(x => x.enabled !== false && Object.hasOwn(fallback,x.value)).map(x => [x.value,x.label])) : fallback;
}
export function badge(label, tone = 'default') {
  return `<span class="badge badge-${esc(tone)}">${esc(label)}</span>`;
}
export function state(code, labels = tasks) {
  const tone = {
    completed:'success', done:'success', approved:'success',
    in_progress:'processing', progress:'processing', developing:'processing', implementing:'processing',
    high:'error', rejected:'error',
    submitted:'warning', reviewing:'warning', paused:'warning', pending:'warning'
  };
  return badge(labels[code] ?? code ?? '—', tone[code]);
}
export const head = (title, copy='', actions='') => `<header class="page-head"><div><h1>${esc(title)}</h1>${copy?`<p class="page-copy">${esc(copy)}</p>`:''}</div><div class="head-actions">${actions}</div></header>`;
export const link = (route, label, style='link') => `<a href="#/${esc(route)}" class="${style}">${esc(label)}</a>`;
export const btn = (name, label, value='', style='button') => `<button type="button" data-action="${esc(name)}" data-value="${esc(value)}" class="${style}">${esc(label)}</button>`;
export const empty = (title, hint='', actions='') => `<div class="empty"><strong>${esc(title)}</strong>${hint?`<div class="empty-hint">${esc(hint)}</div>`:''}${actions?`<div class="empty-actions">${actions}</div>`:''}</div>`;
export const panel = (title, body, actions='') => `<section class="board"><div class="board-toolbar toolbar-row"><h2>${esc(title)}</h2><div class="toolbar-actions">${actions}</div></div>${body}</section>`;
export const metrics = items => `<section class="metric-grid">${items.map(([label,v]) => `<div class="metric"><div class="metric-label">${esc(label)}</div><div class="metric-value">${esc(v ?? 0)}</div></div>`).join('')}</section>`;
export const kv = rows => `<div class="kv-list padded">${rows.map(([name,v])=>`<div class="kv"><span>${esc(name)}</span><span>${esc(v ?? '—')}</span></div>`).join('')}</div>`;
export const tabs = (items, chosen) => `<nav class="tabs">${items.map(([route,label,key])=>link(route,label,`tab${chosen===key?' active':''}`)).join('')}</nav>`;
export function table(headers, rows, fallback=empty('暂无记录')) {
  if (!rows.length) return fallback;
  return `<div class="table-wrap"><table class="data-table"><thead><tr>${headers.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(cells=>`<tr>${cells.map(cell=>`<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
export function options(choices, current='') {
  const pairs = Array.isArray(choices) ? choices : Object.entries(choices);
  return pairs.map(([value,label]) => `<option value="${esc(value)}" ${String(value)===String(current)?'selected':''}>${esc(label)}</option>`).join('');
}
export const named = items => items.map(x => [x.memberId || x.id, x.name || x.title]);
export const grid = (...items) => `<div class="form-grid">${items.join('')}</div>`;
export function field(name,label,value='',opt={}) {
  const {type='text', required=false, choices, attrs='', placeholder=''} = opt;
  const id = `field-${name}`;
  const common = `name="${esc(name)}" id="${esc(id)}" ${required?'required':''} ${attrs}`;
  if(type==='checkbox') return `<div class="field"><label class="checkbox"><input type="checkbox" ${common} ${value?'checked':''}>${esc(label)}</label></div>`;
  let input;
  if (choices) input = `<select ${common}>${options(choices,value)}</select>`;
  else if(type==='textarea') input = `<textarea ${common} rows="3" placeholder="${esc(placeholder)}">${esc(value)}</textarea>`;
  else input = `<input type="${esc(type)}" ${common} value="${esc(value)}" placeholder="${esc(placeholder)}">`;
  return `<div class="field"><label for="${esc(id)}">${esc(label)}${required?' <span class="required">*</span>':''}</label>${input}</div>`;
}
export const select = (name,label,choices,value,required=false) => field(name,label,value,{choices,required});
export const date = (name,label,value,required=false) => field(name,label,value,{type:'date',required});
export const check = (name,label,value=false) => field(name,label,value,{type:'checkbox'});
export function checks(name,label,choices,selected=[]) {
  return `<fieldset><legend>${esc(label)}</legend><div class="check-list">${choices.map(([id,text])=>`<label class="participant"><input type="checkbox" name="${esc(name)}" value="${esc(id)}" ${selected.includes(id)?'checked':''}>${esc(text)}</label>`).join('')||'暂无可选项'}</div></fieldset>`;
}
function customDefs(ctx,type) {
  return (ctx.me.customFields || []).filter(x=>x.objectType===type && x.enabled !== false);
}
export function customForm(ctx,type,values={}) {
  return customDefs(ctx,type).map(f=>field('customField.'+f.key,f.label,values?.[f.key],{
    type:f.type,required:f.required && f.type!=='checkbox',
    choices:f.type==='select'?[['','请选择'],...f.options.map(v=>[v,v])]:undefined
  })).join('');
}
export function customValues(ctx,type,form) {
  return Object.fromEntries(customDefs(ctx,type).map(f=>{
    const el=form.elements.namedItem('customField.'+f.key);
    const value = f.type==='checkbox'?el.checked:f.type==='number'&&el.value?Number(el.value):el.value;
    return [f.key, value];
  }));
}
export function customRows(ctx,type,values={}) {
  return customDefs(ctx,type).map(f=>{
    const v = values?.[f.key];
    return [f.label,typeof v==='boolean'?(v?'是':'否'):v];
  });
}
export const filter = (name,label,choices,current) => `<label class="filter-field"><span>${esc(label)}</span><select class="filter" name="${name}">${options(choices,current)}</select></label>`;
export const input = (value,placeholder) => `<input type="search" name="q" class="filter search" value="${esc(value)}" aria-label="${esc(placeholder)}" placeholder="${esc(placeholder)}">`;
export const filters = (content,clearRoute) => `<form class="filter-bar" data-filters>${content}<button class="button">筛选</button>${link(clearRoute,'重置')}</form>`;
export const range = item => `${esc(item.startDate||'—')} 至 ${esc(item.endDate||'—')}`;
export const query = values => new URLSearchParams(Object.entries(values).filter(([,v])=>v!==undefined&&v!==null&&v!=='')).toString();
export function notify(message) {
  const box=document.querySelector('.toast');
  box.textContent=message;
  box.classList.add('show');
  clearTimeout(notify.timer);
  notify.timer=setTimeout(()=>box.classList.remove('show'),3000);
}
export function today() {return iso(new Date());}
export function daysAfter(day,delta) {
  const d = new Date(day+'T12:00:00');
  d.setDate(d.getDate()+delta);
  return iso(d);
}
export function daysBetween(a,b) {
  return Math.round((Date.parse(b)-Date.parse(a))/86400000);
}
export function dialog(ctx,title,fields,submit,caption='保存') {
  if(ctx.signal.aborted) return;
  const modal = document.querySelector('#editor');
  modal.innerHTML=`<header class="modal-head"><h2 id="editor-title">${esc(title)}</h2><button class="close" aria-label="关闭">×</button></header>
    <form id="page-form" class="form">${fields}<div class="form-error" role="alert"></div><footer class="form-actions"><button type="button" class="button cancel">取消</button><button type="submit" class="button primary">${esc(caption)}</button></footer></form>`;
  modal.querySelectorAll('.cancel,.close').forEach(el=>el.onclick=()=>modal.close());
  const form=modal.querySelector('form');
  const save=form.querySelector('[type=submit]');
  form.onsubmit=async e=>{
    e.preventDefault();
    if(save.disabled)return;
    const error = form.querySelector('.form-error');
    error.textContent='';
    save.disabled=true;
    try {
      const data=Object.fromEntries(new FormData(form));
      const message=await submit(data,form);
      if(ctx.signal.aborted)return;
      modal.close();
      notify(typeof message==='string'?message:'已保存');
      await ctx.refresh();
    } catch(e) {
      error.textContent=e.message;
      error.scrollIntoView({block:'nearest'});
    } finally {save.disabled=false;}
  };
  modal.showModal();
  return form;
}
export const confirmChange=(ctx,title,body,perform)=>dialog(ctx,title,`<p class="confirm-body">${esc(body)}</p>`,perform,'确认');
