# Развертывание в Cloudflare Workers

Worker получает обновления Telegram через HTTPS webhook; polling и внешняя база данных не нужны. Все функции бота доступны бесплатно. Добровольные пожертвования принимаются через Telegram Stars и не меняют доступ пользователей.

## 1. Подготовьте Worker

Установите Node.js 24.x, клонируйте ветку с изменениями и установите зависимости:

```sh
git clone --branch main https://github.com/Poki86by/pp-bot.git
cd pp-bot
npm install
```

В `wrangler.jsonc` укажите публичный HTTPS URL Telegram Web App в `WEBAPP_URL`. Войдите в собственный Cloudflare аккаунт через Wrangler:

```sh
npx wrangler login
```

Для первого реального deployment выполните `npm run deploy`. Wrangler покажет URL Worker вида `https://pp-zagotovki-bot.<ваш-subdomain>.workers.dev`; в этом проекте deployment не выполняется автоматически.

## 2. Задайте secrets и подключите webhook

Создайте три случайных секрета и сохраните `SETUP_SECRET` локально в менеджере паролей. Введите значения интерактивно — Wrangler запросит их, не добавляйте секреты в команды или репозиторий:

```sh
npx wrangler secret put TOKEN
npx wrangler secret put WEBHOOK_SECRET
npx wrangler secret put SETUP_SECRET
```

`TOKEN` — токен BotFather, `WEBHOOK_SECRET` — отдельная случайная строка для проверки заголовка Telegram webhook, `SETUP_SECRET` — отдельная случайная строка для защищённого endpoint настройки. `.dev.vars.example` показывает имена локальных переменных; копия `.dev.vars` исключена из Git.

Установите webhook защищённым endpoint. Подставьте URL Worker; секрет вводится скрыто и не попадает в историю команд:

```sh
read -rsp 'SETUP_SECRET: ' SETUP_SECRET; echo
curl -fsS -X POST -H "Authorization: Bearer ${SETUP_SECRET}" "https://<worker-url>/admin/webhook"
curl -fsS -H "Authorization: Bearer ${SETUP_SECRET}" "https://<worker-url>/admin/webhook"
unset SETUP_SECRET
```

Первый запрос вызывает Telegram `setWebhook` с URL `/telegram` и секретным заголовком. Второй получает `getWebhookInfo`; проверьте, что `url` заканчивается на `/telegram`. Endpoint удаления webhook — `DELETE /admin/webhook` с тем же Authorization header. Для проверки доступности Worker откройте `https://<worker-url>/health`.

## 3. Пожертвования Stars

В боте доступны `/donate` и кнопка «Поддержать проект». Web App может открыть тот же сценарий таким payload:

```js
Telegram.WebApp.sendData(JSON.stringify({ action: 'donate' }));
```

Бот предлагает пожертвования на 25, 50 или 100 Telegram Stars. Счёт выставляется в валюте `XTR`; Worker проверяет пользователя, сумму и payload перед подтверждением `pre_checkout_query`, а после `successful_payment` благодарит пользователя. Не-доноры сохраняют полный доступ.

После изменений можно запустить `npm test` и безопасную проверку сборки `npx wrangler deploy --dry-run`. Для реального обновления Worker используйте `npm run deploy`.
