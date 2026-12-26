require('dotenv').config({ path: require('path').resolve(__dirname, '../../.env') });
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error('DATABASE_URL не задан в .env');
  process.exit(1);
}

function normalizePhone10(input) {
  const digits = String(input || '').replace(/\D/g, '');
  if (digits.length === 10) return digits;
  if (digits.length === 11 && (digits.startsWith('7') || digits.startsWith('8'))) return digits.slice(1);
  return null;
}

function parseArgs(argv) {
  const opts = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        opts[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          opts[key] = next;
          i++;
        } else {
          opts[key] = 'true';
        }
      }
    } else {
      positional.push(a);
    }
  }
  return { opts, positional };
}

const { opts, positional } = parseArgs(process.argv.slice(2));

const phone10 = normalizePhone10(opts.phone || positional[0] || '9000000000');
const password = opts.password || positional[1] || 'root';
const name = opts.name || 'Администратор Столовой';
const group = opts.group || 'АДМ';
const maxUserId = opts['max-user-id'] || opts.maxUserId || `admin:${phone10 || '0001'}`;

if (!phone10) {
  console.error('Некорректный телефон. Нужно 10 цифр (или 11 с 7/8).');
  process.exit(1);
}
if (!password) {
  console.error('Пароль не может быть пустым.');
  process.exit(1);
}

const pool = new Pool({ connectionString: DATABASE_URL });

async function main() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Ищем пользователя по телефону. Если он уже регистрировался в мини-аппе — используем его.
    const { rows: existingUsers } = await client.query(
      'SELECT * FROM users WHERE phone = $1',
      [phone10]
    );
    let user = existingUsers[0] || null;

    if (user) {
      console.log(`Найден существующий пользователь: ${user.name || 'без имени'} (${phone10})`);
    } else {
      const { rows } = await client.query(
        `INSERT INTO users (max_user_id, name, "group", phone)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [String(maxUserId), name, group, phone10]
      );
      user = rows[0];
      console.log(`Создан пользователь-администратор: ${name} (${phone10})`);
    }

    // Права администратора (вкладка «Админка» в мини-приложении, /admin в боте)
    await client.query(
      'INSERT INTO admins (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING',
      [user.id]
    );

    // Учётные данные обычной веб-админки (/admin/)
    const passwordHash = await bcrypt.hash(password, 10);
    await client.query(
      `INSERT INTO web_admin_creds (phone, password_hash)
       VALUES ($1, $2)
       ON CONFLICT (phone) DO UPDATE
       SET password_hash = EXCLUDED.password_hash, updated_at = NOW()`,
      [phone10, passwordHash]
    );

    await client.query('COMMIT');

    console.log('Админка создана успешно.');
    console.log(`Телефон: ${phone10}`);
    console.log(`Пароль веб-админки: ${password}`);
    console.log(`Пользователь: ${user.name || name} (ID ${user.id}${user.max_user_id ? `, MAX ID ${user.max_user_id}` : ''})`);
    console.log('Роль: администратор (admins + web_admin_creds)');
    console.log('Данные студентов, льгот и питания не изменялись.');
    if (password === 'root') {
      console.warn('ВНИМАНИЕ: используется пароль по умолчанию "root". Смените его на надёжный.');
    }
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('Ошибка создания админки:', e);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

main();
