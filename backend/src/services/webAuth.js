const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { config } = require('../config');
const { query } = require('../db');

function normalizePhone10(input) {
  const digits = String(input || '').replace(/\D/g, '');
  if (digits.length === 10) return digits;
  if (digits.length === 11 && (digits.startsWith('7') || digits.startsWith('8'))) return digits.slice(1);
  return null;
}

async function setPassword(phone, password) {
  const phone10 = normalizePhone10(phone);
  if (!phone10) throw new Error('phone_invalid');
  const hash = await bcrypt.hash(password, 10);
  return withUpsert(phone10, hash);
}

async function verifyPassword(phone, password) {
  const phone10 = normalizePhone10(phone);
  if (!phone10) return null;
  const { rows } = await query('SELECT * FROM web_admin_creds WHERE phone = $1', [phone10]);
  const row = rows[0];
  if (!row) return null;
  const ok = await bcrypt.compare(password, row.password_hash);
  if (!ok) return null;
  // Проверяем, что пользователь существует и является студентом + админом
  const { rows: users } = await query(
    `SELECT u.id, u.max_user_id, u.name, u."group", u.phone
     FROM users u
     WHERE u.phone = $1`,
    [phone10]
  );
  if (!users[0]) return null;
  const { rows: adminRows } = await query('SELECT 1 FROM admins WHERE user_id = $1', [users[0].id]);
  if (!adminRows[0]) return null;
  return {
    userId: users[0].id,
    maxUserId: users[0].max_user_id,
    name: users[0].name,
    group: users[0].group,
    phone: users[0].phone,
  };
}

async function withUpsert(phone10, hash) {
  await query(
    `INSERT INTO web_admin_creds (phone, password_hash)
     VALUES ($1, $2)
     ON CONFLICT (phone) DO UPDATE SET password_hash = EXCLUDED.password_hash, updated_at = NOW()`,
    [phone10, hash]
  );
  return { phone: phone10 };
}

function generateToken(payload) {
  return jwt.sign(payload, config.webAdminSecret, { expiresIn: '7d' });
}

function verifyToken(token) {
  try {
    return jwt.verify(token, config.webAdminSecret);
  } catch {
    return null;
  }
}

module.exports = {
  setPassword,
  verifyPassword,
  generateToken,
  verifyToken,
  normalizePhone10,
};
