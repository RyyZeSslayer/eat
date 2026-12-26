import { initReports } from './reports.js';

const API = '/api/web-admin';
const TOKEN_KEY = 'qrst_admin_token';
const USER_KEY = 'qrst_admin_user';
const TABS = ['today', 'students', 'benefits', 'reports', 'account'];

const $ = (id) => document.getElementById(id);

const loginScreen = $('login-screen');
const adminScreen = $('admin-screen');
const loginForm = $('login-form');
const loginError = $('login-error');
const loginSubmit = $('login-submit');
const apiError = $('api-error');
const sidebar = $('sidebar');
const sidebarOverlay = $('sidebar-overlay');
const menuToggle = $('menu-toggle');
const refreshBtn = $('refresh-btn');
const accountLogoutBtn = $('account-logout-btn');
const refreshIcon = $('refresh-icon');

const state = {
  tab: 'today',
  benefits: [],
  students: [],
  today: [],
  todayFilter: 'all',
  todaySearch: '',
  studentsSearch: '',
  loaded: false,
};

const ERROR_MESSAGES = {
  invalid_credentials: 'Неверный телефон или пароль',
  unauthorized: 'Сессия истекла. Войдите снова.',
  name_required: 'Укажите имя студента',
  group_required: 'Укажите группу',
  phone_invalid: 'Телефон должен содержать 10 цифр',
  student_exists: 'Студент с таким телефоном уже есть в списке',
  conflict: 'Пользователь с таким телефоном уже существует',
  benefit_exists: 'Льгота с таким названием уже существует',
  not_found: 'Запись не найдена',
  student_not_found: 'Студент не найден',
  meal_not_found: 'Отметка не найдена',
  internal_error: 'Внутренняя ошибка сервера',
};

let authRedirecting = false;

function getToken() { return localStorage.getItem(TOKEN_KEY); }
function setToken(token) { localStorage.setItem(TOKEN_KEY, token); }
function clearToken() { localStorage.removeItem(TOKEN_KEY); }

function getStoredUser() {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
function setStoredUser(user) {
  try { localStorage.setItem(USER_KEY, JSON.stringify(user || {})); } catch { /* ignore */ }
}
function clearStoredUser() { localStorage.removeItem(USER_KEY); }

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

function showBox(el, message) {
  el.textContent = message || '';
  el.style.display = message ? 'block' : 'none';
}
function setApiError(message) { showBox(apiError, message); }

async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  const token = getToken();
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let res;
  try {
    res = await fetch(API + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Не удалось подключиться к серверу');
  }

  if (res.status === 401 && path !== '/login') {
    clearToken();
    clearStoredUser();
    if (!authRedirecting) {
      authRedirecting = true;
      location.reload();
    }
    throw new Error('Сессия истекла. Войдите снова.');
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = data.message || ERROR_MESSAGES[data.error] || ('Ошибка ' + res.status);
    const err = new Error(message);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function formatPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  const d = digits.length === 11 && (digits[0] === '7' || digits[0] === '8') ? digits.slice(1) : digits;
  if (d.length === 10) {
    return `+7 (${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6, 8)}-${d.slice(8, 10)}`;
  }
  return phone || '—';
}

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts[1] ? parts[1][0] : '')).toUpperCase();
}

function renderBenefitChips(ids) {
  const list = Array.isArray(ids) ? ids : [];
  if (!list.length) return '<span class="benefit-none">Нет</span>';
  return list.map((id) => {
    const benefit = state.benefits.find((b) => String(b.id) === String(id));
    const name = benefit ? benefit.name : 'Льгота #' + id;
    return `<span class="benefit-chip">${escapeHtml(name)}</span>`;
  }).join('');
}

function showToast(message, type = 'success') {
  const root = $('toast-root');
  const node = document.createElement('div');
  node.className = 'toast' + (type === 'error' ? ' toast-error' : '');
  node.textContent = message;
  root.appendChild(node);
  setTimeout(() => {
    node.classList.add('leaving');
    setTimeout(() => node.remove(), 220);
  }, 3200);
}

