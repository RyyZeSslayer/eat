const express = require('express');
const dayjs = require('dayjs');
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
const { getReportData, getAvailableDates } = require('../services/reports');
const ExcelJS = require('exceljs');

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
       WHERE NOT EXISTS (SELECT 1 FROM admins a WHERE a.user_id = u.id)
       ${where ? `AND ${where.slice(6)}` : ''}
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
       WHERE NOT EXISTS (SELECT 1 FROM admins a WHERE a.user_id = u.id)
       ${where ? `AND ${where.slice(6)}` : ''}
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

        // Удаляем только запись студента. Пользователя (users) и приёмы пищи (meals)
    // НЕ трогаем — история питания должна остаться.
    await query('DELETE FROM students WHERE id = $1', [req.params.id]);

    res.json({ ok: true, message: 'Студент удалён из списка, история питания сохранена' });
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

// --- Отчёты: данные для предпросмотра ---
router.get('/reports/data', webAdminAuth, async (req, res, next) => {
  try {
    const { date, from, to, sort = 'alpha', benefitId, groupWithin = 'alpha' } = req.query;
    const rows = await getReportData({
      date: date || null,
      from: from || null,
      to: to || null,
      sort,
      benefitId: benefitId || null,
      groupWithinBenefit: groupWithin,
    });

    // Фильтр по льготе на фронтенде/бэкенде (если передана benefitId)
    let filtered = rows;
    if (benefitId) {
      filtered = rows.filter((r) => r.benefit_ids.includes(String(benefitId)));
    }

    res.json({ rows: filtered, total: filtered.length });
  } catch (e) { next(e); }
});

// --- Отчёты: доступные даты ---
router.get('/reports/dates', webAdminAuth, async (_req, res, next) => {
  try {
    const dates = await getAvailableDates();
    res.json(dates);
  } catch (e) { next(e); }
});

