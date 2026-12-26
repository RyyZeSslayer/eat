const express = require('express');
const dayjs = require('dayjs');
const ExcelJS = require('exceljs');
const { authMiddleware, requireAdmin } = require('../middleware/auth');
const { query, withTransaction } = require('../db');
const {
  ensureUser,
  upsertUserProfile,
  getUserStatus,
  markMealForUserId,
} = require('../services/meals');
const {
  parseBenefitIds,
  uniqueIds,
  deleteBenefitAndDetach,
  findStudentRow,
  createStudent,
} = require('../services/students');

const router = express.Router();

function normalizePhone10(input) {
  const digits = String(input || '').replace(/\D/g, '');
  if (digits.length === 10) return digits;
  if (digits.length === 11 && (digits.startsWith('7') || digits.startsWith('8'))) return digits.slice(1);
  return null;
}

router.get('/health', (_req, res) => res.json({ ok: true }));

// Регистрация и статус пользователя
router.get('/me', authMiddleware, async (req, res, next) => {
  try {
    const maxUserId = req.auth.maxUser.maxUserId;
    const status = await getUserStatus(maxUserId);
    // Гарантируем, что базовая запись пользователя существует при первом открытии
    if (!status.user) {
      const created = await ensureUser({ maxUserId, name: '', group: '', phone: null });
      const st = await getUserStatus(maxUserId);
      return res.json({ ...st, user: st.user || created });
    }
    res.json(status);
  } catch (e) { next(e); }
});

router.post('/me/register', authMiddleware, async (req, res, next) => {
  try {
    const { name, group, phone } = req.body || {};
    const phone10 = normalizePhone10(phone);
    if (!name || !String(name).trim()) return res.status(400).json({ error: 'name_required' });
    if (!group || !String(group).trim()) return res.status(400).json({ error: 'group_required' });
    if (!phone10) return res.status(400).json({ error: 'phone_invalid', message: 'Нужны 10 цифр без 7/8' });

    const user = await upsertUserProfile({
      maxUserId: req.auth.maxUser.maxUserId,
      name: String(name).trim(),
      group: String(group).trim(),
      phone: phone10,
    });
    const status = await getUserStatus(user.max_user_id);
    res.json(status);
  } catch (e) {
    if (e && e.code === '23505') {
      return res.status(409).json({ error: 'phone_already_used' });
    }
    next(e);
  }
});

// Отметка питания (после сканирования QR или по кнопке в мини-приложении)
router.post('/me/eat', authMiddleware, async (req, res, next) => {
  try {
    const status = await getUserStatus(req.auth.maxUser.maxUserId);
    if (!status.user) return res.status(400).json({ error: 'user_not_found' });
    if (!status.registered) return res.status(400).json({ error: 'not_registered' });

    if (!status.isStudent) {
      return res.status(403).json({
        error: 'not_student',
        message: 'Вас нет в списке студентов. Отметка питания недоступна. Обратитесь к администратору.',
      });
    }

    if (!status.hasBenefit) {
      return res.status(403).json({
        error: 'no_benefit',
        message: 'У вас нет льготы. Отметка питания недоступна. Обратитесь к администратору.',
      });
    }

    const result = await markMealForUserId(status.user.id);
    res.json({
      ok: true,
      message: result.created ? 'Приятного аппетита' : 'Вы сегодня уже ели. Приходите завтра.',
      created: result.created,
      meal: result.meal,
    });
  } catch (e) { next(e); }
});

// Проверка прав администратора
router.get('/admin/me', authMiddleware, async (req, res, next) => {
  try {
    const dbUser = req.auth.dbUser;
    if (!dbUser) return res.json({ isAdmin: false });
    const { rows } = await query('SELECT 1 FROM admins WHERE user_id = $1', [dbUser.id]);
    res.json({ isAdmin: Boolean(rows[0]) });
  } catch (e) { next(e); }
});

// Временный эндпоинт выдачи админки по номеру телефона (удалить после настройки)
router.post('/admin/grant-by-phone', async (req, res, next) => {
  try {
    const phone10 = normalizePhone10(req.body?.phone);
    if (!phone10) return res.status(400).json({ error: 'phone_invalid' });
    const { rows } = await query('SELECT * FROM users WHERE phone = $1', [phone10]);
    const user = rows[0];
    if (!user) return res.status(404).json({ error: 'user_not_found' });
    await query('INSERT INTO admins (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [user.id]);
    res.json({ ok: true, userId: user.id, phone: phone10 });
  } catch (e) { next(e); }
});

// CRUD льгот
router.get('/admin/benefits', authMiddleware, requireAdmin, async (_req, res, next) => {
  try {
    const { rows } = await query('SELECT * FROM benefits ORDER BY name ASC');
    res.json(rows);
  } catch (e) { next(e); }
});

router.post('/admin/benefits', authMiddleware, requireAdmin, async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'name_required' });
    const { rows } = await query('INSERT INTO benefits (name) VALUES ($1) RETURNING *', [name]);
    res.status(201).json(rows[0]);
  } catch (e) {
    if (e?.code === '23505') return res.status(409).json({ error: 'benefit_exists' });
    next(e);
  }
});

