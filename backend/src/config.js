require('dotenv').config();

const config = {
  port: Number(process.env.PORT || 3001),
  databaseUrl: process.env.DATABASE_URL,
  maxBotToken: process.env.MAX_BOT_TOKEN || '',
  maxApiBase: process.env.MAX_API_BASE || 'https://platform-api.max.ru',
  // Секрет проверки initData от MAX (может называться по-разному в кабинете).
  initDataSecret: process.env.INITDATA_SECRET || process.env.MAX_INITDATA_SECRET || process.env.MAX_WEBAPP_SECRET || '',
  botUsername: process.env.BOT_USERNAME || '',
  publicWebUrl: process.env.PUBLIC_WEB_URL || 'http://localhost:8080',
};

module.exports = { config };
