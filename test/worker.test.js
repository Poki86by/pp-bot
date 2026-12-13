import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { handleRequest } from '../src/index.js';

const originalFetch = globalThis.fetch;
const telegramCalls = [];

function createEnv(overrides = {}) {
  const records = new Map();
  return {
    TOKEN: 'test-token',
    WEBHOOK_SECRET: 'webhook-secret_123456789012345678901234',
    SETUP_SECRET: 'setup-secret_1234567890123456789012345',
    WEBAPP_URL: 'https://menu.example/tg.html',
    ADMIN_ID: '123456789',
    PAID_USERS: {
      async get(key, options) {
        const value = records.get(key);
        if (value === undefined) return null;
        return options?.type === 'json' ? JSON.parse(value) : value;
      },
      async put(key, value) {
        records.set(key, value);
      }
    },
    records,
    ...overrides
  };
}

function mockTelegramApi() {
  telegramCalls.length = 0;
  globalThis.fetch = async (url, options) => {
    const method = new URL(url).pathname.split('/').at(-1);
    const body = JSON.parse(options.body);
    telegramCalls.push({ method, body });
    const result = method === 'getWebhookInfo'
      ? { url: 'https://worker.example/telegram', pending_update_count: 0 }
      : true;
    return new Response(JSON.stringify({ ok: true, result }), {
      headers: { 'Content-Type': 'application/json' }
    });
  };
}

function webhookRequest(update, secret = 'webhook-secret_123456789012345678901234') {
  return new Request('https://worker.example/telegram', {
    method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
    body: JSON.stringify(update)
  });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('health endpoint is available without bot credentials', async () => {
  const response = await handleRequest(new Request('https://worker.example/health'), {});
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'ok');
});

test('webhook rejects requests without Telegram secret token', async () => {
  mockTelegramApi();
  const response = await handleRequest(webhookRequest({ update_id: 1 }, 'wrong-secret'), createEnv());
  assert.equal(response.status, 403);
  assert.equal(telegramCalls.length, 0);
});

test('authorized setup registers webhook and exposes verification endpoint', async () => {
  mockTelegramApi();
  const env = createEnv();
  const setupRequest = (method) => new Request('https://worker.example/admin/webhook', {
    method,
    headers: { Authorization: `Bearer ${env.SETUP_SECRET}` }
  });

  const setResponse = await handleRequest(setupRequest('POST'), env);
  assert.equal(setResponse.status, 200);
  assert.deepEqual(telegramCalls[0], {
    method: 'setWebhook',
    body: {
      url: 'https://worker.example/telegram',
      secret_token: env.WEBHOOK_SECRET,
      allowed_updates: ['message', 'callback_query']
    }
  });

  const verifyResponse = await handleRequest(setupRequest('GET'), env);
  assert.equal(verifyResponse.status, 200);
  assert.deepEqual(await verifyResponse.json(), {
    url: 'https://worker.example/telegram',
    pending_update_count: 0
  });
  assert.equal(telegramCalls[1].method, 'getWebhookInfo');
});

test('start command preserves menu and configured Web App URL', async () => {
  mockTelegramApi();
  const response = await handleRequest(webhookRequest({
    update_id: 2,
    message: { chat: { id: 456 }, from: { id: 456, first_name: 'Тест' }, text: '/start' }
  }), createEnv());

  assert.equal(response.status, 200);
  assert.equal(telegramCalls[0].method, 'sendMessage');
  assert.equal(telegramCalls[0].body.chat_id, 456);
  assert.match(telegramCalls[0].body.text, /семейный планировщик меню/);
  assert.equal(telegramCalls[0].body.reply_markup.inline_keyboard[0][0].web_app.url, 'https://menu.example/tg.html');
});

