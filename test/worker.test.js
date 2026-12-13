import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { handleRequest } from '../src/index.js';

const originalFetch = globalThis.fetch;
const telegramCalls = [];
const WEBHOOK_SECRET = 'webhook-secret_123456789012345678901234';

function createEnv(overrides = {}) {
  return {
    TOKEN: 'test-token',
    WEBHOOK_SECRET,
    SETUP_SECRET: 'setup-secret_1234567890123456789012345',
    WEBAPP_URL: 'https://menu.example/tg.html',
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

function webhookRequest(update, secret = WEBHOOK_SECRET) {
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

test('authorized setup registers payment and message updates without KV', async () => {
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
      secret_token: WEBHOOK_SECRET,
      allowed_updates: ['message', 'callback_query', 'pre_checkout_query']
    }
  });

  const verifyResponse = await handleRequest(setupRequest('GET'), env);
  assert.equal(verifyResponse.status, 200);
  assert.deepEqual(await verifyResponse.json(), {
    url: 'https://worker.example/telegram',
    pending_update_count: 0
  });
});

test('start command advertises free access and support button', async () => {
  mockTelegramApi();
  const response = await handleRequest(webhookRequest({
    update_id: 2,
    message: { chat: { id: 456 }, from: { id: 456, first_name: 'Тест' }, text: '/start' }
  }), createEnv());

  assert.equal(response.status, 200);
  assert.equal(telegramCalls[0].method, 'sendMessage');
  assert.equal(telegramCalls[0].body.chat_id, 456);
  assert.match(telegramCalls[0].body.text, /Все функции доступны бесплатно/);
  const keyboard = telegramCalls[0].body.reply_markup.inline_keyboard;
  assert.equal(keyboard[0][0].web_app.url, 'https://menu.example/tg.html');
  assert.equal(keyboard[1][0].callback_data, 'donate');
});

test('/start donate deep link opens donation options without the welcome message', async () => {
  mockTelegramApi();
  const response = await handleRequest(webhookRequest({
    update_id: 12,
    message: { chat: { id: 456 }, from: { id: 456, first_name: 'Тест' }, text: '/start donate' }
  }), createEnv());

  assert.equal(response.status, 200);
  assert.equal(telegramCalls.length, 1);
  assert.equal(telegramCalls[0].method, 'sendMessage');
  assert.equal(telegramCalls[0].body.chat_id, 456);
  assert.match(telegramCalls[0].body.text, /выберите сумму в Telegram Stars/);
  assert.doesNotMatch(telegramCalls[0].body.text, /семейный планировщик меню/);
  assert.deepEqual(telegramCalls[0].body.reply_markup.inline_keyboard[0].map((button) => button.callback_data), [
    'donate:25', 'donate:50', 'donate:100'
  ]);
});

test('/donate offers fixed Stars amounts and creates an XTR invoice', async () => {
  mockTelegramApi();
  const env = createEnv();
  const response = await handleRequest(webhookRequest({
    update_id: 3,
    message: { chat: { id: 456 }, from: { id: 456 }, text: '/donate' }
  }), env);

  assert.equal(response.status, 200);
  const options = telegramCalls[0].body;
  assert.match(options.text, /добровольное/i);
  assert.deepEqual(options.reply_markup.inline_keyboard[0].map((button) => button.callback_data), [
    'donate:25', 'donate:50', 'donate:100'
  ]);

  telegramCalls.length = 0;
  const invoiceResponse = await handleRequest(webhookRequest({
    update_id: 4,
    callback_query: {
      id: 'callback-1',
      from: { id: 456 },
      message: { chat: { id: 456 } },
      data: 'donate:50'
    }
  }), env);

  assert.equal(invoiceResponse.status, 200);
  assert.equal(telegramCalls[0].method, 'answerCallbackQuery');
  assert.deepEqual(telegramCalls[1], {
    method: 'sendInvoice',
    body: {
      chat_id: 456,
      title: 'Поддержка проекта',
      description: 'Добровольное пожертвование. Все функции доступны бесплатно.',
      payload: 'donate:v1:456:50',
      provider_token: '',
      currency: 'XTR',
      prices: [{ label: 'Пожертвование', amount: 50 }]
    }
  });
});

