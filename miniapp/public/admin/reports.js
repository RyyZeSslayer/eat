import { api, formatPhone, formatTime, showBox, showToast } from './admin-api.js';

const state = {
  date: '',
  from: '',
  to: '',
  sort: 'alpha',
  groupWithin: 'alpha',
  benefitId: '',
  benefits: [],
  rows: [],
  availableDates: [],
  previewHtml: '',
};

const els = {
  date: document.getElementById('report-date'),
  from: document.getElementById('report-from'),
  to: document.getElementById('report-to'),
  sort: document.getElementById('report-sort'),
  groupWithin: document.getElementById('report-group-within'),
  benefit: document.getElementById('report-benefit'),
  preview: document.getElementById('report-preview'),
  previewBody: document.getElementById('report-preview-body'),
  previewCount: document.getElementById('report-preview-count'),
  empty: document.getElementById('report-empty'),
  btnPreview: document.getElementById('report-btn-preview'),
  btnExcel: document.getElementById('report-btn-excel'),
  btnWord: document.getElementById('report-btn-word'),
  apiError: document.getElementById('report-api-error'),
};

async function loadBenefits() {
  try {
    state.benefits = await api('/benefits');
    renderBenefitSelect();
  } catch (e) {
    showBox(els.apiError, e.message || 'Не удалось загрузить льготы');
  }
}

function renderBenefitSelect() {
  els.benefit.innerHTML = '<option value="">Все льготы</option>';
  for (const b of state.benefits) {
    const opt = document.createElement('option');
    opt.value = b.id;
    opt.textContent = b.name;
    els.benefit.appendChild(opt);
  }
}

async function loadAvailableDates() {
  try {
    state.availableDates = await api('/reports/dates');
  } catch (e) {
    // Не критично
  }
}

function buildQueryString() {
  const params = new URLSearchParams();
  if (state.date) params.set('date', state.date);
  if (state.from) params.set('from', state.from);
  if (state.to) params.set('to', state.to);
  params.set('sort', state.sort);
  params.set('groupWithin', state.groupWithin);
  if (state.benefitId) params.set('benefitId', state.benefitId);
  return params.toString();
}

async function fetchReport() {
  showBox(els.apiError, '');
  els.btnPreview.disabled = true;
  try {
    const qs = buildQueryString();
    const data = await api(`/reports/data?${qs}`);
    state.rows = data.rows || [];
    renderPreview();
  } catch (e) {
    showBox(els.apiError, e.message || 'Не удалось загрузить отчёт');
  } finally {
    els.btnPreview.disabled = false;
  }
}

