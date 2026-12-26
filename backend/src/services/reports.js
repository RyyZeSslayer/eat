const { query } = require('../db');
const dayjs = require('dayjs');

function parseBenefitIds(value) {
  if (!value) return [];
  return String(value)
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

// Возвращает студентов с отметками о питании за указанный день/период.
// sort: 'alpha' | 'benefit' | 'eaten-first'
// groupWithinBenefit: 'alpha' | 'eaten-first'
async function getReportData({ date, from, to, sort, benefitId, groupWithinBenefit }) {
  const params = [];
  const where = [];

  if (date) {
    params.push(date);
    where.push(`m.meal_date = $${params.length}`);
  }
  if (from) {
    params.push(from);
    where.push(`m.meal_date >= $${params.length}`);
  }
  if (to) {
    params.push(to);
    where.push(`m.meal_date <= $${params.length}`);
  }

  // Сначала забираем всех студентов, затем левым соединением накладываем приём пищи
  const baseSql = `
    SELECT
      s.id AS student_id,
      s.user_id,
      s.name,
      s."group",
      u.phone,
      s.benefit_ids,
      COALESCE(string_agg(DISTINCT b.name, ', ' ORDER BY b.name), '') AS benefit_names
    FROM students s
    JOIN users u ON u.id = s.user_id
    LEFT JOIN benefits b ON (',' || COALESCE(s.benefit_ids, '') || ',') LIKE '%,' || b.id::text || ',%'
    GROUP BY s.id, s.user_id, s.name, s."group", u.phone, s.benefit_ids
  `;

  // Подзапрос приёмов пищи в диапазоне
  const mealWhere = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const mealSql = `
    SELECT user_id, meal_date, eaten_at
    FROM meals
    ${mealWhere}
  `;

  const { rows: students } = await query(baseSql);
  const { rows: meals } = await query(mealSql, params);

  // Индексируем приёмы пищи: user_id -> дата -> eaten_at
  const mealsByUser = {};
  for (const m of meals) {
    if (!mealsByUser[m.user_id]) mealsByUser[m.user_id] = {};
    const d = dayjs(m.meal_date).format('YYYY-MM-DD');
    mealsByUser[m.user_id][d] = m.eaten_at;
  }

  const rows = students.map((s) => {
    const benefitIds = parseBenefitIds(s.benefit_ids);
    const benefits = benefitIds.map((id) => {
      const b = s.benefit_names ? s.benefit_names.split(', ').find((n) => n) : null;
      return { id, name: s.benefit_names ? String(s.benefit_names) : '' };
    });
    // Упрощённо: benefit_names — строка через запятую
    const benefitList = s.benefit_names ? String(s.benefit_names).split(', ').filter(Boolean) : [];
    // Дата отчёта: если передана конкретная дата — берем её, иначе ищем любую отметку
    let reportDate = date;
    let ateAt = null;
    let ateToday = false;
    if (s.user_id in mealsByUser) {
      const dates = Object.keys(mealsByUser[s.user_id]);
      if (date) {
        ateAt = mealsByUser[s.user_id][date] || null;
        ateToday = Boolean(ateAt);
        reportDate = date;
      } else {
        // Для периода берём последнюю дату отметки
        const lastDate = dates.sort().pop();
        ateAt = mealsByUser[s.user_id][lastDate];
        ateToday = Boolean(ateAt);
        reportDate = lastDate;
      }
    }

    return {
      student_id: s.student_id,
      name: s.name || '',
      group: s.group || '',
      phone: uPhone(s.phone),
      benefit_ids: benefitIds,
      benefit_names: benefitList,
      benefit: benefitList[0] || '',
      ate_today: ateToday,
      eaten_at: ateAt ? new Date(ateAt).toISOString() : null,
      report_date: reportDate,
    };
  });

  // Сортировка
  if (sort === 'alpha') {
    rows.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  } else if (sort === 'benefit') {
    rows.sort((a, b) => {
      const ca = a.benefit.localeCompare(b.benefit, 'ru');
      if (ca !== 0) return ca;
      if (groupWithinBenefit === 'eaten-first') {
        if (b.ate_today === a.ate_today) return a.name.localeCompare(b.name, 'ru');
        return b.ate_today ? 1 : -1;
      }
      return a.name.localeCompare(b.name, 'ru');
    });
  } else if (sort === 'eaten-first') {
    rows.sort((a, b) => {
      if (b.ate_today === a.ate_today) return a.name.localeCompare(b.name, 'ru');
      return b.ate_today ? 1 : -1;
    });
  }

  return rows;
}

function uPhone(phone) {
  if (!phone) return '—';
  const d = String(phone).replace(/\D/g, '');
  if (d.length === 10) {
    return `+7 (${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6, 8)}-${d.slice(8, 10)}`;
  }
  return phone;
}

async function getAvailableDates() {
  const { rows } = await query(
    `SELECT DISTINCT meal_date FROM meals ORDER BY meal_date DESC`
  );
  return rows.map((r) => dayjs(r.meal_date).format('YYYY-MM-DD'));
}

module.exports = {
  getReportData,
  getAvailableDates,
  parseBenefitIds,
};
