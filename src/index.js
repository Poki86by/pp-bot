const TELEGRAM_API = 'https://api.telegram.org';
const WEBHOOK_PATH = '/telegram';
const SETUP_PATH = '/admin/webhook';
const DONATION_AMOUNTS = [25, 50, 100];
const DONATION_PAYLOAD_PREFIX = 'donate:v1';
const STATS_DAYS = 7;

function requiredEnv(env, name) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing required Worker setting: ${name}`);
  return value;
}

function getBotConfig(env) {
  const token = requiredEnv(env, 'TOKEN');
  const webhookSecret = requiredEnv(env, 'WEBHOOK_SECRET');
  const webAppUrl = requiredEnv(env, 'WEBAPP_URL');

  let parsedWebAppUrl;
  try {
    parsedWebAppUrl = new URL(webAppUrl);
  } catch {
    throw new Error('WEBAPP_URL must be a valid HTTPS URL');
  }
  if (parsedWebAppUrl.protocol !== 'https:') {
    throw new Error('WEBAPP_URL must be a valid HTTPS URL');
  }
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(webhookSecret)) {
    throw new Error('WEBHOOK_SECRET must contain 1-256 letters, numbers, underscores, or hyphens');
  }

  return { token, webhookSecret, webAppUrl };
}

async function telegram(env, method, payload = {}) {
  const token = requiredEnv(env, 'TOKEN');
  const response = await fetch(`${TELEGRAM_API}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const result = await response.json();
  if (!response.ok || !result.ok) {
    throw new Error(`Telegram API ${method} failed (${response.status}): ${result.description || 'unknown error'}`);
  }
  return result.result;
}

async function sendMessage(env, chatId, text, options = {}) {
  return telegram(env, 'sendMessage', {
    chat_id: chatId,
    text,
    ...options
  });
}

function getStatsAdminId(env) {
  const value = env.STATS_ADMIN_ID?.trim();
  if (!value || !/^\d+$/.test(value)) return null;
  const id = Number(value);
  return isValidTelegramId(id) ? id : null;
}

function isValidTelegramId(id) {
  return Number.isSafeInteger(id) && id > 0;
}

async function hashTelegramUserId(userId, secret) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(String(userId)));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function recordAudienceActivity(env, userId, started = false) {
  const database = env.AUDIENCE_STATS;
  if (!database || !isValidTelegramId(userId)) return;

  const hashSecret = requiredEnv(env, 'STATS_HASH_SECRET');
  if (hashSecret.length < 32) {
    throw new Error('STATS_HASH_SECRET must contain at least 32 characters');
  }
  const userHash = await hashTelegramUserId(userId, hashSecret);
  const today = new Date().toISOString().slice(0, 10);
  if (started) {
    await database.prepare(
      'INSERT INTO audience_users (user_hash, first_started_on) VALUES (?, ?) ON CONFLICT(user_hash) DO NOTHING'
    ).bind(userHash, today).run();
  }
  await database.prepare(
    'INSERT INTO audience_daily_active (active_on, user_hash) VALUES (?, ?) ON CONFLICT(active_on, user_hash) DO NOTHING'
  ).bind(today, userHash).run();
}

