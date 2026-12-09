// ============================================================
// PP-ZAGOTOVKI BOT — версия для хостинга (Render/Railway/Glitch)
// Токен и настройки берутся из переменных окружения (задаются на хостинге)
// Плюс встроен HTTP health-check сервер (чтобы хостинг не «усыпил» бота)
// ============================================================
const TelegramBot = require('node-telegram-bot-api');
const http = require('http');

// ===== НАСТРОЙКИ: из переменных окружения хостинга, локально — fallback =====
const TOKEN = process.env.TOKEN || 'ВАШ_ТОКЕН_ОТ_BOTFATHER';
const WEBAPP_URL = process.env.WEBAPP_URL || 'https://ВАШ_НИК.github.io/pp-menu/tg.html';
const ADMIN_ID = parseInt(process.env.ADMIN_ID || '0');

// ===== HTTP health-check (порт хостинг даёт сам через process.env.PORT) =====
const PORT = process.env.PORT || 3000;
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('🤖 PP-Zagotovki bot is alive');
}).listen(PORT, () => console.log('Health-check на порту ' + PORT));

const bot = new TelegramBot(TOKEN, { polling: true });
console.log('✅ Бот запущен');

// ===== База оплат =====
const fs = require('fs');
const PAID_FILE = './paid.json';
let paidUsers = {};
try { paidUsers = JSON.parse(fs.readFileSync(PAID_FILE, 'utf8')); } catch(e) {}
function savePaid() { fs.writeFileSync(PAID_FILE, JSON.stringify(paidUsers, null, 2)); }
function isPaid(id) { return !!paidUsers[id]; }

// ===== КОМАНДЫ =====
bot.onText(/\/start/, (msg) => {
  const chatId = msg.chat.id;
  const name = msg.from.first_name || 'друг';
  bot.sendMessage(chatId,
`🍽 *Привет, ${name}!*

Это бот *ПП-Заготовки* — семейный планировщик меню.

*Что умею:*
🍳 235 рецептов (ПП + кухни мира + «для души»)
👨‍👩‍👧 Меню на всю семью — у каждого своя норма калорий
🛒 Список покупок с ценами (BYN)
📋 План заготовки на воскресенье — 3 часа и неделя готова
🌙 Подсказки «что достать вечером»

*Открыть конструктор* — кнопка ниже 👇`,
    {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [
          [{ text: '🍽 Открыть конструктор', web_app: { url: WEBAPP_URL } }],
          [{ text: '💎 Полная версия (семья)', callback_data: 'buy' }],
          [{ text: 'ℹ️ Что даёт полная версия', callback_data: 'info' }]
        ]
      }
    });
});

bot.on('callback_query', (q) => {
  const chatId = q.message.chat.id;
  const data = q.data;

  if (data === 'info') {
    bot.sendMessage(chatId,
`💎 *Полная версия включает:*
👨‍👩‍👧 Семейный режим (мама+папа+дети, свои порции)
🛒 Список покупок с ценами
📋 Подробный план заготовок с граммовками
🍰 18 «блюд для души» + лимит в меню
🌙 План накануне + экспорт CSV

Один раз *199 ₽* — доступ навсегда.`,
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [
          [{ text: '💳 Оплатить 199 ₽', callback_data: 'pay' }],
          [{ text: '◀ Назад', callback_data: 'back_start' }]
        ]}});
  }

  if (data === 'back_start') {
    bot.sendMessage(chatId, 'Главное меню:', { reply_markup: { inline_keyboard: [
      [{ text: '🍽 Открыть конструктор', web_app: { url: WEBAPP_URL } }],
      [{ text: '💎 Полная версия', callback_data: 'buy' }]
    ]}});
  }

  if (data === 'buy') {
    if (isPaid(q.from.id)) {
      bot.answerCallbackQuery(q.id, { text: 'У вас уже полная версия ✓' });
      return;
    }
    bot.sendMessage(chatId,
`💳 *Оплата полной версии — 199 ₽*

Переведите на карту и нажмите «✓ Я оплатил» — активирую вручную в течение часа.

*Карта (Беларусь):* \`0000 0000 0000 0000\`
*Владелец:* ИВАН ИВАНОВ`,
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [
          [{ text: '✓ Я оплатил', callback_data: 'paid_check' }]
        ]}});
  }

  if (data === 'paid_check') {
    bot.sendMessage(chatId, '⏳ Заявка отправлена. Ожидайте подтверждения (до 1 часа).');
    if (ADMIN_ID) bot.sendMessage(ADMIN_ID,
      '💰 Запрос на оплату от ' + (q.from.username || q.from.first_name) + ' (ID: ' + q.from.id + ')');
  }
});

// Активация админом: /paid ID
bot.onText(/\/paid (\d+)/, (msg, match) => {
  if (msg.from.id !== ADMIN_ID) return;
  paidUsers[match[1]] = { paid: true, at: Date.now() };
  savePaid();
  bot.sendMessage(match[1], '✅ Оплата подтверждена! Полная версия активирована.');
  bot.sendMessage(msg.chat.id, 'Активирован: ' + match[1]);
});

// Лог сообщений
bot.on('message', (msg) => {
  console.log(new Date().toLocaleTimeString(), msg.from.id, msg.text);
});