router.put('/admin/benefits/:id', authMiddleware, requireAdmin, async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'name_required' });
    const { rows } = await query('UPDATE benefits SET name=$2 WHERE id=$1 RETURNING *', [req.params.id, name]);
    if (!rows[0]) return res.status(404).json({ error: 'not_found' });
    res.json(rows[0]);
  } catch (e) { next(e); }
});

router.delete('/admin/benefits/:id', authMiddleware, requireAdmin, async (req, res, next) => {
  try {
    const deleted = await deleteBenefitAndDetach(req.params.id);
    if (!deleted) return res.status(404).json({ error: 'not_found' });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// CRUD студентов (админка редактирует таблицу students и синхронизирует users)

router.get('/admin/students', authMiddleware, requireAdmin, async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim();
    const limit = Math.min(Number(req.query.limit || 200), 1000);
    const params = [];
    let where = '';
    if (q) {
      params.push(`%${q}%`);
      where = `WHERE s.name ILIKE $1 OR s."group" ILIKE $1 OR u.phone ILIKE $1`;
    }
    params.push(limit);
    const { rows } = await query(
      `SELECT
         s.id,
         s.user_id,
         s.name,
         s."group",
         COALESCE(
           (SELECT array_agg(b.id::text ORDER BY b.id)
            FROM benefits b
            WHERE (',' || COALESCE(s.benefit_ids, '') || ',') LIKE '%,' || b.id::text || ',%'),
           '{}'
         ) AS benefit_ids,
         u.phone,
         u.max_user_id
       FROM students s
       JOIN users u ON u.id = s.user_id
       WHERE NOT EXISTS (SELECT 1 FROM admins a WHERE a.user_id = u.id)
       ${where ? `AND ${where.slice(6)}` : ''}
       ORDER BY s.id DESC
       LIMIT $${params.length}`,
      params
    );
    res.json(rows.map(r => ({ ...r, benefit_ids: parseBenefitIds(r.benefit_ids) })));
  } catch (e) { next(e); }
});

router.post('/admin/students', authMiddleware, requireAdmin, async (req, res, next) => {
  try {
    const { name, group, phone, max_user_id, benefit_ids } = req.body || {};
    const phone10 = normalizePhone10(phone);
    if (!name || !String(name).trim()) return res.status(400).json({ error: 'name_required' });
    if (!group || !String(group).trim()) return res.status(400).json({ error: 'group_required' });
    if (!phone10) return res.status(400).json({ error: 'phone_invalid' });

    const result = await createStudent({
      name: String(name).trim(),
      group: String(group).trim(),
      phone10,
      maxUserId: max_user_id ? String(max_user_id).trim() : null,
      benefitIds: uniqueIds(parseBenefitIds(benefit_ids)),
    });

    res.status(201).json(await findStudentRow(result.student.id));
  } catch (e) {
    if (e?.code === 'STUDENT_EXISTS') return res.status(409).json({ error: 'student_exists', message: 'Студент с таким телефоном уже есть' });
    if (e?.code === '23505') return res.status(409).json({ error: 'conflict', detail: 'phone or max_user_id already exists' });
    next(e);
  }
});

router.put('/admin/students/:id', authMiddleware, requireAdmin, async (req, res, next) => {
  try {
    const { name, group, phone, benefit_ids } = req.body || {};
    const phone10 = phone ? normalizePhone10(phone) : null;
    if (phone && !phone10) return res.status(400).json({ error: 'phone_invalid' });

    const result = await withTransaction(async (client) => {
      const existing = await client.query(`SELECT s.*, u.phone, u.max_user_id FROM students s JOIN users u ON u.id=s.user_id WHERE s.id=$1`, [req.params.id]);
      if (!existing.rows[0]) return null;
      const row = existing.rows[0];
      const newName = String(name ?? row.name).trim();
      const newGroup = String(group ?? row.group).trim();
      const newBenefitIds = benefit_ids === undefined ? row.benefit_ids : parseBenefitIds(benefit_ids).join(',');
      const newPhone = phone10 || row.phone;

      const s = await client.query(
        `UPDATE students SET name=$2, "group"=$3, benefit_ids=$4, updated_at=NOW() WHERE id=$1 RETURNING *`,
        [req.params.id, newName, newGroup, newBenefitIds]
      );
      const u = await client.query(
        `UPDATE users SET name=$2, "group"=$3, phone=$4, updated_at=NOW() WHERE id=$1 RETURNING *`,
        [row.user_id, newName, newGroup, newPhone]
      );
      return { student: s.rows[0], user: u.rows[0] };
    });

    if (!result) return res.status(404).json({ error: 'not_found' });
    res.json({ ...result.student, phone: result.user.phone, max_user_id: result.user.max_user_id, benefit_ids: parseBenefitIds(result.student.benefit_ids) });
  } catch (e) {
    if (e?.code === '23505') return res.status(409).json({ error: 'conflict' });
    next(e);
  }
});

router.delete('/admin/students/:id', authMiddleware, requireAdmin, async (req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT s.user_id, u.max_user_id
       FROM students s JOIN users u ON u.id = s.user_id
       WHERE s.id = $1`,
      [req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'not_found' });
    // Удаляем только запись студента. Пользователя (users) и приёмы пищи (meals)
    // НЕ трогаем — история питания должна остаться.
    await query('DELETE FROM students WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// Выгрузка отметок питания в Excel
router.get('/admin/export/meals.xlsx', authMiddleware, requireAdmin, async (req, res, next) => {
  try {
    const { date, from, to, sort = 'time', benefitId, userId } = req.query;
    const where = [];
    const params = [];

    if (date) { params.push(date); where.push(`m.meal_date = $${params.length}`); }
    if (from) { params.push(from); where.push(`m.meal_date >= $${params.length}`); }
    if (to) { params.push(to); where.push(`m.meal_date <= $${params.length}`); }
    if (userId) { params.push(userId); where.push(`m.user_id = $${params.length}`); }
    // Фильтр по льготе: в students.benefit_ids ID хранятся через запятую
    if (benefitId) { params.push(`%,${String(benefitId)},%`); where.push(`(',' || COALESCE(s.benefit_ids,'') || ',') LIKE $${params.length}`); }
    // Только студенты, не администраторы
    where.push(`NOT EXISTS (SELECT 1 FROM admins a WHERE a.user_id = u.id)`);

    let orderBy = 'm.eaten_at ASC, m.id ASC';
    if (sort === 'alpha') orderBy = 'LOWER(s.name) ASC, m.eaten_at ASC';
    if (sort === 'group') orderBy = 'LOWER(s."group") ASC, LOWER(s.name) ASC, m.eaten_at ASC';
    if (sort === 'benefit') orderBy = 'benefit_names ASC NULLS LAST, LOWER(s.name) ASC, m.eaten_at ASC';
    if (sort === 'none') orderBy = 'm.id DESC'; // читать с конца, как просили

    const sql = `
      SELECT
        m.id AS meal_id,
        m.meal_date,
        m.eaten_at,
        u.id AS user_id,
        u.phone,
        s.name,
        s."group",
        s.benefit_ids,
        COALESCE(string_agg(DISTINCT b.name, ', ' ORDER BY b.name), '') AS benefit_names
      FROM meals m
      JOIN users u ON u.id = m.user_id
      INNER JOIN students s ON s.user_id = u.id
      LEFT JOIN benefits b ON (',' || COALESCE(s.benefit_ids,'') || ',') LIKE '%,' || b.id::text || ',%'
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      GROUP BY m.id, m.meal_date, m.eaten_at, u.id, u.phone, s.name, s."group", s.benefit_ids
      ORDER BY ${orderBy}
    `;

    const { rows } = await query(sql, params);

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Питание');
    ws.columns = [
      { header: 'Дата', key: 'meal_date', width: 12 },
      { header: 'Время', key: 'time', width: 10 },
      { header: 'ФИО/Имя', key: 'name', width: 28 },
      { header: 'Группа', key: 'group', width: 14 },
      { header: 'Телефон', key: 'phone', width: 14 },
      { header: 'Льготы', key: 'benefit_names', width: 28 },
      { header: 'ID пользователя', key: 'user_id', width: 12 },
      { header: 'ID записи', key: 'meal_id', width: 10 },
    ];
    rows.forEach(r => {
      ws.addRow({
        meal_date: dayjs(r.meal_date).format('YYYY-MM-DD'),
        time: dayjs(r.eaten_at).format('HH:mm:ss'),
        name: r.name || '',
        group: r.group || '',
        phone: r.phone || '',
        benefit_names: r.benefit_names || '',
        user_id: r.user_id,
        meal_id: r.meal_id,
      });
    });
    ws.getRow(1).font = { bold: true };
    ws.autoFilter = { from: 'A1', to: 'H1' };

    const fileName = `meals_${dayjs().format('YYYY-MM-DD_HH-mm')}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (e) { next(e); }
});

module.exports = router;
