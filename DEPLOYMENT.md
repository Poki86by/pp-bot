# Развертывание в Cloudflare Workers

Worker получает обновления Telegram через HTTPS webhook; для основных функций polling и база данных не нужны. D1 подключается отдельно только для необязательной статистики аудитории. Все функции бота доступны бесплатно. Добровольные пожертвования принимаются через Telegram Stars и не меняют доступ пользователей.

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

Для этого Worker D1 уже создана; привязка `AUDIENCE_STATS` и database ID указаны в `wrangler.jsonc`. Если вы настраиваете отдельный Cloudflare-аккаунт, создайте собственную D1:

```sh
npx wrangler d1 create pp-bot-audience-stats
```

Для отдельного аккаунта замените `database_id` в существующей привязке на значение из вывода команды:

```jsonc
"d1_databases": [
  {
    "binding": "AUDIENCE_STATS",
    "database_name": "pp-bot-audience-stats",
    "database_id": "<database_id из вывода wrangler d1 create>"
  }
]
```

Примените схему:

```sh
npx wrangler d1 migrations apply pp-bot-audience-stats --remote
```

Задайте `STATS_ADMIN_ID` как Cloudflare secret (только числовой Telegram ID; не добавляйте его в `wrangler.jsonc` или репозиторий). Пока secret не задан, команда не отвечает. Добавьте отдельный случайный secret для HMAC-псевдонимов:

```sh
npx wrangler secret put STATS_ADMIN_ID
npx wrangler secret put STATS_HASH_SECRET
```

Для локального запуска добавьте оба значения в `.dev.vars`. Бот сохраняет только HMAC-псевдонимы, дату первого `/start` и уникальную активность по дням — не тексты, имена или исходные Telegram ID. Активность старше 7 дней удаляется при чтении отчёта. `/stats` отвечает только этому ID, только в личном чате; отчёт показывает уникальные запуски и разбивку за последние 7 дней. Если заменить `STATS_HASH_SECRET`, существующие псевдонимы перестанут совпадать, и счётчики уникальных пользователей начнутся заново.

Для первого реального deployment выполните `npm run deploy`. Wrangler покажет URL Worker вида `https://pp-zagotovki-bot.<ваш-subdomain>.workers.dev`; в этом проекте deployment не выполняется автоматически.

## 2. Задайте secrets и подключите webhook

Создайте три основных секрета и сохраните `SETUP_SECRET` локально в менеджере паролей. Введите значения интерактивно — Wrangler запросит их, не добавляйте секреты в команды или репозиторий:

```sh
npx wrangler secret put TOKEN
npx wrangler secret put WEBHOOK_SECRET
npx wrangler secret put SETUP_SECRET
```

`TOKEN` — токен BotFather, `WEBHOOK_SECRET` — отдельная случайная строка для проверки заголовка Telegram webhook, `SETUP_SECRET` — отдельная случайная строка для защищённого endpoint настройки. Секреты `STATS_ADMIN_ID` и `STATS_HASH_SECRET` описаны выше. `.dev.vars.example` показывает имена локальных переменных; копия `.dev.vars` исключена из Git.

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
