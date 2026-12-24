const express = require('express');
const cors = require('cors');
const { config } = require('./config');
const apiRouter = require('./routes/api');
const { getUpdatesLoop } = require('./bot');
const { pool } = require('./db');

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));

app.get('/', (_req, res) => {
  res.json({ ok: true, service: 'qr-st-backend' });
});

app.use('/api', apiRouter);

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'internal_error', message: err.message || 'Внутренняя ошибка сервера' });
});

async function start() {
  if (!config.databaseUrl) {
    console.warn('[сервер] DATABASE_URL не задан. Запросы к API будут падать при обращении к БД.');
  } else {
    // Быстрая проверка подключения
    try {
      await pool.query('SELECT 1');
      console.log('[бд] подключение установлено');
    } catch (e) {
      console.error('[бд] не удалось подключиться:', e.message);
    }
  }

  app.listen(config.port, '0.0.0.0', () => {
    console.log(`[сервер] слушает порт ${config.port}`);
  });

  getUpdatesLoop().catch((e) => console.error('[бот] критическая ошибка', e));
}

start().catch((e) => {
  console.error('Failed to start', e);
  process.exit(1);
});
