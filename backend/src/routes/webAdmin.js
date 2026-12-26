const express = require('express');
const { webAdminAuth } = require('../middleware/webAuth');
const { query, withTransaction } = require('../db');
const { verifyPassword, generateToken, normalizePhone10 } = require('../services/webAuth');
const {
  parseBenefitIds,
  uniqueIds,
  deleteBenefitAndDetach,
  findStudentRow,
  createStudent,
} = require('../services/students');

const router = express.Router();

function benefitIdsSql(alias = 's') {
  return `(',' || COALESCE(${alias}.benefit_ids, '') || ',') LIKE '%,' || b.id::text || ',%'`;
}

// --- Вход в веб-админку (телефон + пароль) ---
router.post('/login', async (req, res, next) => {
  try {
    const { phone, password } = req.body || {};
    const user = await verifyPassword(phone, password);
    if (!user) {
      return res.status(401).json({ error: 'invalid_credentials', message: 'Неверный телефон или пароль' });
    }
    const token = generateToken({
      userId: user.userId,
      maxUserId: user.maxUserId,
      phone: user.phone,
    });
    res.json({ ok: true, token, user });
  } catch (e) { next(e); }
});

router.get('/me', webAdminAuth, (req, res) => {
  const { userId, maxUserId, phone } = req.webAdmin || {};
  res.json({ ok: true, user: { userId, maxUserId, phone } });
});

// --- Кто поел сегодня: весь список студентов с отметками ---
router.get('/meals/today', webAdminAuth, async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim();
    const params = [];
    let where = '';
    if (q) {
      params.push(`%${q}%`);
      where = `WHERE s.name ILIKE $1 OR s."group" ILIKE $1`;
    }

    const { rows } = await query(
      `SELECT
         s.id AS student_id,
         s.user_id,
         s.name,
         s."group",
         COALESCE(array_agg(b.id::text ORDER BY b.id) FILTER (WHERE b.id IS NOT NULL), '{}') AS benefit_ids,
         COALESCE(string_agg(DISTINCT b.name, ', ' ORDER BY b.name), '') AS benefit_names,
         m.id AS meal_id,
         m.eaten_at,
         (m.id IS NOT NULL) AS ate_today
       FROM students s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN meals m ON m.user_id = s.user_id AND m.meal_date = CURRENT_DATE
       LEFT JOIN benefits b ON ${benefitIdsSql('s')}
       ${where}
       GROUP BY s.id, s.user_id, s.name, s."group", s.benefit_ids, m.id, m.eaten_at
       ORDER BY (m.id IS NOT NULL) DESC, m.eaten_at ASC NULLS LAST, LOWER(s.name) ASC, s.id ASC`,
      params
    );

    res.json(rows.map(r => ({
      ...r,
      benefit_ids: parseBenefitIds(r.benefit_ids),
      ate_today: Boolean(r.ate_today),
    })));
  } catch (e) { next(e); }
});

// --- Отметить питание студента за сегодня (действие администратора) ---
router.post('/meals/today/:studentId', webAdminAuth, async (req, res, next) => {
  try {
    const { rows } = await query('SELECT id, user_id FROM students WHERE id = $1', [req.params.studentId]);
    if (!rows[0]) return res.status(404).json({ error: 'student_not_found', message: 'Студент не найден' });

    await query(
      `INSERT INTO meals (user_id, meal_date, eaten_at)
       VALUES ($1, CURRENT_DATE, NOW())
       ON CONFLICT (user_id, meal_date) DO NOTHING`,
      [rows[0].user_id]
    );
    res.json({ ok: true, message: 'Отметка о питании поставлена' });
  } catch (e) { next(e); }
});

// --- Убрать отметку о питании за сегодня (откатить приём пищи) ---
router.delete('/meals/:mealId', webAdminAuth, async (req, res, next) => {
  try {
    const { rows } = await query(
      `DELETE FROM meals
       WHERE id = $1 AND meal_date = CURRENT_DATE
       RETURNING id, user_id`,
      [req.params.mealId]
    );
    if (!rows[0]) return res.status(404).json({ error: 'meal_not_found', message: 'Отметка не найдена' });
    res.json({ ok: true, message: 'Отметка о питании удалена' });
  } catch (e) { next(e); }
});

