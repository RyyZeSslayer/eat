require('dotenv').config();

const config = {
  port: Number(process.env.PORT || 3001),
  databaseUrl: process.env.DATABASE_URL,
  maxBotToken: process.env.MAX_BOT_TOKEN || '',
  maxApiBase: process.env.MAX_API_BASE || 'https://platform-api.max.ru',
  botUsername: process.env.BOT_USERNAME || '',
  publicWebUrl: process.env.PUBLIC_WEB_URL || 'http://localhost:8080',
  webAdminSecret: process.env.WEB_ADMIN_SECRET || 'change-me-in-production',
};

module.exports = { config };