test('Web App donation payload opens donation options; extra properties are ignored', async () => {
  mockTelegramApi();
  const env = createEnv();

  const response = await handleRequest(webhookRequest({
    update_id: 5,
    message: {
      chat: { id: 456 },
      from: { id: 456 },
      web_app_data: { data: '{"action":"donate"}' }
    }
  }), env);
  assert.equal(response.status, 200);
  assert.equal(telegramCalls.length, 1);
  assert.match(telegramCalls[0].body.text, /выберите сумму/);

  telegramCalls.length = 0;
  const extraDataResponse = await handleRequest(webhookRequest({
    update_id: 6,
    message: {
      chat: { id: 456 },
      from: { id: 456 },
      web_app_data: { data: '{"action":"donate","amount":50}' }
    }
  }), env);
  assert.equal(extraDataResponse.status, 200);
  assert.equal(telegramCalls.length, 0);
});

test('pre-checkout accepts matching invoice and rejects tampered payment details', async () => {
  mockTelegramApi();
  const env = createEnv();
  const validResponse = await handleRequest(webhookRequest({
    update_id: 7,
    pre_checkout_query: {
      id: 'checkout-1',
      from: { id: 456 },
      currency: 'XTR',
      total_amount: 50,
      invoice_payload: 'donate:v1:456:50'
    }
  }), env);
  assert.equal(validResponse.status, 200);
  assert.deepEqual(telegramCalls[0], {
    method: 'answerPreCheckoutQuery',
    body: { pre_checkout_query_id: 'checkout-1', ok: true }
  });

  telegramCalls.length = 0;
  const invalidResponse = await handleRequest(webhookRequest({
    update_id: 8,
    pre_checkout_query: {
      id: 'checkout-2',
      from: { id: 456 },
      currency: 'XTR',
      total_amount: 100,
      invoice_payload: 'donate:v1:789:50'
    }
  }), env);
  assert.equal(invalidResponse.status, 200);
  assert.equal(telegramCalls[0].method, 'answerPreCheckoutQuery');
  assert.equal(telegramCalls[0].body.ok, false);
  assert.match(telegramCalls[0].body.error_message, /не совпадают/);
});

test('successful Stars payment is acknowledged only when receipt matches the user and invoice', async () => {
  mockTelegramApi();
  const env = createEnv();
  const response = await handleRequest(webhookRequest({
    update_id: 9,
    message: {
      chat: { id: 456 },
      from: { id: 456 },
      successful_payment: {
        currency: 'XTR',
        total_amount: 50,
        invoice_payload: 'donate:v1:456:50',
        telegram_payment_charge_id: 'charge-1'
      }
    }
  }), env);

  assert.equal(response.status, 200);
  assert.equal(telegramCalls[0].method, 'sendMessage');
  assert.equal(telegramCalls[0].body.chat_id, 456);
  assert.match(telegramCalls[0].body.text, /Спасибо за поддержку проекта/);
  assert.match(telegramCalls[0].body.text, /все функции доступны всем/);

  telegramCalls.length = 0;
  const invalidResponse = await handleRequest(webhookRequest({
    update_id: 11,
    message: {
      chat: { id: 456 },
      from: { id: 456 },
      successful_payment: {
        currency: 'XTR',
        total_amount: 50,
        invoice_payload: 'donate:v1:789:50'
      }
    }
  }), env);
  assert.equal(invalidResponse.status, 200);
  assert.equal(telegramCalls.length, 1);
  assert.match(telegramCalls[0].body.text, /автоматическая проверка не прошла/);
  assert.doesNotMatch(telegramCalls[0].body.text, /Спасибо за поддержку/);
});

test('legacy payment buttons never request payment or activate paid access', async () => {
  mockTelegramApi();
  const response = await handleRequest(webhookRequest({
    update_id: 10,
    callback_query: {
      id: 'callback-old',
      from: { id: 456 },
      message: { chat: { id: 456 } },
      data: 'buy'
    }
  }), createEnv());

  assert.equal(response.status, 200);
  assert.equal(telegramCalls.length, 1);
  assert.equal(telegramCalls[0].method, 'answerCallbackQuery');
  assert.match(telegramCalls[0].body.text, /доступны бесплатно/);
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