function getStatsStartDay() {
  return new Date(Date.now() - (STATS_DAYS - 1) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

async function getAudienceStats(env) {
  const database = env.AUDIENCE_STATS;
  const startDay = getStatsStartDay();
  await database.prepare('DELETE FROM audience_daily_active WHERE active_on < ?').bind(startDay).run();

  const [total, starts, active] = await Promise.all([
    database.prepare('SELECT COUNT(*) AS total FROM audience_users').first(),
    database.prepare(
      'SELECT first_started_on AS day, COUNT(*) AS count FROM audience_users WHERE first_started_on >= ? GROUP BY first_started_on ORDER BY first_started_on'
    ).bind(startDay).all(),
    database.prepare(
      'SELECT active_on AS day, COUNT(*) AS count FROM audience_daily_active WHERE active_on >= ? GROUP BY active_on ORDER BY active_on'
    ).bind(startDay).all()
  ]);
  return { total: total?.total ?? 0, starts: starts.results || [], active: active.results || [] };
}

function formatDailyStats(rows) {
  const counts = new Map(rows.map(({ day, count }) => [day, count]));
  return Array.from({ length: STATS_DAYS }, (_, index) => {
    const day = new Date(Date.now() - (STATS_DAYS - index - 1) * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    return `${day}: ${counts.get(day) || 0}`;
  }).join('\n');
}

async function sendAudienceStats(env, chatId) {
  if (!env.AUDIENCE_STATS) {
    await sendMessage(env, chatId, 'Статистика не настроена: хранилище не подключено.');
    return;
  }

  const stats = await getAudienceStats(env);
  await sendMessage(env, chatId,
`📊 Статистика бота
Уникальные пользователи, запустившие бота: ${stats.total}

Новые пользователи за 7 дней:
${formatDailyStats(stats.starts)}

Активные пользователи за 7 дней:
${formatDailyStats(stats.active)}`);
}

function donationPayload(userId, amount) {
  return `${DONATION_PAYLOAD_PREFIX}:${userId}:${amount}`;
}

function isValidDonationPayment(payment, userId) {
  return isValidTelegramId(userId)
    && DONATION_AMOUNTS.includes(payment?.total_amount)
    && payment?.currency === 'XTR'
    && payment.invoice_payload === donationPayload(userId, payment.total_amount);
}

async function sendDonationOptions(env, chatId) {
  await sendMessage(env, chatId,
`💛 Полная версия и все функции доступны бесплатно.

Если хотите поддержать развитие проекта, выберите сумму в Telegram Stars. Пожертвование добровольное и не открывает дополнительных функций.`,
  {
    reply_markup: {
      inline_keyboard: [
        DONATION_AMOUNTS.map((amount) => ({
          text: `⭐ ${amount} Stars`,
          callback_data: `donate:${amount}`
        }))
      ]
    }
  });
}

async function sendDonationInvoice(env, chatId, userId, amount) {
  if (!isValidTelegramId(userId) || !DONATION_AMOUNTS.includes(amount)) {
    throw new Error('Invalid Telegram Stars donation request');
  }

  await telegram(env, 'sendInvoice', {
    chat_id: chatId,
    title: 'Поддержка проекта',
    description: 'Добровольное пожертвование. Все функции доступны бесплатно.',
    payload: donationPayload(userId, amount),
    provider_token: '',
    currency: 'XTR',
    prices: [{ label: 'Пожертвование', amount }]
  });
}

async function handlePreCheckoutQuery(update, env) {
  const query = update.pre_checkout_query;
  if (!query?.id) return;

  const valid = isValidDonationPayment(query, query.from?.id);
  await telegram(env, 'answerPreCheckoutQuery', {
    pre_checkout_query_id: query.id,
    ok: valid,
    ...(!valid && {
      error_message: 'Данные пожертвования не совпадают. Откройте /donate и попробуйте снова.'
    })
  });
}

async function handleSuccessfulPayment(message, env) {
  const payment = message.successful_payment;
  if (!isValidDonationPayment(payment, message.from?.id)) {
    console.warn('Rejected invalid Telegram Stars donation receipt');
    await sendMessage(env, message.chat.id,
      'Платёж получен, но автоматическая проверка не прошла. Сохраните чек в Telegram и свяжитесь с владельцем бота.');
    return;
  }

  await sendMessage(env, message.chat.id,
    'Спасибо за поддержку проекта! 💛 Пожертвование добровольное, все функции доступны всем.');
}

async function handleMessage(update, env, config) {
  const message = update.message;
  if (!message) return;

  const text = typeof message.text === 'string' ? message.text : '';
  const [commandText, startPayload] = text.trim().split(/\s+/, 2);
  const command = (commandText || '').split('@', 1)[0].toLowerCase();

  if (message.successful_payment) {
    await handleSuccessfulPayment(message, env);
    return;
  }

  if (command === '/start') {
    if (startPayload === 'donate') {
      await sendDonationOptions(env, message.chat.id);
      return;
    }

    const name = message.from?.first_name || 'друг';
    await sendMessage(env, message.chat.id,
`🍽 *Привет, ${name}!*

Это бот *ПП-Заготовки* — семейный планировщик меню. Все функции доступны бесплатно.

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
          [{ text: '🍽 Открыть конструктор', web_app: { url: config.webAppUrl } }],
          [{ text: '💛 Поддержать проект', callback_data: 'donate' }]
        ]
      }
    });
  }

  if (command === '/donate') {
    await sendDonationOptions(env, message.chat.id);
    return;
  }

  if (command === '/stats') {
    const adminId = getStatsAdminId(env);
    if (message.chat.type === 'private'
      && adminId !== null
      && message.from?.id === adminId
      && message.chat.id === adminId) {
      await sendAudienceStats(env, message.chat.id);
    }
    return;
  }

  const webAppData = message.web_app_data?.data;
  if (typeof webAppData === 'string') {
    let payload;
    try {
      payload = JSON.parse(webAppData);
    } catch {
      // Ignore malformed Web App data.
    }
    if (payload && Object.keys(payload).length === 1 && payload.action === 'donate') {
      await sendDonationOptions(env, message.chat.id);
    }
  }
}

async function handleCallback(update, env) {
  const query = update.callback_query;
  if (!query) return;

  const chatId = query.message?.chat?.id;
  if (chatId === undefined) return;

  if (query.data === 'donate') {
    await telegram(env, 'answerCallbackQuery', { callback_query_id: query.id });
    await sendDonationOptions(env, chatId);
    return;
  }

  const donationMatch = /^donate:(\d+)$/.exec(query.data || '');
  if (donationMatch) {
    const amount = Number(donationMatch[1]);
    if (!DONATION_AMOUNTS.includes(amount) || !isValidTelegramId(query.from?.id)) {
      await telegram(env, 'answerCallbackQuery', {
        callback_query_id: query.id,
        text: 'Не удалось проверить сумму пожертвования.'
      });
      return;
    }
    await telegram(env, 'answerCallbackQuery', { callback_query_id: query.id });
    await sendDonationInvoice(env, chatId, query.from.id, amount);
    return;
  }

  await telegram(env, 'answerCallbackQuery', {
    callback_query_id: query.id,
    text: 'Все функции доступны бесплатно. Поддержать проект можно через /donate.'
  });
}

export async function processUpdate(update, env) {
  const config = getBotConfig(env);
  const message = update.message;
  if (message?.chat?.type === 'private' && isValidTelegramId(message.from?.id)) {
    const text = typeof message.text === 'string' ? message.text.trim() : '';
    const command = (text.split(/\s+/, 1)[0] || '').split('@', 1)[0].toLowerCase();
    try {
      await recordAudienceActivity(env, message.from.id, command === '/start');
    } catch (error) {
      console.error('Audience statistics recording failed', error);
    }
  }

  const callback = update.callback_query;
  if (callback?.message?.chat?.type === 'private' && isValidTelegramId(callback.from?.id)) {
    try {
      await recordAudienceActivity(env, callback.from.id);
    } catch (error) {
      console.error('Audience statistics recording failed', error);
    }
  }

  await handleMessage(update, env, config);
  await handleCallback(update, env);
  await handlePreCheckoutQuery(update, env);
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

function isSetupAuthorized(request, env) {
  const expected = env.SETUP_SECRET;
  return typeof expected === 'string'
    && expected.length >= 32
    && request.headers.get('Authorization') === `Bearer ${expected}`;
}

async function handleWebhookAdmin(request, env) {
  if (!isSetupAuthorized(request, env)) {
    return new Response('Unauthorized', { status: env.SETUP_SECRET ? 401 : 503 });
  }

  if (request.method === 'GET') {
    return jsonResponse(await telegram(env, 'getWebhookInfo'));
  }

  if (request.method === 'POST') {
    const config = getBotConfig(env);
    const requestUrl = new URL(request.url);
    if (requestUrl.protocol !== 'https:') {
      return new Response('Webhook setup requires an HTTPS Worker URL', { status: 400 });
    }
    const result = await telegram(env, 'setWebhook', {
      url: `${requestUrl.origin}${WEBHOOK_PATH}`,
      secret_token: config.webhookSecret,
      allowed_updates: ['message', 'callback_query', 'pre_checkout_query']
    });
    return jsonResponse(result);
  }

  if (request.method === 'DELETE') {
    return jsonResponse(await telegram(env, 'deleteWebhook', { drop_pending_updates: false }));
  }

  return new Response('Method not allowed', {
    status: 405,
    headers: { Allow: 'GET, POST, DELETE' }
  });
}

export async function handleRequest(request, env) {
  const url = new URL(request.url);

  if (url.pathname === '/health' && request.method === 'GET') {
    return new Response('ok');
  }

  if (url.pathname === SETUP_PATH) {
    try {
      return await handleWebhookAdmin(request, env);
    } catch (error) {
      console.error('Webhook administration failed', error);
      return new Response('Webhook operation failed', { status: 502 });
    }
  }

  if (url.pathname === WEBHOOK_PATH && request.method === 'POST') {
    const webhookSecret = env.WEBHOOK_SECRET;
    if (!webhookSecret || request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== webhookSecret) {
      return new Response('Forbidden', { status: 403 });
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return new Response('Invalid JSON', { status: 400 });
    }

    try {
      await processUpdate(update, env);
      return new Response('ok');
    } catch (error) {
      console.error('Telegram update processing failed', error);
      return new Response('Update processing failed', { status: 500 });
    }
  }

  return new Response('Not found', { status: 404 });
}

export default { fetch: handleRequest };