// --- Отчёты: экспорт в Excel (по листу на каждый день) ---
router.get('/reports/export.xlsx', webAdminAuth, async (req, res, next) => {
  try {
    const { date, from, to, sort = 'alpha', benefitId, groupWithin = 'alpha' } = req.query;
    const rows = await getReportData({
      date: date || null,
      from: from || null,
      to: to || null,
      sort,
      benefitId: benefitId || null,
      groupWithinBenefit: groupWithin,
    });

    let filtered = rows;
    if (benefitId) {
      filtered = rows.filter((r) => r.benefit_ids.includes(String(benefitId)));
    }

    // Группируем по дате отчёта
    const byDate = {};
    for (const r of filtered) {
      const d = r.report_date || dayjs().format('YYYY-MM-DD');
      if (!byDate[d]) byDate[d] = [];
      byDate[d].push(r);
    }

    const wb = new ExcelJS.Workbook();
    wb.creator = 'Админ-панель столовой';
    wb.title = 'Отчёт по питанию';

    const dateKeys = Object.keys(byDate).sort();

    for (const d of dateKeys) {
      const sheetName = dayjs(d).format('DD-MM-YYYY');
      const ws = wb.addWorksheet(sheetName);

      ws.columns = [
        { header: '#', key: 'num', width: 6 },
        { header: 'ФИО', key: 'name', width: 30 },
        { header: 'Группа', key: 'group', width: 14 },
        { header: 'Льготы', key: 'benefits', width: 30 },
        { header: 'Поел', key: 'ate', width: 10 },
        { header: 'Время', key: 'time', width: 14 },
      ];

      ws.getRow(1).font = { bold: true };
      ws.getRow(1).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF1F2937' },
      };
      ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };

      const dayRows = byDate[d];
      if (sort === 'benefit') {
        // Сгруппировать по льготе внутри листа
        const byBenefit = {};
        for (const r of dayRows) {
          const key = r.benefit || 'Без льготы';
          if (!byBenefit[key]) byBenefit[key] = [];
          byBenefit[key].push(r);
        }
        let rowNum = 2;
        const benefitKeys = Object.keys(byBenefit).sort();
        for (const bk of benefitKeys) {
          const groupRows = byBenefit[bk];
          ws.mergeCells(`A${rowNum}:F${rowNum}`);
          const hRow = ws.getRow(rowNum);
          hRow.getCell('A').value = bk;
          hRow.font = { bold: true, size: 12, color: { argb: 'FF0F766E' } };
          hRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFECFDF5' } };
          rowNum++;
          for (const [i, r] of groupRows.entries()) {
            const row = ws.getRow(rowNum);
            row.getCell('num').value = rowNum - 1;
            row.getCell('name').value = r.name;
            row.getCell('group').value = r.group;
            row.getCell('benefits').value = r.benefit_names.join(', ');
            row.getCell('ate').value = r.ate_today ? 'Да' : 'Нет';
            row.getCell('time').value = r.eaten_at ? dayjs(r.eaten_at).format('HH:mm:ss') : '—';
            rowNum++;
          }
        }
      } else {
        for (const [i, r] of dayRows.entries()) {
          const row = ws.getRow(i + 2);
          row.getCell('num').value = i + 1;
          row.getCell('name').value = r.name;
          row.getCell('group').value = r.group;
          row.getCell('benefits').value = r.benefit_names.join(', ');
          row.getCell('ate').value = r.ate_today ? 'Да' : 'Нет';
          row.getCell('time').value = r.eaten_at ? dayjs(r.eaten_at).format('HH:mm:ss') : '—';
        }
      }

      // Автоширина имён
      ws.getColumn('name').width = 30;
      ws.getColumn('benefits').width = 30;

      // Итоги по дню
      const ateCount = dayRows.filter((r) => r.ate_today).length;
      const notAteCount = dayRows.length - ateCount;

      // Определяем последнюю занятую строку (учитывая группировку по льготам)
      const lastDataRow = ws.rowCount;

      // Добавляем 2 пустые строки
      ws.addRow([]);
      ws.addRow([]);

      const totalRow = lastDataRow + 3;
      ws.getRow(totalRow).getCell('A').value = 'ИТОГО:';
      ws.getRow(totalRow).getCell('B').value = `Поело: ${ateCount}`;
      ws.getRow(totalRow).getCell('C').value = `Не ело: ${notAteCount}`;
      ws.getRow(totalRow).getCell('D').value = `Всего: ${dayRows.length}`;
      ws.getRow(totalRow).font = { bold: true };
      ws.getRow(totalRow).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFF2F2F2' },
      };
    }

    // Итоговый лист
    const summarySheet = wb.addWorksheet('ИТОГИ');
    summarySheet.columns = [
      { header: 'Дата', key: 'date', width: 14 },
      { header: 'Поело', key: 'ate', width: 10 },
      { header: 'Не ело', key: 'notAte', width: 12 },
      { header: 'Всего', key: 'total', width: 10 },
    ];
    summarySheet.getRow(1).font = { bold: true };
    summarySheet.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1F2937' },
    };
    summarySheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };

    let grandAte = 0;
    let grandNotAte = 0;
    let grandTotal = 0;
    for (const d of dateKeys) {
      const dayRows = byDate[d];
      const ateCount = dayRows.filter((r) => r.ate_today).length;
      const notAteCount = dayRows.length - ateCount;
      grandAte += ateCount;
      grandNotAte += notAteCount;
      grandTotal += dayRows.length;
      summarySheet.addRow({
        date: dayjs(d).format('DD.MM.YYYY'),
        ate: ateCount,
        notAte: notAteCount,
        total: dayRows.length,
      });
    }
    summarySheet.addRow({
      date: 'ИТОГО:',
      ate: grandAte,
      notAte: grandNotAte,
      total: grandTotal,
    });
    summarySheet.getRow(summarySheet.rowCount).font = { bold: true };
    summarySheet.getRow(summarySheet.rowCount).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFF2F2F2' },
    };

    const fileName = `otchet_${dayjs().format('YYYY-MM-DD_HH-mm')}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (e) { next(e); }
});

// --- Отчёты: экспорт в Word (HTML-документ) ---
router.get('/reports/export.doc', webAdminAuth, async (req, res, next) => {
  try {
    const { date, from, to, sort = 'alpha', benefitId, groupWithin = 'alpha' } = req.query;
    const rows = await getReportData({
      date: date || null,
      from: from || null,
      to: to || null,
      sort,
      benefitId: benefitId || null,
      groupWithinBenefit: groupWithin,
    });

    let filtered = rows;
    if (benefitId) {
      filtered = rows.filter((r) => r.benefit_ids.includes(String(benefitId)));
    }

    const byDate = {};
    for (const r of filtered) {
      const d = r.report_date || dayjs().format('YYYY-MM-DD');
      if (!byDate[d]) byDate[d] = [];
      byDate[d].push(r);
    }

    const dateKeys = Object.keys(byDate).sort();

    let html = `