/* ---------- Модальные окна ---------- */
let modalState = { submitting: false };

function openModal(opts) {
  const {
    title,
    subtitle = '',
    bodyHtml,
    submitLabel = 'Сохранить',
    busyLabel = 'Сохранение...',
    cancelLabel = 'Отмена',
    danger = false,
    size = '',
    onSubmit,
  } = opts;

  const root = $('modal-root');
  root.innerHTML = `
    <div class="modal-overlay">
      <div class="modal ${size === 'sm' ? 'modal-sm' : ''}" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="modal-header">
          <div>
            <h3 class="modal-title" id="modal-title">${escapeHtml(title)}</h3>
            ${subtitle ? `<p class="modal-subtitle">${escapeHtml(subtitle)}</p>` : ''}
          </div>
          <button type="button" class="modal-close" data-modal-close aria-label="Закрыть">×</button>
        </div>
        <form class="modal-form" id="modal-form" novalidate>
          <div class="modal-body">${bodyHtml || ''}</div>
          <div class="modal-error form-error" id="modal-error" style="display:none;"></div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-modal-close>${escapeHtml(cancelLabel)}</button>
            <button type="submit" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="modal-submit">${escapeHtml(submitLabel)}</button>
          </div>
        </form>
      </div>
    </div>`;

  const overlay = root.querySelector('.modal-overlay');
  const form = $('modal-form');
  const errorEl = $('modal-error');
  const submitBtn = $('modal-submit');
  modalState.submitting = false;

  const keyHandler = (e) => {
    if (e.key === 'Escape') closeModal();
  };
  function closeModal() {
    if (modalState.submitting) return;
    root.innerHTML = '';
    document.removeEventListener('keydown', keyHandler);
  }
  function finishModal() {
    modalState.submitting = false;
    root.innerHTML = '';
    document.removeEventListener('keydown', keyHandler);
  }

  document.addEventListener('keydown', keyHandler);
  root.querySelectorAll('[data-modal-close]').forEach((btn) => btn.addEventListener('click', closeModal));
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) closeModal(); });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (modalState.submitting) return;
    showBox(errorEl, '');
    modalState.submitting = true;
    submitBtn.disabled = true;
    submitBtn.textContent = busyLabel;
    try {
      await onSubmit(form);
      finishModal();
    } catch (err) {
      modalState.submitting = false;
      submitBtn.disabled = false;
      submitBtn.textContent = submitLabel;
      showBox(errorEl, err.message || 'Не удалось сохранить изменения');
    }
  });

  const firstInput = form.querySelector('input:not([type="checkbox"]), select, textarea');
  if (firstInput) setTimeout(() => firstInput.focus(), 30);
}

function openConfirm({ title, text, confirmLabel = 'Подтвердить', busyLabel = 'Подождите...', onConfirm }) {
  openModal({
    title,
    bodyHtml: `<p class="modal-text">${escapeHtml(text)}</p>`,
    submitLabel: confirmLabel,
    busyLabel,
    danger: true,
    size: 'sm',
    onSubmit: async () => { await onConfirm(); },
  });
}

/* ---------- Рендер ---------- */
function emptyStateHtml(title, text, tab) {
  const icon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;
  return `
    <div class="empty-state-icon">${icon}</div>
    <div style="font-weight:600;color:#374151;margin-bottom:4px;">${escapeHtml(title)}</div>
    <div>${escapeHtml(text)}</div>
    ${tab ? `<div style="margin-top:14px;"><button type="button" class="btn btn-primary btn-sm" data-action="go-tab" data-tab="${tab}">Перейти</button></div>` : ''}`;
}

function updateCounts() {
  const ateCount = state.today.filter((r) => r.ate_today).length;
  $('nav-today-count').textContent = String(ateCount);
  $('nav-students-count').textContent = String(state.students.length);
  $('nav-benefits-count').textContent = String(state.benefits.length);
}