// --- Список студентов (таблица students, добавленных администратором) ---
router.get('/students', webAdminAuth, async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim();
    const limit = Math.min(Number(req.query.limit || 500), 1000);
    const params = [];
    let where = '';
    if (q) {
      params.push(`%${q}%`);
      where = `WHERE s.name ILIKE $1 OR s."group" ILIKE $1 OR u.phone ILIKE $1`;
    }
    params.push(limit);

    const { rows } = await query(
      `SELECT
         s.id AS student_id,
         s.user_id,
         s.name,
         s."group",
         u.phone,
         u.max_user_id,
         COALESCE(array_agg(b.id::text ORDER BY b.id) FILTER (WHERE b.id IS NOT NULL), '{}') AS benefit_ids,
         COALESCE(string_agg(DISTINCT b.name, ', ' ORDER BY b.name), '') AS benefit_names
       FROM students s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN benefits b ON ${benefitIdsSql('s')}
       ${where}
       GROUP BY s.id, s.user_id, s.name, s."group", u.phone, u.max_user_id, s.benefit_ids
       ORDER BY LOWER(s.name) ASC, s.id ASC
       LIMIT $${params.length}`,
      params
    );

    res.json(rows.map(r => ({
      ...r,
      benefit_ids: parseBenefitIds(r.benefit_ids),
    })));
  } catch (e) { next(e); }
});

// --- Добавить студента ---
router.post('/students', webAdminAuth, async (req, res, next) => {
  try {
    const { name, group, phone, max_user_id, benefit_ids } = req.body || {};
    const cleanName = String(name || '').trim();
    const cleanGroup = String(group || '').trim();
    const phone10 = normalizePhone10(phone);

    if (!cleanName) return res.status(400).json({ error: 'name_required', message: 'Укажите имя студента' });
    if (!cleanGroup) return res.status(400).json({ error: 'group_required', message: 'Укажите группу' });
    if (!phone10) return res.status(400).json({ error: 'phone_invalid', message: 'Телефон должен содержать 10 цифр' });

    const result = await createStudent({
      name: cleanName,
      group: cleanGroup,
      phone10,
      maxUserId: max_user_id ? String(max_user_id).trim() : null,
      benefitIds: uniqueIds(parseBenefitIds(benefit_ids)),
    });

    const student = await findStudentRow(result.student.id);
    res.status(201).json(student);
  } catch (e) {
    if (e?.code === 'STUDENT_EXISTS') {
      return res.status(409).json({ error: 'student_exists', message: 'Студент с таким телефоном уже есть в списке' });
    }
    if (e?.code === '23505') {
      return res.status(409).json({ error: 'conflict', message: 'Пользователь с таким телефоном или MAX ID уже существует' });
    }
    next(e);
  }
});

// --- Редактировать студента ---
router.put('/students/:id', webAdminAuth, async (req, res, next) => {
  try {
    const { name, group, phone, benefit_ids } = req.body || {};

    const existing = await query(
      `SELECT s.*, u.phone, u.max_user_id
       FROM students s JOIN users u ON u.id = s.user_id
       WHERE s.id = $1`,
      [req.params.id]
    );
    if (!existing.rows[0]) return res.status(404).json({ error: 'not_found', message: 'Студент не найден' });
    const row = existing.rows[0];

    const newName = name !== undefined ? String(name || '').trim() : row.name;
    const newGroup = group !== undefined ? String(group || '').trim() : row.group;
    if (!newName) return res.status(400).json({ error: 'name_required', message: 'Укажите имя студента' });
    if (!newGroup) return res.status(400).json({ error: 'group_required', message: 'Укажите группу' });

    let newPhone = row.phone;
    if (phone !== undefined && phone !== null && String(phone).trim() !== '') {
      const phone10 = normalizePhone10(phone);
      if (!phone10) return res.status(400).json({ error: 'phone_invalid', message: 'Телефон должен содержать 10 цифр' });
      newPhone = phone10;
    }

    const newBenefitIds = benefit_ids === undefined
      ? row.benefit_ids
      : uniqueIds(parseBenefitIds(benefit_ids)).join(',');

    await withTransaction(async (client) => {
      await client.query(
        `UPDATE students SET name = $2, "group" = $3, benefit_ids = $4, updated_at = NOW() WHERE id = $1`,
        [req.params.id, newName, newGroup, newBenefitIds]
      );
      await client.query(
        `UPDATE users SET name = $2, "group" = $3, phone = $4, updated_at = NOW() WHERE id = $1`,
        [row.user_id, newName, newGroup, newPhone]
      );
    });

    res.json(await findStudentRow(req.params.id));
  } catch (e) {
    if (e?.code === '23505') {
      return res.status(409).json({ error: 'conflict', message: 'Пользователь с таким телефоном уже существует' });
    }
    next(e);
  }
});

