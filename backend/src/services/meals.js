const { withTransaction, query } = require('../db');

async function getUserByMaxId(maxUserId) {
  const { rows } = await query('SELECT * FROM users WHERE max_user_id = $1', [String(maxUserId)]);
  return rows[0] || null;
}

async function getUserByPhone10(phone10) {
  const { rows } = await query('SELECT * FROM users WHERE phone = $1', [phone10]);
  return rows[0] || null;
}

async function ensureUser({ maxUserId, name = '', group = '', phone = null }) {
  const existing = await getUserByMaxId(maxUserId);
  if (existing) return existing;

  return withTransaction(async (client) => {
    const u = await client.query(
      `INSERT INTO users (max_user_id, name, "group", phone)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (max_user_id) DO UPDATE SET max_user_id = EXCLUDED.max_user_id
       RETURNING *`,
      [String(maxUserId), name, group, phone]
    );
    const user = u.rows[0];
    await client.query(
      `INSERT INTO students (user_id, name, "group", benefit_ids)
       VALUES ($1, $2, $3, '')
       ON CONFLICT (user_id) DO NOTHING`,
      [user.id, name, group]
    );
    return user;
  });
}

async function upsertUserProfile({ maxUserId, name, group, phone }) {
  const existing = await getUserByMaxId(maxUserId);
  if (!existing) {
    return ensureUser({ maxUserId, name, group, phone });
  }
  return withTransaction(async (client) => {
    const u = await client.query(
      `UPDATE users
       SET name = $2, "group" = $3, phone = COALESCE($4, phone), updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [existing.id, name || '', group || '', phone || null]
    );
    const user = u.rows[0];
    await client.query(
      `INSERT INTO students (user_id, name, "group", benefit_ids)
       VALUES ($1, $2, $3, '')
       ON CONFLICT (user_id) DO UPDATE SET name = EXCLUDED.name, "group" = EXCLUDED."group", updated_at = NOW()`,
      [user.id, user.name, user.group]
    );
    return user;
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
  if (!user) return { user: null, registered: false, eatenToday: false, meal: null, hasBenefit: false };

  const meal = await getTodayMealForUserId(user.id);

  // Льготы хранятся в students.benefit_ids через запятую
  const { rows: stRows } = await query(
    'SELECT benefit_ids FROM students WHERE user_id = $1',
    [user.id]
  );
  const benefitIds = String(stRows[0]?.benefit_ids || '')
    .split(',').map(s => s.trim()).filter(Boolean);

  return {
    user,
    registered: Boolean(user.name && user.group && user.phone),
    eatenToday: Boolean(meal),
    meal,
    hasBenefit: benefitIds.length > 0,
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
