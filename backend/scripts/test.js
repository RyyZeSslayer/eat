require('dotenv').config({ path: require('path').resolve(__dirname, '../../.env') });
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error('DATABASE_URL не задан в .env');
  process.exit(1);
}

const pool = new Pool({ connectionString: DATABASE_URL });

const FIRST_NAMES = [
  'Александр', 'Дмитрий', 'Максим', 'Иван', 'Артем', 'Никита', 'Егор', 'Михаил',
  'Анастасия', 'София', 'Елизавета', 'Мария', 'Виктория', 'Дарья', 'Алиса', 'Ева',
];
const LAST_NAMES = [
  'Иванов', 'Смирнов', 'Кузнецов', 'Попов', 'Васильев', 'Петров', 'Соколов', 'Михайлов',
  'Новикова', 'Федорова', 'Морозова', 'Ильина', 'Ковалева', 'Павлова', 'Кузнецова', 'Семёнова',
];
const GROUPS = ['ИС-21', 'ИС-22', 'М-21', 'М-22', 'Э-21', 'Э-22', 'Б-21', 'Б-22'];
const BENEFITS = [
  'Многодетная семья',
  'Сирота',
  'Инвалид',
  'Из малоимущей семьи',
  'Дети militares',
];

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function randItem(arr) {
  return arr[randInt(0, arr.length - 1)];
}

function randPhone() {
  return String(randInt(9000000000, 9999999999));
}

function randDateStr(daysAgo) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function main() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Льготы (очистим старые тестовые, создаём новые)
    await client.query(`DELETE FROM students`);
    await client.query(`DELETE FROM meals`);
    await client.query(`DELETE FROM benefits`);
    await client.query(`DELETE FROM web_admin_creds`);
    await client.query(`DELETE FROM users`);
    await client.query(`DELETE FROM admins`);

    const benefitIds = [];
    for (const name of BENEFITS) {
      const { rows } = await client.query(
        'INSERT INTO benefits (name) VALUES ($1) RETURNING id',
        [name]
      );
      benefitIds.push(rows[0].id);
    }

    // 2. Администратор (первый пользователь)
    const adminName = 'Администратор Столовой';
    const adminGroup = 'АДМ';
    const adminPhone = '9000000000';
    const { rows: adminUserRows } = await client.query(
      `INSERT INTO users (max_user_id, name, "group", phone)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      ['admin:0001', adminName, adminGroup, adminPhone]
    );
    const adminUserId = adminUserRows[0].id;

    await client.query(
      `INSERT INTO admins (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
      [adminUserId]
    );
    const adminPasswordHash = await bcrypt.hash('root', 10);
    await client.query(
      `INSERT INTO web_admin_creds (phone, password_hash)
       VALUES ($1, $2)`,
      [adminPhone, adminPasswordHash]
    );

    // 3. Случайные студенты (30 штук)
    const studentCount = 30;
    const studentRows = [];
    for (let i = 0; i < studentCount; i++) {
      const last = randItem(LAST_NAMES);
      const first = randItem(FIRST_NAMES);
      const name = `${last} ${first}`;
      const group = randItem(GROUPS);
      const phone = randPhone();
      const maxUserId = `test:${i + 1}`;

      const { rows: uRows } = await client.query(
        `INSERT INTO users (max_user_id, name, "group", phone)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [maxUserId, name, group, phone]
      );
      const userId = uRows[0].id;

      // 1-2 случайные льготы (или без)
      const assigned = [];
      if (Math.random() < 0.7) {
        assigned.push(String(benefitIds[randInt(0, benefitIds.length - 1)]));
      }
      if (Math.random() < 0.25 && assigned.length < 2) {
        const second = benefitIds[randInt(0, benefitIds.length - 1)];
        if (!assigned.includes(second)) assigned.push(second);
      }

      const { rows: sRows } = await client.query(
        `INSERT INTO students (user_id, name, "group", benefit_ids)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [userId, name, group, assigned.join(',')]
      );
      studentRows.push({ id: sRows[0].id, user_id: userId, name, group, phone, benefit_ids: assigned });
    }

    // 4. Отметки о питании за сегодня, вчера, позавчера
    const days = [0, 1, 2];
    for (const daysAgo of days) {
      const mealDate = randDateStr(daysAgo);
      // 40-70% студентов поели в этот день
      const shuffled = [...studentRows].sort(() => Math.random() - 0.5);
      const eatCount = randInt(Math.floor(studentCount * 0.4), Math.floor(studentCount * 0.7));

      for (let i = 0; i < eatCount; i++) {
        const s = shuffled[i];
        const hour = randInt(8, 16);
        const minute = randInt(0, 59);
        const second = randInt(0, 59);
        const eatenAt = `${mealDate} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;

        await client.query(
          `INSERT INTO meals (user_id, eaten_at, meal_date)
           VALUES ($1, $2, $3)
           ON CONFLICT (user_id, meal_date) DO NOTHING`,
          [s.user_id, eatenAt, mealDate]
        );
      }
    }

    await client.query('COMMIT');
    console.log('Тестовое сидирование завершено успешно.');
    console.log(`Создано льгот: ${benefitIds.length}`);
    console.log(`Создано студентов: ${studentCount}`);
    console.log(`Отметки о питании созданы за сегодня, вчера и позавчера.`);
    console.log(`Администратор: ${adminPhone}, пароль: root`);
    console.log('Вход в веб-админку: телефон + пароль root');
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('Ошибка тестового сидирования:', e);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

main();