function renderToday() {
  const total = state.today.length;
  const ate = state.today.filter((r) => r.ate_today).length;
  $('stat-total').textContent = String(total);
  $('stat-ate').textContent = String(ate);
  $('stat-not-ate').textContent = String(total - ate);

  const tbody = $('today-body');
  const table = $('today-table');
  const empty = $('today-empty');

  const q = state.todaySearch.trim().toLowerCase();
  const rows = state.today.filter((r) => {
    if (state.todayFilter === 'ate' && !r.ate_today) return false;
    if (state.todayFilter === 'not-ate' && r.ate_today) return false;
    if (q) {
      const haystack = `${r.name || ''} ${r.group || ''}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  if (!rows.length) {
    table.style.display = 'none';
    empty.style.display = 'block';
    if (!state.today.length) {
      empty.innerHTML = emptyStateHtml(
        'Студентов пока нет',
        'Добавьте первого студента в разделе «Студенты», чтобы он появился в этом списке.',
        'students'
      );
    } else {
      empty.innerHTML = emptyStateHtml('Ничего не найдено', 'Попробуйте изменить поисковый запрос или фильтр.');
    }
    return;
  }

  table.style.display = 'table';
  empty.style.display = 'none';
  tbody.innerHTML = rows.map((r) => {
    const status = r.ate_today
      ? '<span class="status-badge status-ate">Поел</span>'
      : '<span class="status-badge status-not-ate">Не поел</span>';
    const action = r.ate_today
      ? `<button type="button" class="btn btn-sm btn-danger-soft" data-action="unmark-meal" data-meal-id="${escapeHtml(r.meal_id)}" data-name="${escapeHtml(r.name || '')}">Убрать отметку</button>`
      : `<button type="button" class="btn btn-sm btn-success-soft" data-action="mark-meal" data-student-id="${escapeHtml(r.student_id)}" data-name="${escapeHtml(r.name || '')}">Отметить</button>`;
    return `
      <tr>
        <td>${status}</td>
        <td>
          <div class="person-cell">
            <div class="avatar">${escapeHtml(initials(r.name))}</div>
            <div class="person-name">${escapeHtml(r.name || 'Без имени')}</div>
          </div>
        </td>
        <td class="group-cell">${escapeHtml(r.group || '—')}</td>
        <td>${renderBenefitChips(r.benefit_ids)}</td>
        <td class="mono">${r.ate_today ? escapeHtml(formatTime(r.eaten_at)) : '—'}</td>
        <td class="td-actions">${action}</td>
      </tr>`;
  }).join('');
}

function renderStudents() {
  const tbody = $('students-body');
  const table = $('students-table');
  const empty = $('students-empty');

  const q = state.studentsSearch.trim().toLowerCase();
  const rows = state.students.filter((s) => {
    if (!q) return true;
    const haystack = `${s.name || ''} ${s.group || ''} ${s.phone || ''}`.toLowerCase();
    return haystack.includes(q);
  });

  if (!rows.length) {
    table.style.display = 'none';
    empty.style.display = 'block';
    empty.innerHTML = state.students.length
      ? emptyStateHtml('Ничего не найдено', 'Попробуйте изменить поисковый запрос.')
      : emptyStateHtml('Студентов пока нет', 'Нажмите «Добавить студента», чтобы добавить того, кто может питаться в столовой.');
    return;
  }

  table.style.display = 'table';
  empty.style.display = 'none';
  tbody.innerHTML = rows.map((s) => `
    <tr>
      <td>
        <div class="person-cell">
          <div class="avatar">${escapeHtml(initials(s.name))}</div>
          <div class="person-name">${escapeHtml(s.name || 'Без имени')}</div>
        </div>
      </td>
      <td class="group-cell">${escapeHtml(s.group || '—')}</td>
      <td class="mono">${escapeHtml(formatPhone(s.phone))}</td>
      <td>${renderBenefitChips(s.benefit_ids)}</td>
      <td class="td-actions">
        <button type="button" class="btn btn-sm btn-secondary" data-action="edit-student" data-student-id="${escapeHtml(s.student_id)}">Редактировать</button>
        <button type="button" class="btn btn-sm btn-danger-soft" data-action="delete-student" data-student-id="${escapeHtml(s.student_id)}">Удалить</button>
      </td>
    </tr>`).join('');
}

function renderBenefits() {
  const tbody = $('benefits-body');
  const table = $('benefits-table');
  const empty = $('benefits-empty');

  if (!state.benefits.length) {
    table.style.display = 'none';
    empty.style.display = 'block';
    empty.innerHTML = emptyStateHtml(
      'Льгот пока нет',
      'Нажмите «Добавить льготу», чтобы создать первую льготу для студентов.'
    );
    return;
  }

  table.style.display = 'table';
  empty.style.display = 'none';
  tbody.innerHTML = state.benefits.map((b) => `
    <tr>
      <td>
        <div class="benefit-name-cell">
          <span class="benefit-dot" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/>
              <line x1="7" y1="7" x2="7.01" y2="7"/>
            </svg>
          </span>
          <span class="benefit-title">${escapeHtml(b.name)}</span>
        </div>
      </td>
      <td>
        <span class="count-pill ${b.students_count > 0 ? 'has-count' : ''}">${Number(b.students_count || 0)}</span>
      </td>
      <td class="td-actions">
        <button type="button" class="btn btn-sm btn-secondary" data-action="edit-benefit" data-benefit-id="${escapeHtml(b.id)}">Редактировать</button>
        <button type="button" class="btn btn-sm btn-danger-soft" data-action="delete-benefit" data-benefit-id="${escapeHtml(b.id)}">Удалить</button>
      </td>
    </tr>`).join('');
}

function renderAll() {
  updateCounts();
  renderBenefits();
  renderStudents();
  renderToday();
}

function loadingRow(colspan) {
  return `<tr><td colspan="${colspan}" style="text-align:center;padding:34px 16px;color:#6b7280;">Загрузка данных...</td></tr>`;
}

function setRefreshing(isRefreshing) {
  refreshBtn.disabled = isRefreshing;
  refreshIcon.classList.toggle('spin', isRefreshing);
}

async function loadAllData() {
  setApiError('');
  setRefreshing(true);
  if (!state.loaded) {
    $('today-table').style.display = 'table';
    $('today-empty').style.display = 'none';
    $('today-body').innerHTML = loadingRow(6);
    $('students-table').style.display = 'table';
    $('students-empty').style.display = 'none';
    $('students-body').innerHTML = loadingRow(5);
    $('benefits-table').style.display = 'table';
    $('benefits-empty').style.display = 'none';
    $('benefits-body').innerHTML = loadingRow(3);
  }
  try {
    const [benefits, students, today] = await Promise.all([
      api('/benefits'),
      api('/students'),
      api('/meals/today'),
    ]);
    state.benefits = Array.isArray(benefits) ? benefits : [];
    state.students = Array.isArray(students) ? students : [];
    state.today = Array.isArray(today) ? today : [];
    state.loaded = true;
    renderAll();
  } catch (err) {
    if (err.status !== 401) {
      setApiError(err.message || 'Не удалось загрузить данные');
      if (!state.loaded) {
        const msg = escapeHtml(err.message || 'Не удалось загрузить данные');
        $('today-body').innerHTML = `<tr><td colspan="6" style="text-align:center;padding:34px 16px;color:#991b1b;">${msg}</td></tr>`;
        $('students-body').innerHTML = `<tr><td colspan="5" style="text-align:center;padding:34px 16px;color:#991b1b;">${msg}</td></tr>`;
        $('benefits-body').innerHTML = `<tr><td colspan="3" style="text-align:center;padding:34px 16px;color:#991b1b;">${msg}</td></tr>`;
      }
    }
  } finally {
    setRefreshing(false);
  }
}

/* ---------- Модалки добавления / редактирования ---------- */
function openStudentModal(student = null) {
  const isEdit = Boolean(student && student.student_id);
  const selectedIds = new Set((student?.benefit_ids || []).map(String));

  const benefitsHtml = state.benefits.length
    ? `<div class="chips">${state.benefits.map((b) => `
        <label class="check-chip">
          <input type="checkbox" name="benefit_ids" value="${escapeHtml(b.id)}" ${selectedIds.has(String(b.id)) ? 'checked' : ''} />
          <span>${escapeHtml(b.name)}</span>
        </label>`).join('')}</div>`
    : `<div class="chips-empty">Льгот пока нет. Студента можно добавить без льготы и назначить её позже в этом же окне редактирования.</div>`;

  const bodyHtml = `
    <div class="field">
      <label for="student-name">Имя и фамилия</label>
      <input id="student-name" name="name" type="text" placeholder="Иван Иванов" value="${escapeHtml(student?.name || '')}" required />
    </div>
    <div class="field-row">
      <div class="field">
        <label for="student-group">Группа</label>
        <input id="student-group" name="group" type="text" placeholder="ИС-21" value="${escapeHtml(student?.group || '')}" required />
      </div>
      <div class="field">
        <label for="student-phone">Телефон</label>
        <input id="student-phone" name="phone" type="tel" inputmode="numeric" maxlength="12" placeholder="9001234567" value="${escapeHtml(student?.phone || '')}" required />
      </div>
    </div>
    <div class="field">
      <label>Льготы</label>
      ${benefitsHtml}
    </div>`;

  openModal({
    title: isEdit ? 'Редактировать студента' : 'Добавить студента',
    subtitle: isEdit
      ? 'Изменения сохранятся в списке студентов и профиле пользователя'
      : 'Студент появится в списке и сможет отмечать питание, если у него есть льгота',
    bodyHtml,
    submitLabel: isEdit ? 'Сохранить изменения' : 'Добавить студента',
    onSubmit: async (form) => {
      const name = form.elements.name.value.trim();
      const group = form.elements.group.value.trim();
      const phone = form.elements.phone.value.trim();
      const benefit_ids = Array.from(form.querySelectorAll('input[name="benefit_ids"]:checked')).map((i) => i.value);

      if (!name) throw new Error('Укажите имя студента');
      if (!group) throw new Error('Укажите группу');
      if (!phone) throw new Error('Укажите номер телефона');

      const payload = { name, group, phone, benefit_ids };
      if (isEdit) {
        await api(`/students/${student.student_id}`, { method: 'PUT', body: payload });
        showToast('Данные студента обновлены');
      } else {
        await api('/students', { method: 'POST', body: payload });
        showToast('Студент добавлен');
      }
      await loadAllData();
    },
  });
}

function openBenefitModal(benefit = null) {
  const isEdit = Boolean(benefit && benefit.id);
  const bodyHtml = `
    <div class="field">
      <label for="benefit-name">Название льготы</label>
      <input id="benefit-name" name="name" type="text" placeholder="Например: Бесплатное питание" value="${escapeHtml(benefit?.name || '')}" required />
      <span class="field-hint">Название должно быть уникальным</span>
    </div>`;

  openModal({
    title: isEdit ? 'Редактировать льготу' : 'Добавить льготу',
    subtitle: isEdit ? 'Новое название сразу отобразится у всех студентов' : 'Создайте льготу, затем назначьте её студентам',
    bodyHtml,
    submitLabel: isEdit ? 'Сохранить изменения' : 'Добавить льготу',
    onSubmit: async (form) => {
      const name = form.elements.name.value.trim();
      if (!name) throw new Error('Укажите название льготы');
      if (isEdit) {
        await api(`/benefits/${benefit.id}`, { method: 'PUT', body: { name } });
        showToast('Льгота обновлена');
      } else {
        await api('/benefits', { method: 'POST', body: { name } });
        showToast('Льгота добавлена');
      }
      await loadAllData();
    },
  });
}

/* ---------- Действия ---------- */
async function handleTodayClick(e) {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  const name = btn.dataset.name || 'Студент';

  if (action === 'mark-meal') {
    btn.disabled = true;
    try {
      await api(`/meals/today/${btn.dataset.studentId}`, { method: 'POST' });
      showToast(`Отметка для «${name}» поставлена`);
      await loadAllData();
    } catch (err) {
      btn.disabled = false;
      showToast(err.message || 'Не удалось поставить отметку', 'error');
    }
    return;
  }

  if (action === 'unmark-meal') {
    const mealId = btn.dataset.mealId;
    openConfirm({
      title: 'Убрать отметку о питании?',
      text: `Убрать отметку для «${name}»? Студент снова будет отмечен как не поевший сегодня.`,
      confirmLabel: 'Убрать отметку',
      busyLabel: 'Удаление...',
      onConfirm: async () => {
        await api(`/meals/${mealId}`, { method: 'DELETE' });
        showToast('Отметка о питании убрана');
        await loadAllData();
      },
    });
  }
}

function handleStudentsClick(e) {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const id = btn.dataset.studentId;
  const student = state.students.find((s) => String(s.student_id) === String(id));

  if (btn.dataset.action === 'edit-student') {
    if (student) openStudentModal(student);
    return;
  }

  if (btn.dataset.action === 'delete-student') {
    if (!student) return;
    openConfirm({
      title: 'Удалить студента?',
      text: `Студент «${student.name || 'Без имени'}» будет удалён из списка и больше не сможет отмечать питание.`,
      confirmLabel: 'Удалить студента',
      busyLabel: 'Удаление...',
      onConfirm: async () => {
        await api(`/students/${student.student_id}`, { method: 'DELETE' });
        showToast('Студент удалён');
        await loadAllData();
      },
    });
  }
}

function handleBenefitsClick(e) {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const id = btn.dataset.benefitId;
  const benefit = state.benefits.find((b) => String(b.id) === String(id));

  if (btn.dataset.action === 'edit-benefit') {
    if (benefit) openBenefitModal(benefit);
    return;
  }

  if (btn.dataset.action === 'delete-benefit') {
    if (!benefit) return;
    const count = Number(benefit.students_count || 0);
    const countNote = count > 0 ? ` Она назначена ${count} студент${count === 1 ? 'у' : 'ам'} и будет у них удалена.` : '';
    openConfirm({
      title: 'Удалить льготу?',
      text: `Льгота «${benefit.name}» будет удалена у всех студентов.${countNote} Это действие нельзя отменить.`,
      confirmLabel: 'Удалить льготу',
      busyLabel: 'Удаление...',
      onConfirm: async () => {
        await api(`/benefits/${benefit.id}`, { method: 'DELETE' });
        showToast('Льгота удалена');
        await loadAllData();
      },
    });
  }
}

/* ---------- Навигация и авторизация ---------- */
function closeSidebar() {
  sidebar.classList.remove('open');
  sidebarOverlay.classList.remove('open');
}

function setTab(tab, { updateHash = true } = {}) {
  if (!TABS.includes(tab)) tab = 'today';
  state.tab = tab;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  document.querySelectorAll('.view').forEach((view) => {
    view.style.display = view.id === 'view-' + tab ? 'block' : 'none';
  });
  const meta = {
    today: ['01 / СЕГОДНЯ', 'Поели сегодня', 'Весь список студентов с отметкой приёма пищи за сегодня'],
    students: ['02 / СПИСОК', 'Студенты', 'Список студентов, которым разрешено питаться в столовой'],
    benefits: ['03 / ПРАВА', 'Льготы', 'Управление льготами студентов'],
    reports: ['04 / АРХИВ', 'Отчёты', 'Сводки и выгрузки по питанию'],
    account: ['05 / АККАУНТ', 'Аккаунт', 'Данные входа и выход из системы'],
  };
  $('page-kicker').textContent = meta[tab][0];
  $('page-title').textContent = meta[tab][1];
  $('page-subtitle').textContent = meta[tab][2];

  if (tab === 'account') {
    renderAccount();
  }
  if (updateHash) {
    try { history.replaceState(null, '', '#' + tab); } catch { /* ignore */ }
  }
  closeSidebar();
}

function renderAccount() {
  const info = getStoredUser() || {};
  const displayName = String(info.name || '').trim()
    || (info.phone ? formatPhone(info.phone) : 'Администратор');
  $('account-name').textContent = displayName;
  $('account-role').textContent = info.role || 'Администратор';
  $('account-avatar').textContent = initials(displayName) || 'А';

  const now = new Date();
  $('account-date').textContent = now.toLocaleDateString('ru-RU', {
    day: '2-digit', month: 'long', year: 'numeric',
    weekday: 'long',
  });
}

function applyUser(user) {
  const info = user || getStoredUser() || {};
  const displayName = String(info.name || '').trim()
    || (info.phone ? formatPhone(info.phone) : 'Администратор');
  $('account-name').textContent = displayName;
  $('account-avatar').textContent = initials(displayName) || 'А';
}

function enterAdmin(user) {
  loginScreen.style.display = 'none';
  adminScreen.style.display = 'block';
  applyUser(user);
  const hashTab = location.hash.replace('#', '');
  setTab(TABS.includes(hashTab) ? hashTab : 'today', { updateHash: false });
  loadAllData();
}

async function handleLogin(e) {
  e.preventDefault();
  showBox(loginError, '');
  const phone = $('login-phone').value.trim();
  const password = $('login-password').value;
  if (!phone || !password) {
    showBox(loginError, 'Введите телефон и пароль');
    return;
  }
  loginSubmit.disabled = true;
  loginSubmit.textContent = 'Вход...';
  try {
    const data = await api('/login', { method: 'POST', body: { phone, password } });
    setToken(data.token);
    setStoredUser(data.user || {});
    $('login-password').value = '';
    enterAdmin(data.user || {});
  } catch (err) {
    showBox(loginError, err.message || 'Неверный телефон или пароль');
  } finally {
    loginSubmit.disabled = false;
    loginSubmit.textContent = 'Войти';
  }
}

function handleLogout() {
  clearToken();
  clearStoredUser();
  $('modal-root').innerHTML = '';
  adminScreen.style.display = 'none';
  loginScreen.style.display = 'flex';
  $('login-password').value = '';
  showBox(loginError, '');
  setApiError('');
  closeSidebar();
}

/* ---------- Слушатели ---------- */
loginForm.addEventListener('submit', handleLogin);
accountLogoutBtn.addEventListener('click', handleLogout);

document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => setTab(btn.dataset.tab));
});

menuToggle.addEventListener('click', () => {
  sidebar.classList.add('open');
  sidebarOverlay.classList.add('open');
});
sidebarOverlay.addEventListener('click', closeSidebar);

refreshBtn.addEventListener('click', () => { loadAllData(); });

$('today-search').addEventListener('input', (e) => {
  state.todaySearch = e.target.value;
  renderToday();
});
$('student-search').addEventListener('input', (e) => {
  state.studentsSearch = e.target.value;
  renderStudents();
});
$('today-filter').addEventListener('click', (e) => {
  const btn = e.target.closest('.segmented-btn');
  if (!btn) return;
  state.todayFilter = btn.dataset.filter;
  document.querySelectorAll('#today-filter .segmented-btn').forEach((b) => {
    b.classList.toggle('active', b === btn);
  });
  renderToday();
});

$('today-body').addEventListener('click', handleTodayClick);
$('students-body').addEventListener('click', handleStudentsClick);
$('benefits-body').addEventListener('click', handleBenefitsClick);

$('add-student-btn').addEventListener('click', () => openStudentModal());
$('add-benefit-btn').addEventListener('click', () => openBenefitModal());

document.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-action="go-tab"]');
  if (!btn) return;
  setTab(btn.dataset.tab);
});

// Инициализация
(function init() {
  if (!getToken()) {
    loginScreen.style.display = 'flex';
    adminScreen.style.display = 'none';
    return;
  }
  adminScreen.style.display = 'block';
  loginScreen.style.display = 'none';
  applyUser();
  const hashTab = location.hash.replace('#', '');
  setTab(TABS.includes(hashTab) ? hashTab : 'today', { updateHash: false });
  loadAllData();
  initReports();
})();