// --- Удалить студента ---
router.delete('/students/:id', webAdminAuth, async (req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT s.id, s.user_id, u.max_user_id
       FROM students s JOIN users u ON u.id = s.user_id
       WHERE s.id = $1`,
      [req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'not_found', message: 'Студент не найден' });

    await withTransaction(async (client) => {
      await client.query('DELETE FROM students WHERE id = $1', [req.params.id]);
      // Пользователя, созданного администратором вручную, удаляем вместе с ним.
      // Реального пользователя из мини-приложения оставляем в users.
      if (String(rows[0].max_user_id || '').startsWith('manual:')) {
        await client.query('DELETE FROM users WHERE id = $1', [rows[0].user_id]);
      }
    });

    res.json({ ok: true, message: 'Студент удалён' });
  } catch (e) { next(e); }
});

// --- Льготы ---
router.get('/benefits', webAdminAuth, async (_req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT
         b.id,
         b.name,
         b.created_at,
         (
           SELECT COUNT(*)::int FROM students s
           WHERE (',' || COALESCE(s.benefit_ids, '') || ',') LIKE '%,' || b.id::text || ',%'
         ) AS students_count
       FROM benefits b
       ORDER BY LOWER(b.name) ASC, b.id ASC`
    );
    res.json(rows);
  } catch (e) { next(e); }
});

router.post('/benefits', webAdminAuth, async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'name_required', message: 'Укажите название льготы' });
    const { rows } = await query(
      'INSERT INTO benefits (name) VALUES ($1) RETURNING id, name, created_at',
      [name]
    );
    res.status(201).json({ ...rows[0], students_count: 0 });
  } catch (e) {
    if (e?.code === '23505') {
      return res.status(409).json({ error: 'benefit_exists', message: 'Льгота с таким названием уже существует' });
    }
    next(e);
  }
});

router.put('/benefits/:id', webAdminAuth, async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'name_required', message: 'Укажите название льготы' });
    const { rows } = await query(
      'UPDATE benefits SET name = $2 WHERE id = $1 RETURNING id, name, created_at',
      [req.params.id, name]
    );
    if (!rows[0]) return res.status(404).json({ error: 'not_found', message: 'Льгота не найдена' });
    const count = await query(
      `SELECT COUNT(*)::int AS cnt FROM students s
       WHERE (',' || COALESCE(s.benefit_ids, '') || ',') LIKE '%,' || $1 || ',%'`,
      [rows[0].id]
    );
    res.json({ ...rows[0], students_count: count.rows[0]?.cnt || 0 });
  } catch (e) {
    if (e?.code === '23505') {
      return res.status(409).json({ error: 'benefit_exists', message: 'Льгота с таким названием уже существует' });
    }
    next(e);
  }
});

router.delete('/benefits/:id', webAdminAuth, async (req, res, next) => {
  try {
    const deleted = await deleteBenefitAndDetach(req.params.id);
    if (!deleted) return res.status(404).json({ error: 'not_found', message: 'Льгота не найдена' });
    res.json({ ok: true, message: 'Льгота удалена' });
  } catch (e) { next(e); }
});

module.exports = router;
