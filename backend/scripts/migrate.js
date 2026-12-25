require('dotenv').config({ path: require('path').resolve(__dirname, '../../.env') });
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error('DATABASE_URL не задан в .env');
  process.exit(1);
}

const pool = new Pool({ connectionString: DATABASE_URL });

async function main() {
  const migrationFile = path.resolve(__dirname, '../../db/migrations/001_initial_schema.sql');
  const sql = fs.readFileSync(migrationFile, 'utf8');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');
    console.log('Миграция 001 применена успешно.');
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('Ошибка применения миграции:', e);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

main();
