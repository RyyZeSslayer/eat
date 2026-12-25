require('dotenv').config({ path: require('path').resolve(__dirname, '../../.env') });
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error('DATABASE_URL не задан в .env');
  process.exit(1);
}

const pool = new Pool({ connectionString: DATABASE_URL });

async function main() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Пользователь (users)
    const maxUserId = '40069610';
    const name = 'Павел Павлович Трусов';
    const group = 'ИСр24-1';
    const phone = '9632905742';
    const benefits = 'Многодетная семья';

    const { rows: existingUsers } = await client.query(
      'SELECT id FROM users WHERE max_user_id = $1',
      [maxUserId]
    );

    let userId;
    if (existingUsers.length > 0) {
      userId = existingUsers[0].id;
      await client.query(
        `UPDATE users SET name = $2, "group" = $3, phone = $4, updated_at = NOW()
         WHERE id = $1`,
        [userId, name, group, phone]
      );
    } else {
      const { rows } = await client.query(
        `INSERT INTO users (max_user_id, name, "group", phone)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [maxUserId, name, group, phone]
      );
      userId = rows[0].id;
    }

    // 2. Студент (students)
    await client.query(
      `INSERT INTO students (user_id, name, "group", benefit_ids)
       VALUES ($1, $2, $3, '1')
       ON CONFLICT (user_id) DO UPDATE SET name = EXCLUDED.name, "group" = EXCLUDED."group", updated_at = NOW()`,
      [userId, name, group]
    );
    
    // 3. Льготы
    await client.query(
      `INSERT INTO benefits (name)
       VALUES ($1)`,
      [benefits]
    );

    // 4. Администратор (admins)
    await client.query(
      `INSERT INTO admins (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
      [userId]
    );

    // 5. Учётные данные для веб-админки (телефон + пароль root)
    const passwordHash = await bcrypt.hash('root', 10);
    await client.query(
      `INSERT INTO web_admin_creds (phone, password_hash)
       VALUES ($1, $2)
       ON CONFLICT (phone) DO UPDATE SET password_hash = EXCLUDED.password_hash, updated_at = NOW()`,
      [phone, passwordHash]
    );

    await client.query('COMMIT');
    console.log('Сидирование завершено успешно.');
    console.log(`Пользователь: ${name} (${phone}), группа: ${group}, льгота: ${benefits}`);
    console.log('Роль: администратор (admins + web_admin_creds)');
    console.log('Пароль для входа в веб-админку: root');
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('Ошибка сидирования:', e);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

main();