test('unpaid user receives the existing payment message and callback', async () => {
  mockTelegramApi();
  const response = await handleRequest(webhookRequest({
    update_id: 3,
    callback_query: {
      id: 'callback-1',
      from: { id: 456, first_name: 'Тест' },
      message: { chat: { id: 456 } },
      data: 'buy'
    }
  }), createEnv());

  assert.equal(response.status, 200);
  assert.equal(telegramCalls[0].body.text,
`💳 *Оплата полной версии — 199 ₽*

Переведите на карту и нажмите «✓ Я оплатил» — активирую вручную в течение часа.

*Карта (Беларусь):* \`0000 0000 0000 0000\`
*Владелец:* ИВАН ИВАНОВ`);
  assert.match(telegramCalls[0].body.text, /Карта \(Беларусь\):/);
  assert.equal(telegramCalls[0].body.reply_markup.inline_keyboard[0][0].callback_data, 'paid_check');
});

test('info, back, and paid-check callbacks keep their messages and routes', async () => {
  mockTelegramApi();
  const env = createEnv();
  const updates = [
    { data: 'info', from: { id: 456, username: 'test-user' } },
    { data: 'back_start', from: { id: 456 } },
    { data: 'paid_check', from: { id: 456, username: 'test-user' } }
  ];

  for (const [index, query] of updates.entries()) {
    const response = await handleRequest(webhookRequest({
      update_id: index + 10,
      callback_query: {
        id: `callback-${index + 10}`,
        ...query,
        message: { chat: { id: 456 } }
      }
    }), env);
    assert.equal(response.status, 200);
  }

  assert.match(telegramCalls[0].body.text, /Полная версия включает/);
  assert.equal(telegramCalls[0].body.reply_markup.inline_keyboard[0][0].callback_data, 'pay');
  assert.equal(telegramCalls[1].body.text, 'Главное меню:');
  assert.equal(telegramCalls[1].body.reply_markup.inline_keyboard[0][0].web_app.url, env.WEBAPP_URL);
  assert.equal(telegramCalls[2].body.text, '⏳ Заявка отправлена. Ожидайте подтверждения (до 1 часа).');
  assert.equal(telegramCalls[3].body.chat_id, env.ADMIN_ID);
  assert.match(telegramCalls[3].body.text, /test-user \(ID: 456\)/);
});

test('paid user lookup and admin activation use per-user KV records', async () => {
  mockTelegramApi();
  const env = createEnv();
  env.records.set('paid:456', JSON.stringify({ paid: true, at: 123 }));

  const buyResponse = await handleRequest(webhookRequest({
    update_id: 4,
    callback_query: {
      id: 'callback-2',
      from: { id: 456 },
      message: { chat: { id: 456 } },
      data: 'buy'
    }
  }), env);
  assert.equal(buyResponse.status, 200);
  assert.equal(telegramCalls[0].method, 'answerCallbackQuery');
  assert.equal(telegramCalls[0].body.text, 'У вас уже полная версия ✓');

  telegramCalls.length = 0;
  const paidResponse = await handleRequest(webhookRequest({
    update_id: 5,
    message: { chat: { id: 123789 }, from: { id: 123456789 }, text: '/paid 789' }
  }), env);
  assert.equal(paidResponse.status, 200);
  const saved = JSON.parse(env.records.get('paid:789'));
  assert.equal(saved.paid, true);
  assert.equal(typeof saved.at, 'number');
  assert.deepEqual(telegramCalls.map((call) => call.body.text), [
    '✅ Оплата подтверждена! Полная версия активирована.',
    'Активирован: 789'
  ]);
});

test('setup endpoint requires authorization and supports webhook removal', async () => {
  mockTelegramApi();
  const denied = await handleRequest(new Request('https://worker.example/admin/webhook', { method: 'POST' }), createEnv());
  assert.equal(denied.status, 401);

  const env = createEnv();
  const response = await handleRequest(new Request('https://worker.example/admin/webhook', {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${env.SETUP_SECRET}` }
  }), env);
  assert.equal(response.status, 200);
  assert.equal(telegramCalls[0].method, 'deleteWebhook');
  assert.equal(telegramCalls[0].body.drop_pending_updates, false);
});
