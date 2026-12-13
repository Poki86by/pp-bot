const TELEGRAM_API = 'https://api.telegram.org';
const WEBHOOK_PATH = '/telegram';
const SETUP_PATH = '/admin/webhook';

function requiredEnv(env, name) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing required Worker setting: ${name}`);
  return value;
}

function getBotConfig(env) {
  const token = requiredEnv(env, 'TOKEN');
  const webhookSecret = requiredEnv(env, 'WEBHOOK_SECRET');
  const webAppUrl = requiredEnv(env, 'WEBAPP_URL');
  const adminId = requiredEnv(env, 'ADMIN_ID');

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
  if (!/^\d+$/.test(adminId) || !Number.isSafeInteger(Number(adminId)) || Number(adminId) <= 0) {
    throw new Error('ADMIN_ID must be a positive integer');
  }
  if (!env.PAID_USERS || typeof env.PAID_USERS.get !== 'function' || typeof env.PAID_USERS.put !== 'function') {
    throw new Error('Missing PAID_USERS KV binding');
  }

  return { token, webhookSecret, webAppUrl, adminId };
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

async function isPaid(env, id) {
  const record = await env.PAID_USERS.get(`paid:${id}`, { type: 'json' });
  return !!record?.paid;
}

async function savePaid(env, id) {
  await env.PAID_USERS.put(`paid:${id}`, JSON.stringify({ paid: true, at: Date.now() }));
}

async function handleMessage(update, env, config) {
  const message = update.message;
  if (!message) return;

  console.log(new Date().toLocaleTimeString(), message.from?.id, message.text);
  const text = typeof message.text === 'string' ? message.text : '';

  if (/\/start/.test(text)) {
    const name = message.from?.first_name || 'друг';
    await sendMessage(env, message.chat.id,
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
          [{ text: '🍽 Открыть конструктор', web_app: { url: config.webAppUrl } }],
          [{ text: '💎 Полная версия (семья)', callback_data: 'buy' }],
          [{ text: 'ℹ️ Что даёт полная версия', callback_data: 'info' }]
        ]
      }
    });
  }

  const match = text.match(/\/paid (\d+)/);
  if (match && String(message.from?.id) === config.adminId) {
    await savePaid(env, match[1]);
    await sendMessage(env, match[1], '✅ Оплата подтверждена! Полная версия активирована.');
    await sendMessage(env, message.chat.id, 'Активирован: ' + match[1]);
  }
}

async function handleCallback(update, env, config) {
  const query = update.callback_query;
  if (!query) return;

  const chatId = query.message?.chat?.id;
  if (chatId === undefined) return;

  if (query.data === 'info') {
    await sendMessage(env, chatId,
`💎 *Полная версия включает:*
👨‍👩‍👧 Семейный режим (мама+папа+дети, свои порции)
🛒 Список покупок с ценами
📋 Подробный план заготовок с граммовками
🍰 18 «блюд для души» + лимит в меню
🌙 План накануне + экспорт CSV

Один раз *199 ₽* — доступ навсегда.`,
    {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [
          [{ text: '💳 Оплатить 199 ₽', callback_data: 'pay' }],
          [{ text: '◀ Назад', callback_data: 'back_start' }]
        ]
      }
    });
  }

  if (query.data === 'back_start') {
    await sendMessage(env, chatId, 'Главное меню:', {
      reply_markup: {
        inline_keyboard: [
          [{ text: '🍽 Открыть конструктор', web_app: { url: config.webAppUrl } }],
          [{ text: '💎 Полная версия', callback_data: 'buy' }]
        ]
      }
    });
  }

  if (query.data === 'buy') {
    if (await isPaid(env, query.from.id)) {
      await telegram(env, 'answerCallbackQuery', {
        callback_query_id: query.id,
        text: 'У вас уже полная версия ✓'
      });
      return;
    }
    await sendMessage(env, chatId,
`💳 *Оплата полной версии — 199 ₽*

Переведите на карту и нажмите «✓ Я оплатил» — активирую вручную в течение часа.

*Карта (Беларусь):* \`0000 0000 0000 0000\`
*Владелец:* ИВАН ИВАНОВ`,
    {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [
          [{ text: '✓ Я оплатил', callback_data: 'paid_check' }]
        ]
      }
    });
  }

  if (query.data === 'paid_check') {
    await sendMessage(env, chatId, '⏳ Заявка отправлена. Ожидайте подтверждения (до 1 часа).');
    await sendMessage(env, config.adminId,
      '💰 Запрос на оплату от ' + (query.from.username || query.from.first_name) + ' (ID: ' + query.from.id + ')');
  }
}

export async function processUpdate(update, env) {
  const config = getBotConfig(env);
  await handleMessage(update, env, config);
  await handleCallback(update, env, config);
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
      allowed_updates: ['message', 'callback_query']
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
