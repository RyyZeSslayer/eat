import { useEffect, useMemo, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import './App.css';
import { api, formatDateTime } from './api';

const TABS = [
  { id: 'scan', label: 'Сканер' },
  { id: 'profile', label: 'Профиль' },
  { id: 'admin', label: 'Админка' },
];

function normalizePhoneInput(v) {
  return String(v || '').replace(/\D/g, '').slice(0, 11);
}

function phoneTo10(v) {
  const d = String(v || '').replace(/\D/g, '');
  if (d.length === 10) return d;
  if (d.length === 11 && (d.startsWith('7') || d.startsWith('8'))) return d.slice(1);
  return d;
}

export default function App() {
  const [tab, setTab] = useState('scan');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [me, setMe] = useState(null);
  const [isAdmin, setIsAdmin] = useState(false);

  // Форма регистрации
  const [name, setName] = useState('');
  const [group, setGroup] = useState('');
  const [phone, setPhone] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  // Сканер
  const [scanActive, setScanActive] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const scannerRef = useRef(null);
  const scannerDivId = 'qr-reader';
  const lastScanRef = useRef({ text: '', ts: 0 });

  // Админка
  const [benefits, setBenefits] = useState([]);
  const [students, setStudents] = useState([]);
  const [benefitName, setBenefitName] = useState('');
  const [studentForm, setStudentForm] = useState({ id: null, name: '', group: '', phone: '', benefit_ids: [] });
  const [exportFilters, setExportFilters] = useState({ date: '', from: '', to: '', sort: 'time', benefitId: '', userId: '' });
  const [benefitModal, setBenefitModal] = useState(null);
  const [benefitModalName, setBenefitModalName] = useState('');
  const [studentToDelete, setStudentToDelete] = useState(null);

  const registered = !!me?.registered;
  const eatenToday = !!me?.eatenToday;
  const isStudent = !!me?.isStudent;
  const hasBenefit = !!me?.hasBenefit;
  const canEat = isStudent && hasBenefit;

  async function loadAll() {
    setLoading(true);
    setError('');
    try {
      const meData = await api('/me');
      setMe(meData);
      setName(meData?.user?.name || '');
      setGroup(meData?.user?.group || '');
      setPhone(meData?.user?.phone || '');
      const admin = await api('/admin/me').catch(() => ({ isAdmin: false }));
      setIsAdmin(!!admin.isAdmin);
      if (admin.isAdmin) {
        await Promise.all([loadBenefits(), loadStudents()]);
      }
    } catch (e) {
      setError(e.message || 'Ошибка загрузки');
    } finally {
      setLoading(false);
    }
  }

  async function loadBenefits() {
    const rows = await api('/admin/benefits');
    setBenefits(rows);
  }
  async function loadStudents() {
    const rows = await api('/admin/students');
    setStudents(rows);
  }

  useEffect(() => {
    loadAll();
    return () => {
      stopScanner().catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (tab === 'admin' && isAdmin && benefits.length === 0 && students.length === 0) {
      Promise.all([loadBenefits(), loadStudents()]).catch((e) => setError(e.message));
    }
  }, [tab, isAdmin]); // eslint-disable-next-line

  async function saveProfile(e) {
    e.preventDefault();
    setSavingProfile(true);
    setError('');
    setNotice('');
    try {
      const data = await api('/me/register', {
        method: 'POST',
        body: { name: name.trim(), group: group.trim(), phone: phoneTo10(phone) },
      });
      setMe(data);
      setNotice('Данные сохранены.');
    } catch (e) {
      setError(e.data?.message || e.message || 'Не удалось сохранить');
    } finally {
      setSavingProfile(false);
    }
  }

  async function markEat(source = 'manual') {
    setError('');
    setNotice('');
    try {
      const res = await api('/me/eat', { method: 'POST', body: { source } });
      setNotice(res.message || (res.created ? 'Приятного аппетита' : 'Вы сегодня уже ели. Приходите завтра.'));
      const meData = await api('/me');
      setMe(meData);
      return res;
    } catch (e) {
      if (e.status === 403 && e.data?.error === 'no_benefit') {
        setError(e.data?.message || 'У вас нет льготы. Отметка питания недоступна. Обратитесь к администратору.');
      } else {
        setError(e.data?.message || e.message || 'Ошибка отметки питания');
      }
      throw e;
    }
  }

  function isEatQr(text) {
    const t = String(text || '').trim();
    if (!t) return false;
    if (t.includes('start=eat')) return true;
    if (t === 'eat') return true;
    if (t.toLowerCase() === 'canteen-eat') return true;
    return false;
  }

  async function onScanSuccess(decodedText) {
    const now = Date.now();
    if (decodedText === lastScanRef.current.text && now - lastScanRef.current.ts < 4000) return;
    lastScanRef.current = { text: decodedText, ts: now };

    if (!isEatQr(decodedText)) {
      setError('QR-код не подходит для отметки питания.');
      return;
    }
    if (!registered) {
      setError('Сначала заполните профиль (имя, группа, телефон).');
      setTab('profile');
      return;
    }
    if (!isStudent) {
      setError('Вас нет в списке студентов. Отметка питания недоступна. Обратитесь к администратору.');
      return;
    }
    if (!hasBenefit) {
      setError('У вас нет льготы. Отметка питания недоступна. Обратитесь к администратору.');
      return;
    }
    if (scanBusy) return;
    setScanBusy(true);
    try {
      await markEat('qr');
      await stopScanner();
    } catch {
      // ошибка уже показана в markEat
    } finally {
      setScanBusy(false);
    }
  }

  async function startScanner() {
    setError('');
    setNotice('');
    if (!registered) {
      setError('Сначала заполните профиль.');
      setTab('profile');
      return;
    }
    if (!isStudent) {
      setError('Вас нет в списке студентов. Отметка питания недоступна. Обратитесь к администратору.');
      return;
    }
    if (!hasBenefit) {
      setError('У вас нет льготы. Отметка питания недоступна. Обратитесь к администратору.');
      return;
    }

    // 1. Если доступен MAX Bridge — используем нативный сканер
    if (window.WebApp?.openCodeReader) {
      try {
        if (window.WebApp.PermissionsManager) {
          try {
            if (!window.WebApp.PermissionsManager.isInited) {
              await window.WebApp.PermissionsManager.init();
            }
            await window.WebApp.PermissionsManager.requestAccess(
              ['camera'],
              'Для сканирования QR-кода'
            );
          } catch (permErr) {
            const code = permErr?.error?.code;
            if (code?.includes('app_permission_denied')) {
              await window.WebApp.PermissionsManager.openMaxSettings();
              return;
            }
            if (code?.includes('system_permission_denied')) {
              await window.WebApp.PermissionsManager.openSystemSettings();
              return;
            }
            console.warn('PermissionsManager:', permErr);
          }
        }

        const { value } = await window.WebApp.openCodeReader(false);
        if (value) {
          await onScanSuccess(value);
        }
        return;
      } catch (e) {
        console.warn('openCodeReader failed:', e);
        // fall through к html5-qrcode
      }
    }

    // 2. Fallback — html5-qrcode (браузер вне MAX)
    if (scannerRef.current) {
      setScanActive(true);
      return;
    }
    try {
      const scanner = new Html5Qrcode(scannerDivId);
      scannerRef.current = scanner;
      await scanner.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 220, height: 220 }, aspectRatio: 1.0 },
        (decodedText) => { onScanSuccess(decodedText); },
        () => {}
      );
      setScanActive(true);
    } catch (e) {
      console.error(e);
      setError('Не удалось запустить камеру. Проверьте разрешение на доступ к камере.');
      scannerRef.current = null;
      setScanActive(false);
    }
  }

  async function stopScanner() {
    const scanner = scannerRef.current;
    if (!scanner) {
      setScanActive(false);
      return;
    }
    try {
      if (scanner.isScanning) await scanner.stop();
      await scanner.clear();
    } catch {
      // Игнорируем ошибку остановки сканера
    } finally {
      scannerRef.current = null;
      setScanActive(false);
    }
  }

  // Действия в админке
  async function addBenefit(e) {
    e.preventDefault();
    if (!benefitName.trim()) return;
    try {
      await api('/admin/benefits', { method: 'POST', body: { name: benefitName.trim() } });
      setBenefitName('');
      await loadBenefits();
    } catch (e) {
      setError(e.message);
    }
  }
  function renameBenefit(b) {
    setBenefitModal({ type: 'edit', benefit: b });
    setBenefitModalName(b.name || '');
  }
  async function submitRenameBenefit(e) {
    e.preventDefault();
    const b = benefitModal?.benefit;
    const name = benefitModalName.trim();
    if (!b || !name) return;
    try {
      await api(`/admin/benefits/${b.id}`, { method: 'PUT', body: { name } });
      setBenefitModal(null);
      await loadBenefits();
      await loadStudents();
    } catch (e) { setError(e.message); }
  }
  function deleteBenefit(b) {
    setBenefitModal({ type: 'delete', benefit: b });
  }
  async function confirmDeleteBenefit() {
    const b = benefitModal?.benefit;
    if (!b) return;
    try {
      await api(`/admin/benefits/${b.id}`, { method: 'DELETE' });
      setBenefitModal(null);
      await loadBenefits();
      await loadStudents();
    } catch (e) { setError(e.message); }
  }

  function editStudent(s) {
    setStudentForm({
      id: s.id,
      name: s.name || '',
      group: s.group || '',
      phone: s.phone || '',
      benefit_ids: Array.isArray(s.benefit_ids) ? s.benefit_ids.map(String) : [],
    });
    setTab('admin');
  }
  function resetStudentForm() {
    setStudentForm({ id: null, name: '', group: '', phone: '', benefit_ids: [] });
  }
  function toggleBenefitInForm(id) {
    const sid = String(id);
    setStudentForm((prev) => {
      const has = prev.benefit_ids.includes(sid);
      return { ...prev, benefit_ids: has ? prev.benefit_ids.filter(x => x !== sid) : [...prev.benefit_ids, sid] };
    });
  }

  async function saveStudent(e) {
    e.preventDefault();
    setError('');
    try {
      const payload = {
        name: studentForm.name.trim(),
        group: studentForm.group.trim(),
        phone: phoneTo10(studentForm.phone),
        benefit_ids: studentForm.benefit_ids,
      };
      if (studentForm.id) {
        await api(`/admin/students/${studentForm.id}`, { method: 'PUT', body: payload });
      } else {
        await api('/admin/students', { method: 'POST', body: payload });
      }
      resetStudentForm();
      await loadStudents();
      setNotice('Студент сохранён.');
    } catch (e) {
      setError(e.data?.message || e.message || 'Ошибка сохранения студента');
    }
  }

  function deleteStudent(s) {
    setStudentToDelete(s);
  }
  async function confirmDeleteStudent() {
    if (!studentToDelete) return;
    try {
      await api(`/admin/students/${studentToDelete.id}`, { method: 'DELETE' });
      setStudentToDelete(null);
      await loadStudents();
    } catch (e) { setError(e.message); }
  }

  async function exportExcel() {
    setError('');
    try {
      const params = new URLSearchParams();
      Object.entries(exportFilters).forEach(([k, v]) => { if (v) params.set(k, v); });

      const initData = window?.WebApp?.initData || window?.Telegram?.WebApp?.initData || new URLSearchParams(window.location.search).get('initData') || '';
      const headers = {};
      if (initData) headers['x-max-init-data'] = initData;
      const devId = import.meta.env.VITE_DEV_MAX_USER_ID;
      if (!initData && devId) headers['x-dev-max-user-id'] = devId;

      const apiBase = (import.meta.env.VITE_API_URL || '/api').replace(/\/$/, '');
      const res = await fetch(`${apiBase}/admin/export/meals.xlsx?${params.toString()}`, { headers });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.message || data.error || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'meals.xlsx';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e.message || 'Ошибка выгрузки');
    }
  }

  const lastMealText = useMemo(() => {
    if (!me?.meal) return 'Сегодня вы ещё не отмечались.';
    return `Последняя отметка: ${formatDateTime(me.meal.eaten_at)}`;
  }, [me]);

  return (
    <div className="app">
      <div className="phone-frame">
        <header className="header">
          <div>
            <div className="title">Столовая</div>
            <div className="subtitle">Отметка питания по QR</div>
          </div>
          <button className="ghost-btn" onClick={loadAll} disabled={loading}>Обновить</button>
        </header>

        <nav className="tabs">
          {TABS.filter(t => t.id !== 'admin' || isAdmin).map((t) => (
            <button key={t.id} className={`tab ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </nav>

        {error && <div className="banner error">{error}</div>}
        {notice && <div className="banner ok">{notice}</div>}
        {loading && <div className="muted">Загрузка...</div>}

        {!loading && tab === 'scan' && (
          <section className="card">
            <div className="scan-area">
              <div className="scan-box">
                <div id={scannerDivId} className="qr-reader" />
                {!scanActive && <div className="scan-placeholder">Камера выключена</div>}
              </div>
            </div>

            <div className="status-line">
              <span className={`pill ${eatenToday ? 'pill-ok' : 'pill-warn'}`}>
                {eatenToday ? 'Сегодня уже ели' : 'Сегодня ещё не ели'}
              </span>
            </div>
            <div className="muted center">{lastMealText}</div>

            {registered && !isStudent && (
              <div className="hint">
                Вас нет в списке студентов. Отметка питания недоступна. Обратитесь к администратору.
              </div>
            )}
            {registered && isStudent && !hasBenefit && (
              <div className="hint">
                У вас нет льготы. Отметка питания недоступна. Обратитесь к администратору.
              </div>
            )}

            <div className="actions">
              {!scanActive ? (
                <button className="primary" onClick={startScanner} disabled={scanBusy || !canEat}>Сканировать QR</button>
              ) : (
                <button className="secondary" onClick={stopScanner} disabled={scanBusy}>Остановить камеру</button>
              )}
              <button className="secondary" onClick={() => markEat('manual')} disabled={!registered || scanBusy || !canEat}>
                Отметить вручную
              </button>
            </div>

            {!registered && (
              <div className="hint">
                Сначала заполните профиль во вкладке «Профиль», иначе отметка питания не сработает.
              </div>
            )}
          </section>
        )}

        {!loading && tab === 'profile' && (
          <section className="card">
            <h2>Регистрация / профиль</h2>
            <p className="muted">Укажите данные один раз. Телефон — 10 цифр (без +7/8).</p>
            <form className="form" onSubmit={saveProfile}>
              <label>
                Имя
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Иван Иванов" required />
              </label>
              <label>
                Группа
                <input value={group} onChange={(e) => setGroup(e.target.value)} placeholder="ИС-21" required />
              </label>
              <label>
                Номер телефона
                <input
                  value={phone}
                  onChange={(e) => setPhone(normalizePhoneInput(e.target.value))}
                  placeholder="9001234567"
                  inputMode="numeric"
                  required
                />
              </label>
              <button className="primary" type="submit" disabled={savingProfile}>
                {savingProfile ? 'Сохранение...' : 'Сохранить'}
              </button>
            </form>

            <div className="divider" />
            <div className="muted small">
              ID в MAX: <code>{me?.user?.max_user_id || '—'}</code>
            </div>
            <div className="muted small">
              Статус: {registered ? 'зарегистрирован' : 'не зарегистрирован'}
            </div>
            <div className="muted small">
              В списке студентов: {isStudent ? 'да' : 'нет'}
            </div>
            <div className="muted small">
              Льгота: {hasBenefit ? 'есть' : 'нет'}
            </div>
          </section>
        )}

        {!loading && tab === 'admin' && isAdmin && (
          <section className="card admin-card">
            <h2>Админка</h2>

            <div className="admin-block">
              <h3>Льготы</h3>
              <form className="row" onSubmit={addBenefit}>
                <input value={benefitName} onChange={(e) => setBenefitName(e.target.value)} placeholder="Название льготы" />
                <button className="primary small-btn" type="submit">Добавить</button>
              </form>
              <div className="list">
                {benefits.map((b) => (
                  <div className="list-item" key={b.id}>
                    <span>{b.name} <span className="muted">#{b.id}</span></span>
                    <div className="row gap">
                      <button className="secondary small-btn" onClick={() => renameBenefit(b)}>Изм.</button>
                      <button className="danger small-btn" onClick={() => deleteBenefit(b)}>Удал.</button>
                    </div>
                  </div>
                ))}
                {benefits.length === 0 && <div className="muted">Льгот пока нет</div>}
              </div>
            </div>

            <div className="admin-block">
              <h3>{studentForm.id ? 'Редактирование студента' : 'Добавление студента'}</h3>
              <form className="form" onSubmit={saveStudent}>
                <label>Имя<input value={studentForm.name} onChange={(e) => setStudentForm({ ...studentForm, name: e.target.value })} required /></label>
                <label>Группа<input value={studentForm.group} onChange={(e) => setStudentForm({ ...studentForm, group: e.target.value })} required /></label>
                <label>Телефон (10 цифр)<input value={studentForm.phone} onChange={(e) => setStudentForm({ ...studentForm, phone: normalizePhoneInput(e.target.value) })} required /></label>
                <div>
                  <div className="label">Льготы</div>
                  <div className="chips">
                    {benefits.map((b) => (
                      <label key={b.id} className={`chip ${studentForm.benefit_ids.includes(String(b.id)) ? 'chip-on' : ''}`}>
                        <input
                          type="checkbox"
                          checked={studentForm.benefit_ids.includes(String(b.id))}
                          onChange={() => toggleBenefitInForm(b.id)}
                        />
                        <span>{b.name}</span>
                      </label>
                    ))}
                    {benefits.length === 0 && <div className="muted">Сначала добавьте льготы</div>}
                  </div>
                </div>
                <div className="row gap">
                  <button className="primary" type="submit">{studentForm.id ? 'Сохранить изменения' : 'Добавить студента'}</button>
                  {studentForm.id && <button type="button" className="secondary" onClick={resetStudentForm}>Отмена</button>}
                </div>
              </form>
            </div>

            <div className="admin-block">
              <h3>Студенты</h3>
              <div className="list">
                {students.map((s) => (
                  <div className="list-item list-item-col" key={s.id}>
                    <div className="student-main">
                      <div className="student-name">{s.name || 'Без имени'}</div>
                      <div className="muted small">{s.group || '—'} · {s.phone || '—'}</div>
                      <div className="muted small">
                        Льготы: {s.benefit_ids?.length
                          ? s.benefit_ids.map(id => benefits.find(b => String(b.id) === String(id))?.name || `#${id}`).join(', ')
                          : 'нет'}
                      </div>
                    </div>
                    <div className="row gap">
                      <button className="secondary small-btn" onClick={() => editStudent(s)}>Редакт.</button>
                      <button className="danger small-btn" onClick={() => deleteStudent(s)}>Удал.</button>
                    </div>
                  </div>
                ))}
                {students.length === 0 && <div className="muted">Студентов пока нет</div>}
              </div>
            </div>

            <div className="admin-block">
              <h3>Выгрузка в Excel</h3>
              <div className="form">
                <label>Дата (один день)<input type="date" value={exportFilters.date} onChange={(e) => setExportFilters({ ...exportFilters, date: e.target.value })} /></label>
                <div className="row gap">
                  <label className="grow">Период с<input type="date" value={exportFilters.from} onChange={(e) => setExportFilters({ ...exportFilters, from: e.target.value })} /></label>
                  <label className="grow">по<input type="date" value={exportFilters.to} onChange={(e) => setExportFilters({ ...exportFilters, to: e.target.value })} /></label>
                </div>
                <label>Сортировка
                  <select value={exportFilters.sort} onChange={(e) => setExportFilters({ ...exportFilters, sort: e.target.value })}>
                    <option value="time">По времени (раньше - позже)</option>
                    <option value="alpha">По алфавиту</option>
                    <option value="group">По группе</option>
                    <option value="benefit">По льготам</option>
                    <option value="none">Без сортировки (с конца)</option>
                  </select>
                </label>
                <label>Льгота (опционально)
                  <select value={exportFilters.benefitId} onChange={(e) => setExportFilters({ ...exportFilters, benefitId: e.target.value })}>
                    <option value="">Все</option>
                    {benefits.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </label>
                <label>ID пользователя (опционально)
                  <input value={exportFilters.userId} onChange={(e) => setExportFilters({ ...exportFilters, userId: e.target.value.replace(/\D/g, '') })} placeholder="например 12" />
                </label>
                <button className="primary" onClick={exportExcel} type="button">Скачать Excel</button>
              </div>
            </div>
          </section>
        )}

        {benefitModal && (
          <div className="modal-backdrop" onClick={() => setBenefitModal(null)}>
            <div className="modal-card" onClick={(e) => e.stopPropagation()}>
              {benefitModal.type === 'edit' ? (
                <>
                  <h3>Переименовать льготу</h3>
                  <form className="form" onSubmit={submitRenameBenefit}>
                    <input value={benefitModalName} onChange={(e) => setBenefitModalName(e.target.value)} autoFocus />
                    <div className="row gap">
                      <button className="primary small-btn" type="submit">Сохранить</button>
                      <button className="secondary small-btn" type="button" onClick={() => setBenefitModal(null)}>Отмена</button>
                    </div>
                  </form>
                </>
              ) : (
                <>
                  <h3>Удалить льготу?</h3>
                  <p className="muted">Льгота «{benefitModal.benefit?.name}» будет удалена у всех студентов.</p>
                  <div className="row gap">
                    <button className="danger small-btn" type="button" onClick={confirmDeleteBenefit}>Удалить</button>
                    <button className="secondary small-btn" type="button" onClick={() => setBenefitModal(null)}>Отмена</button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {studentToDelete && (
          <div className="modal-backdrop" onClick={() => setStudentToDelete(null)}>
            <div className="modal-card" onClick={(e) => e.stopPropagation()}>
              <h3>Удалить студента?</h3>
              <p className="muted">Студент «{studentToDelete.name || 'Без имени'}» будет удалён из списка и больше не сможет отмечать питание.</p>
              <div className="row gap">
                <button className="danger small-btn" type="button" onClick={confirmDeleteStudent}>Удалить</button>
                <button className="secondary small-btn" type="button" onClick={() => setStudentToDelete(null)}>Отмена</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}