<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<title>Отчёт по питанию</title>
<style>
  body { font-family: Arial, sans-serif; font-size: 12px; color: #1f2937; }
  h1 { font-size: 18px; text-align: center; margin-bottom: 20px; }
  table { border-collapse: collapse; width: 100%; margin-bottom: 24px; }
  th, td { border: 1px solid #9ca3af; padding: 6px 8px; text-align: left; font-size: 11px; }
  th { background: #1f2937; color: #fff; }
  .date-group { margin-top: 30px; page-break-before: always; }
  .date-group:first-child { page-break-before: auto; margin-top: 0; }
  .date-title { font-size: 14px; font-weight: bold; color: #0f766e; margin-bottom: 8px; }
  .benefit-group { font-size: 12px; font-weight: bold; background: #ecfdf5; color: #0f766e; padding: 4px 8px; margin-top: 12px; }
  .yes { color: #0f766e; font-weight: bold; }
  .no { color: #6b7280; }
</style>
</head>
<body>
<h1>Отчёт по питанию столовой</h1>
<p>Сформировано: ${dayjs().format('DD.MM.YYYY HH:mm')}</p>
`;

    for (const d of dateKeys) {
      html += `<div class="date-group"><div class="date-title">${dayjs(d).format('DD.MM.YYYY')}</div>`;
      const dayRows = byDate[d];

      if (sort === 'benefit') {
        const byBenefit = {};
        for (const r of dayRows) {
          const key = r.benefit || 'Без льготы';
          if (!byBenefit[key]) byBenefit[key] = [];
          byBenefit[key].push(r);
        }
        const bkSorted = Object.keys(byBenefit).sort();
        for (const bk of bkSorted) {
          html += `<div class="benefit-group">${bk} (${byBenefit[bk].length})</div>`;
          html += `<table><thead><tr><th>#</th><th>ФИО</th><th>Группа</th><th>Поел</th><th>Время</th></tr></thead><tbody>`;
          for (const [i, r] of byBenefit[bk].entries()) {
            html += `<tr>
              <td>${i + 1}</td>
              <td>${r.name}</td>
              <td>${r.group}</td>
              <td class="${r.ate_today ? 'yes' : 'no'}">${r.ate_today ? 'Да' : 'Нет'}</td>
              <td>${r.eaten_at ? dayjs(r.eaten_at).format('HH:mm:ss') : '—'}</td>
            </tr>`;
          }
          html += `</tbody></table>`;
        }
      } else {
        html += `<table><thead><tr><th>#</th><th>ФИО</th><th>Группа</th><th>Льготы</th><th>Поел</th><th>Время</th></tr></thead><tbody>`;
        for (const [i, r] of dayRows.entries()) {
          html += `<tr>
            <td>${i + 1}</td>
            <td>${r.name}</td>
            <td>${r.group}</td>
            <td>${r.benefit_names.join(', ') || '—'}</td>
            <td class="${r.ate_today ? 'yes' : 'no'}">${r.ate_today ? 'Да' : 'Нет'}</td>
            <td>${r.eaten_at ? dayjs(r.eaten_at).format('HH:mm:ss') : '—'}</td>
          </tr>`;
        }
        html += `</tbody></table>`;
      }
      html += `</div>`;
    }

    // Итоги по всем дням
    let grandAte = 0;
    let grandNotAte = 0;
    let grandTotal = 0;
    for (const d of dateKeys) {
      const dayRows = byDate[d];
      const ateCount = dayRows.filter((r) => r.ate_today).length;
      const notAteCount = dayRows.length - ateCount;
      grandAte += ateCount;
      grandNotAte += notAteCount;
      grandTotal += dayRows.length;
    }
    html += `
    <div style="margin-top: 30px; border: 2px solid #1f2937; border-radius: 6px; padding: 14px 18px; background: #f2f4f7;">
      <h2 style="margin: 0 0 10px; font-size: 15px; color: #1f2937;">ИТОГИ</h2>
      <table style="border-collapse: collapse; width: auto; font-size: 12px;">
        <tr>
          <td style="border: 1px solid #9ca3af; padding: 6px 10px; font-weight: bold;">Всего записей</td>
          <td style="border: 1px solid #9ca3af; padding: 6px 10px; font-weight: bold;">${grandTotal}</td>
        </tr>
        <tr>
          <td style="border: 1px solid #9ca3af; padding: 6px 10px; color: #0f7669; font-weight: bold;">Поело</td>
          <td style="border: 1px solid #9ca3af; padding: 6px 10px; color: #0f7669; font-weight: bold;">${grandAte}</td>
        </tr>
        <tr>
          <td style="border: 1px solid #9ca3af; padding: 6px 10px; color: #6b7280; font-weight: bold;">Не ело</td>
          <td style="border: 1px solid #9ca3af; padding: 6px 10px; color: #6b7280; font-weight: bold;">${grandNotAte}</td>
        </tr>
      </table>
    </div>
`;

    html += `</body></html>`;

    const fileName = `otchet_${dayjs().format('YYYY-MM-DD_HH-mm')}.doc`;
    res.setHeader('Content-Type', 'application/msword');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(html);
  } catch (e) { next(e); }
});

module.exports = router;