function renderPreview() {
  const body = els.previewBody;
  const count = state.rows.length;
  els.previewCount.textContent = `Найдено записей: ${count}`;

  if (!count) {
    els.preview.style.display = 'none';
    els.empty.style.display = 'block';
    els.btnExcel.disabled = true;
    els.btnWord.disabled = true;
    return;
  }

  els.preview.style.display = 'block';
  els.empty.style.display = 'none';
  els.btnExcel.disabled = false;
  els.btnWord.disabled = false;

  // Сгруппировать по дате
  const byDate = {};
  for (const r of state.rows) {
    const d = r.report_date || '—';
    if (!byDate[d]) byDate[d] = [];
    byDate[d].push(r);
  }

  const dates = Object.keys(byDate).sort();

  let html = '';
  let totalNum = 0;

  for (const d of dates) {
    const dayRows = byDate[d];
    html += `<div style="margin-bottom:18px;">
      <div style="font-weight:700;color:#0f766e;margin-bottom:6px;">${formatDateReport(d)}</div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead>
          <tr>
            <th style="text-align:left;border-bottom:2px solid #1f2937;padding:6px 8px;color:#5b6572;">#</th>
            <th style="text-align:left;border-bottom:2px solid #1f2937;padding:6px 8px;color:#5b6572;">ФИО</th>
            <th style="text-align:left;border-bottom:2px solid #1f2937;padding:6px 8px;color:#5b6572;">Группа</th>
            <th style="text-align:left;border-bottom:2px solid #1f2937;padding:6px 8px;color:#5b6572;">Льготы</th>
            <th style="text-align:left;border-bottom:2px solid #1f2937;padding:6px 8px;color:#5b6572;">Поел</th>
            <th style="text-align:left;border-bottom:2px solid #1f2937;padding:6px 8px;color:#5b6572;">Время</th>
          </tr>
        </thead>
        <tbody>`;

    for (const [i, r] of dayRows.entries()) {
      totalNum++;
      const cls = r.ate_today ? 'color:#0f766e;font-weight:700;' : 'color:#8a94a0;';
      html += `<tr style="border-bottom:1px solid #d9dde2;">
        <td style="padding:5px 8px;">${totalNum}</td>
        <td style="padding:5px 8px;">${escapeHtml(r.name)}</td>
        <td style="padding:5px 8px;">${escapeHtml(r.group)}</td>
        <td style="padding:5px 8px;">${r.benefit_names.length ? r.benefit_names.map(n => escapeHtml(n)).join(', ') : '—'}</td>
        <td style="padding:5px 8px;${cls}">${r.ate_today ? 'Да' : 'Нет'}</td>
        <td style="padding:5px 8px;">${r.eaten_at ? formatTime(r.eaten_at) : '—'}</td>
      </tr>`;
    }

    html += `</tbody></table></div>`;
  }

  body.innerHTML = html;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function formatDateReport(iso) {
  if (!iso) return '—';
  const parts = String(iso).split('-');
  if (parts.length === 3) {
    return `${parts[2]}.${parts[1]}.${parts[0]}`;
  }
  return iso;
}

function buildExportUrl(type) {
  const params = new URLSearchParams();
  if (state.date) params.set('date', state.date);
  if (state.from) params.set('from', state.from);
  if (state.to) params.set('to', state.to);
  params.set('sort', state.sort);
  params.set('groupWithin', state.groupWithin);
  if (state.benefitId) params.set('benefitId', state.benefitId);
  return `/api/web-admin/reports/export.${type}?${params.toString()}`;
}

async function exportReport(type) {
  if (!state.rows.length) {
    showToast('Нет данных для экспорта', 'error');
    return;
  }
  const url = buildExportUrl(type);
  const token = localStorage.getItem('qrst_admin_token');
  try {
    const res = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.message || 'Ошибка экспорта ' + res.status);
    }
    const blob = await res.blob();
    const urlDownload = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = urlDownload;
    const d = new Date();
    const ts = `${String(d.getDate()).padStart(2,'0')}${String(d.getMonth()+1).padStart(2,'0')}${d.getFullYear()}_${String(d.getHours()).padStart(2,'0')}${String(d.getMinutes()).padStart(2,'0')}`;
    a.download = `otchet_${ts}.${type === 'doc' ? 'doc' : 'xlsx'}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(urlDownload);
    showToast(`Отчёт сохранён (${type.toUpperCase()})`);
  } catch (e) {
    showToast(e.message || 'Ошибка экспорта', 'error');
  }
}

export function initReports() {
  if (!els.btnPreview) return;

  els.date.addEventListener('change', (e) => { state.date = e.target.value; });
  els.from.addEventListener('change', (e) => { state.from = e.target.value; });
  els.to.addEventListener('change', (e) => { state.to = e.target.value; });
  els.sort.addEventListener('change', (e) => { state.sort = e.target.value; });
  els.groupWithin.addEventListener('change', (e) => { state.groupWithin = e.target.value; });
  els.benefit.addEventListener('change', (e) => { state.benefitId = e.target.value; });

  els.btnPreview.addEventListener('click', fetchReport);
  els.btnExcel.addEventListener('click', () => exportReport('xlsx'));
  els.btnWord.addEventListener('click', () => exportReport('doc'));

  Promise.all([loadBenefits(), loadAvailableDates()]).catch(() => {});
}
