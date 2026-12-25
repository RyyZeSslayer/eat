const API = '/api/web-admin';
const TOKEN_KEY = 'qrst_admin_token';

const loginScreen = document.getElementById('login-screen');
const adminScreen = document.getElementById('admin-screen');
const loginForm = document.getElementById('login-form');
const loginError = document.getElementById('login-error');
const logoutBtn = document.getElementById('logout-btn');
const userInfo = document.getElementById('user-info');
const apiError = document.getElementById('api-error');

const todayBody = document.getElementById('today-body');
const todayEmpty = document.getElementById('today-empty');
const refreshToday = document.getElementById('refresh-today');

const studentsBody = document.getElementById('students-body');
const studentsEmpty = document.getElementById('students-empty');
const studentSearch = document.getElementById('student-search');

function showError(el, msg) {
  el.textContent = msg;
  el.style.display = msg ? 'block' : 'none';
}

function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

function setToken(token) {
  localStorage.setItem(TOKEN_KEY, token);
}

function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  const token = getToken();
  if (token) headers['Authorization'] = 'Bearer ' + token;
  if (body) headers['Content-Type'] = 'application/json';

  const res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (res.status === 401) {
    clearToken();
    location.reload();
    throw new Error('unauthorized');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error || 'Ошибка ' + res.status);
  return data;
}

function formatTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function renderBenefits(ids, names) {
  const arr = Array.isArray(ids) ? ids : (String(ids || '').split(',').filter(Boolean));
  if (arr.length === 0) return '<span class="muted">нет</span>';
  return arr.map((id, i) => {
    const name = names ? (String(names[i] || 'Льгота #' + id)) : ('Льгота #' + id);
    return '<span class="benefit-chip">' + escapeHtml(name) + '</span>';
  }).join('');
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function loadToday() {
  try {
    const rows = await api('/meals/today');
    todayBody.innerHTML = '';
    if (rows.length === 0) {
      todayEmpty.style.display = 'block';
      todayTable.style.display = 'none';
      return;
    }
    todayEmpty.style.display = 'none';
    todayTable.style.display = 'table';
    rows.forEach(r => {
      const tr = document.createElement('tr');
      tr.innerHTML =
        '<td>' + formatTime(r.eaten_at) + '</td>' +
        '<td>' + escapeHtml(r.name || '') + '</td>' +
        '<td>' + escapeHtml(r.group || '') + '</td>' +
        '<td>' + escapeHtml(r.phone || '') + '</td>' +
        '<td>' + renderBenefits(r.benefit_ids, r.benefit_names ? String(r.benefit_names).split(', ') : []) + '</td>' +
        '<td><button class="btn-remove" data-meal-id="' + r.meal_id + '">Убрать отметку</button></td>';
      todayBody.appendChild(tr);
    });
  } catch (e) {
    showError(apiError, e.message || 'Не удалось загрузить список поевших');
  }
}

async function loadStudents() {
  try {
    const rows = await api('/students?q=' + encodeURIComponent(studentSearch.value));
    studentsBody.innerHTML = '';
    if (rows.length === 0) {
      studentsEmpty.style.display = 'block';
      studentsTable.style.display = 'none';
      return;
    }
    studentsEmpty.style.display = 'none';
    studentsTable.style.display = 'table';
    rows.forEach(r => {
      const tr = document.createElement('tr');
      tr.innerHTML =
        '<td>' + escapeHtml(r.name || '') + '</td>' +
        '<td>' + escapeHtml(r.group || '') + '</td>' +
        '<td>' + escapeHtml(r.phone || '') + '</td>' +
        '<td>' + renderBenefits(r.benefit_ids, r.benefit_names ? String(r.benefit_names).split(', ') : []) + '</td>' +
        '<td><span class="' + (r.ate_today ? 'ate-yes' : 'ate-no') + '">' + (r.ate_today ? 'Да' : 'Нет') + '</span></td>' +
        '<td>' +
        '<button class="btn-add" data-student-id="' + r.student_id + '" data-action="add">Выдать льготу</button> ' +
        '<button class="btn-remove" data-student-id="' + r.student_id + '" data-action="remove">Убрать льготу</button>' +
        '</td>';
      studentsBody.appendChild(tr);
    });
  } catch (e) {
    showError(apiError, e.message || 'Не удалось загрузить список студентов');
  }
}

async function handleLogin(e) {
  e.preventDefault();
  showError(loginError, '');
  const phone = document.getElementById('login-phone').value.trim();
  const password = document.getElementById('login-password').value;
  try {
    const data = await api('/login', { method: 'POST', body: { phone, password } });
    setToken(data.token);
    userInfo.textContent = 'Вход: ' + (data.user && data.user.name ? data.user.name : data.user.phone);
    loginScreen.style.display = 'none';
    adminScreen.style.display = 'block';
    loadToday();
    loadStudents();
  } catch (err) {
    showError(loginError, err.message || 'Неверный телефон или пароль');
  }
}

function handleLogout() {
  clearToken();
  loginScreen.style.display = 'block';
  adminScreen.style.display = 'none';
  showError(apiError, '');
}

async function handleTodayClick(e) {
  if (!e.target.classList.contains('btn-remove')) return;
  const mealId = e.target.dataset.mealId;
  if (!confirm('Убрать отметку о питании за сегодня?')) return;
  try {
    await api('/meals/' + mealId, { method: 'DELETE' });
    loadToday();
    loadStudents();
  } catch (err) {
    showError(apiError, err.message || 'Не удалось убрать отметку');
  }
}

async function handleStudentClick(e) {
  const btn = e.target.closest('.btn-add, .btn-remove');
  if (!btn) return;
  const studentId = btn.dataset.studentId;
  const action = btn.dataset.action;
  try {
    await api('/students/' + studentId + '/benefit', { method: 'POST', body: { benefit_id: null, action } });
    // В текущей реализации benefit_id не обязателен, action=add/remove управляется на бэкенде?
    // Для полноты передадим benefit_id из выбранного селекта — пока просто обновим список
    loadStudents();
  } catch (err) {
    showError(apiError, err.message || 'Не удалось обновить льготу');
  }
}

const todayTable = document.getElementById('today-table');
const studentsTable = document.getElementById('students-table');

loginForm.addEventListener('submit', handleLogin);
logoutBtn.addEventListener('click', handleLogout);
refreshToday.addEventListener('click', loadToday);
todayBody.addEventListener('click', handleTodayClick);
studentsBody.addEventListener('click', handleStudentClick);
studentSearch.addEventListener('input', loadStudents);

// Инициализация
(function init() {
  const token = getToken();
  if (token) {
    // Покажем экран админки, загрузка данных произойдёт при проверке токена на бэкенде
    loginScreen.style.display = 'none';
    adminScreen.style.display = 'block';
    userInfo.textContent = 'Сессия активна';
    loadToday();
    loadStudents();
  } else {
    loginScreen.style.display = 'block';
    adminScreen.style.display = 'none';
  }
})();
