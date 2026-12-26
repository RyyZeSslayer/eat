const { withTransaction, query } = require('../db');

function parseBenefitIds(value) {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value.map(v => String(v).trim()).filter(Boolean);
  }
  return String(value)
    .split(',')
    .map(v => v.trim())
    .filter(Boolean);
}

function uniqueIds(ids) {
  return Array.from(new Set(ids.map(String)));
}

// Удаляет льготу и вычищает её ID из benefit_ids у всех студентов.
async function deleteBenefitAndDetach(benefitId) {
  const id = String(benefitId);
  return withTransaction(async (client) => {
    const benefit = await client.query('SELECT id FROM benefits WHERE id = $1', [id]);
    if (!benefit.rows[0]) return false;

    const { rows } = await client.query(
      `SELECT id, benefit_ids
       FROM students
       WHERE (',' || COALESCE(benefit_ids, '') || ',') LIKE '%,' || $1 || ',%'`,
      [id]
    );

    for (const row of rows) {
      const nextIds = parseBenefitIds(row.benefit_ids).filter(v => String(v) !== id);
      await client.query(
        `UPDATE students SET benefit_ids = $2, updated_at = NOW() WHERE id = $1`,
        [row.id, nextIds.join(',')]
      );
    }

    await client.query('DELETE FROM benefits WHERE id = $1', [id]);
    return true;
  });
}

async function findStudentRow(studentId) {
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
     LEFT JOIN benefits b ON (',' || COALESCE(s.benefit_ids, '') || ',') LIKE '%,' || b.id::text || ',%'
     WHERE s.id = $1
     GROUP BY s.id, s.user_id, s.name, s."group", u.phone, u.max_user_id, s.benefit_ids`,
    [studentId]
  );
  const row = rows[0];
  if (!row) return null;
  return {
    ...row,
    benefit_ids: parseBenefitIds(row.benefit_ids),
  };
}

// Создаёт студента (запись в students) и при необходимости связывает с уже
// зарегистрированным в мини-приложении пользователем по телефону.
async function createStudent({ name, group, phone10, maxUserId, benefitIds }) {
  const ids = uniqueIds(parseBenefitIds(benefitIds)).join(',');

  return withTransaction(async (client) => {
    let user = null;

    if (maxUserId) {
      const byMax = await client.query('SELECT * FROM users WHERE max_user_id = $1', [String(maxUserId)]);
      user = byMax.rows[0] || null;
    }
    if (!user && phone10) {
      const byPhone = await client.query('SELECT * FROM users WHERE phone = $1', [phone10]);
      user = byPhone.rows[0] || null;
    }

    if (user) {
      const existingStudent = await client.query('SELECT id FROM students WHERE user_id = $1', [user.id]);
      if (existingStudent.rows[0]) {
        const err = new Error('student_exists');
        err.code = 'STUDENT_EXISTS';
        throw err;
      }

      const updatedUser = await client.query(
        `UPDATE users
         SET name = $2, "group" = $3, phone = $4, updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [user.id, name, group, phone10 || user.phone]
      );
      user = updatedUser.rows[0];
    } else {
      const insertedUser = await client.query(
        `INSERT INTO users (max_user_id, name, "group", phone)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [String(maxUserId || `manual:${phone10}`), name, group, phone10 || null]
      );
      user = insertedUser.rows[0];
    }

    const insertedStudent = await client.query(
      `INSERT INTO students (user_id, name, "group", benefit_ids)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [user.id, name, group, ids]
    );

    return { user, student: insertedStudent.rows[0] };
  });
}

module.exports = {
  parseBenefitIds,
  uniqueIds,
  deleteBenefitAndDetach,
  findStudentRow,
  createStudent,
};
