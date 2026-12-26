const { withTransaction, query } = require('../db');

function mergeBenefitIds(a, b) {
  return Array.from(new Set(
    [...String(a || '').split(','), ...String(b || '').split(',')]
      .map(v => v.trim())
      .filter(Boolean)
  )).join(',');
}

async function getUserByMaxId(maxUserId) {
  const { rows } = await query('SELECT * FROM users WHERE max_user_id = $1', [String(maxUserId)]);
  return rows[0] || null;
}

async function getUserByPhone10(phone10) {
  const { rows } = await query('SELECT * FROM users WHERE phone = $1', [phone10]);
  return rows[0] || null;
}

// Регистрация в мини-приложении создаёт только запись в users.
// Запись в students добавляет исключительно администратор.
async function ensureUser({ maxUserId, name = '', group = '', phone = null }) {
  const existing = await getUserByMaxId(maxUserId);
  if (existing) return existing;

  const { rows } = await query(
    `INSERT INTO users (max_user_id, name, "group", phone)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (max_user_id) DO UPDATE SET max_user_id = EXCLUDED.max_user_id
     RETURNING *`,
    [String(maxUserId), name, group, phone]
  );
  return rows[0];
}

async function upsertUserProfile({ maxUserId, name, group, phone }) {
  return withTransaction(async (client) => {
    const maxId = String(maxUserId);
    const existing = await client.query('SELECT * FROM users WHERE max_user_id = $1', [maxId]);
    let user = existing.rows[0] || null;

    if (!user) {
      const inserted = await client.query(
        `INSERT INTO users (max_user_id, name, "group", phone)
         VALUES ($1, $2, $3, NULL)
         RETURNING *`,
        [maxId, name || '', group || '']
      );
      user = inserted.rows[0];
    }

    if (phone) {
      const owner = await client.query(
        'SELECT * FROM users WHERE phone = $1 AND id <> $2',
        [phone, user.id]
      );
      const other = owner.rows[0] || null;

      if (other) {
        // Администратор мог занести студента по телефону раньше, чем человек
        // зарегистрировался в мини-приложении (служебный manual-пользователь).
        // В таком случае связываем студента и его отметки с реальным профилем.
        if (String(other.max_user_id || '').startsWith('manual:')) {
          const curStudent = await client.query(
            'SELECT * FROM students WHERE user_id = $1',
            [user.id]
          );
          const otherStudent = await client.query(
            'SELECT * FROM students WHERE user_id = $1',
            [other.id]
          );

          if (otherStudent.rows[0] && curStudent.rows[0]) {
            // В старых данных у пользователя уже могла быть пустая запись студента.
            // Объединяем льготы и оставляем заполненные администратором поля.
            const cur = curStudent.rows[0];
            const oth = otherStudent.rows[0];
            await client.query(
              `UPDATE students
               SET benefit_ids = $2,
                   name = CASE WHEN $3 <> '' THEN $3 ELSE name END,
                   "group" = CASE WHEN $4 <> '' THEN $4 ELSE "group" END,
                   updated_at = NOW()
               WHERE id = $1`,
              [cur.id, mergeBenefitIds(cur.benefit_ids, oth.benefit_ids), oth.name || '', oth.group || '']
            );
            await client.query('DELETE FROM students WHERE id = $1', [oth.id]);
          } else if (otherStudent.rows[0]) {
            await client.query(
              'UPDATE students SET user_id = $1, updated_at = NOW() WHERE id = $2',
              [user.id, otherStudent.rows[0].id]
            );
          }

          await client.query(
            `DELETE FROM meals m1
             USING meals m2
             WHERE m1.user_id = $1 AND m2.user_id = $2 AND m1.meal_date = m2.meal_date`,
            [user.id, other.id]
          );
          await client.query('UPDATE meals SET user_id = $1 WHERE user_id = $2', [user.id, other.id]);
          await client.query('DELETE FROM users WHERE id = $1', [other.id]);
        } else {
          const err = new Error('phone_already_used');
          err.code = '23505';
          throw err;
        }
      }
    }

    const updated = await client.query(
      `UPDATE users
       SET name = $2, "group" = $3, phone = COALESCE($4, phone), updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [user.id, name || '', group || '', phone || null]
    );
    return updated.rows[0];
  });
}

async function markMealForUserId(userId) {
  const { rows } = await query(
    `INSERT INTO meals (user_id, meal_date, eaten_at)
     VALUES ($1, CURRENT_DATE, NOW())
     ON CONFLICT (user_id, meal_date) DO NOTHING
     RETURNING *`,
    [userId]
  );
  if (rows[0]) return { created: true, meal: rows[0] };
  const existing = await query(
    `SELECT * FROM meals WHERE user_id = $1 AND meal_date = CURRENT_DATE ORDER BY id DESC LIMIT 1`,
    [userId]
  );
  return { created: false, meal: existing.rows[0] || null };
}

async function getTodayMealForUserId(userId) {
  const { rows } = await query(
    `SELECT * FROM meals WHERE user_id = $1 AND meal_date = CURRENT_DATE ORDER BY id DESC LIMIT 1`,
    [userId]
  );
  return rows[0] || null;
}

async function getUserStatus(maxUserId) {
  const user = await getUserByMaxId(maxUserId);
  if (!user) {
    return {
      user: null,
      registered: false,
      eatenToday: false,
      meal: null,
      isStudent: false,
      hasBenefit: false,
      canEat: false,
      benefitIds: [],
    };
  }

  const meal = await getTodayMealForUserId(user.id);

  // Студент — только тот, кого администратор занёс в таблицу students.
  // Актуальные льготы берём из таблицы benefits (отсекаем удалённые ID).
  const { rows: stRows } = await query(
    `SELECT
       s.id,
       COALESCE(
         array_agg(b.id::text ORDER BY b.name) FILTER (WHERE b.id IS NOT NULL),
         '{}'
       ) AS valid_benefit_ids
     FROM students s
     LEFT JOIN benefits b
       ON (',' || COALESCE(s.benefit_ids, '') || ',') LIKE '%,' || b.id::text || ',%'
     WHERE s.user_id = $1
     GROUP BY s.id`,
    [user.id]
  );
  const student = stRows[0] || null;
  const isStudent = Boolean(student);
  const benefitIds = student ? student.valid_benefit_ids : [];
  const hasBenefit = isStudent && benefitIds.length > 0;

  return {
    user,
    registered: Boolean(user.name && user.group && user.phone),
    eatenToday: Boolean(meal),
    meal,
    isStudent,
    hasBenefit,
    canEat: hasBenefit,
    benefitIds,
  };
}

module.exports = {
  getUserByMaxId,
  getUserByPhone10,
  ensureUser,
  upsertUserProfile,
  markMealForUserId,
  getTodayMealForUserId,
  getUserStatus,
};
