const express = require('express');
const dayjs = require('dayjs');
const { webAdminAuth } = require('../middleware/webAuth');
const { query } = require('../db');
const { verifyPassword, generateToken, normalizePhone10 } = require('../services/webAuth');
const { getUserByMaxId } = require('../services/meals');

const router = express.Router();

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

// --- Кто поел сегодня ---
router.get('/meals/today', webAdminAuth, async (req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT
         m.id AS meal_id,
         m.eaten_at,
         u.id AS user_id,
         u.name,
         u."group",
         u.phone,
         s.benefit_ids,
         COALESCE(string_agg(DISTINCT b.name, ', ' ORDER BY b.name), '') AS benefit_names
       FROM meals m
       JOIN users u ON u.id = m.user_id
       LEFT JOIN students s ON s.user_id = u.id
       LEFT JOIN benefits b ON (',' || COALESCE(s.benefit_ids,'') || ',') LIKE '%,' || b.id::text || ',%'
       WHERE m.meal_date = CURRENT_DATE
       GROUP BY m.id, m.eaten_at, u.id, u.name, u."group", u.phone, s.benefit_ids
       ORDER BY m.eaten_at ASC`
    );
    res.json(rows.map(r => ({
      ...r,
      benefit_ids: r.benefit_ids ? String(r.benefit_ids).split(',').filter(Boolean) : [],
    })));
  } catch (e) { next(e); }
});

// --- Список студентов (кто может кушать) с льготами ---
router.get('/students', webAdminAuth, async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim();
    const params = [];
    let where = '';
    if (q) {
      params.push(`%${q}%`);
      where = `WHERE s.name ILIKE $1 OR s."group" ILIKE $1 OR u.phone ILIKE $1`;
    }
    params.push(200);
    const { rows } = await query(
      `SELECT
         s.id AS student_id,
         s.user_id,
         s.name,
         s."group",
         u.phone,
         s.benefit_ids,
         COALESCE(string_agg(DISTINCT b.name, ', ' ORDER BY b.name), '') AS benefit_names,
         EXISTS (
           SELECT 1 FROM meals m
           WHERE m.user_id = s.user_id AND m.meal_date = CURRENT_DATE
         ) AS ate_today
       FROM students s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN benefits b ON (',' || COALESCE(s.benefit_ids,'') || ',') LIKE '%,' || b.id::text || ',%'
       ${where}
       GROUP BY s.id, s.user_id, s.name, s."group", u.phone, s.benefit_ids
       ORDER BY s.name ASC
       LIMIT $${params.length}`,
      params
    );
    res.json(rows.map(r => ({
      ...r,
      benefit_ids: r.benefit_ids ? String(r.benefit_ids).split(',').filter(Boolean) : [],
      ate_today: Boolean(r.ate_today),
    })));
  } catch (e) { next(e); }
});

// --- Назначить/убрать льготу студенту (MVP: benefit_id опционален) ---
router.post('/students/:studentId/benefit', webAdminAuth, async (req, res, next) => {
  try {
    const { benefit_id, action = 'add' } = req.body || {};

    // Проверим, что студент существует
    const { rows: studentRows } = await query(
      `SELECT s.id, s.user_id, s.benefit_ids FROM students s WHERE s.id = $1`,
      [req.params.studentId]
    );
    if (!studentRows[0]) return res.status(404).json({ error: 'student_not_found' });

    const current = String(studentRows[0].benefit_ids || '').split(',').filter(Boolean);
    let nextIds = current;

    if (benefit_id) {
      const idStr = String(benefit_id);
      if (action === 'remove') {
        nextIds = current.filter(id => id !== idStr);
      } else {
        if (!current.includes(idStr)) nextIds = [...current, idStr];
      }
    }

    await query(
      `UPDATE students SET benefit_ids = $2, updated_at = NOW() WHERE id = $1`,
      [req.params.studentId, nextIds.join(',')]
    );

    const { rows: updated } = await query(
      `SELECT s.id, s.name, s.benefit_ids, u.phone
       FROM students s JOIN users u ON u.id = s.user_id
       WHERE s.id = $1`,
      [req.params.studentId]
    );
    res.json({ ok: true, student: { ...updated[0], benefit_ids: nextIds } });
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
    if (!rows[0]) return res.status(404).json({ error: 'meal_not_found' });
    res.json({ ok: true, message: 'Отметка о питании удалена' });
  } catch (e) { next(e); }
});

module.exports = router;
