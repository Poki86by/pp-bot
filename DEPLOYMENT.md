# Развертывание в Cloudflare Workers

Worker получает обновления Telegram через HTTPS webhook, а доступ пользователей хранит в Cloudflare KV. VPS, постоянно работающий процесс и Telegram polling не используются. Реальный аккаунт, secrets и deployment здесь не создаются.

## 1. Подготовьте Worker и KV

На своей машине установите Node.js 24.x, клонируйте опубликованную ветку с этими изменениями и установите зависимости:

```sh
git clone --branch main https://github.com/Poki86by/pp-bot.git
cd pp-bot
npm install
```

Если изменения опубликованы не в `main`, укажите эту ветку вместо `main`. Войдите в собственный Cloudflare аккаунт через Wrangler:

```sh
npx wrangler login
```

В Cloudflare Dashboard создайте KV namespace (Workers & Pages → KV) и скопируйте его ID. В `wrangler.jsonc` замените `REPLACE_WITH_KV_NAMESPACE_ID` на этот ID, `WEBAPP_URL` на публичный HTTPS URL вашей Telegram Web App, а `ADMIN_ID` — на ваш Telegram user ID. Это обычные конфигурационные значения, не секреты. Не добавляйте токен бота в `wrangler.jsonc`.

Первый deployment:

```sh
npm run deploy
```

Сохраните выданный Wrangler URL вида `https://pp-zagotovki-bot.<ваш-subdomain>.workers.dev`. Конфигурация использует workers.dev; собственный домен не обязателен.

## 2. Задайте secrets и подключите webhook

Создайте два случайных секрета, например `openssl rand -hex 32`. Сохраните значение `SETUP_SECRET` локально в менеджере паролей: оно понадобится для защищённого вызова endpoint настройки. Введите секреты интерактивно — Wrangler запросит значение, не добавляйте его в команду или репозиторий:

```sh
npx wrangler secret put TOKEN
npx wrangler secret put WEBHOOK_SECRET
npx wrangler secret put SETUP_SECRET
```

`TOKEN` — токен BotFather. `WEBHOOK_SECRET` — отдельная случайная строка для проверки заголовка Telegram webhook; `SETUP_SECRET` — отдельная случайная строка для защиты администраторского endpoint. `.dev.vars.example` показывает имена локальных переменных; копия `.dev.vars` игнорируется Git.

Установите webhook через защищённый endpoint. Подставьте URL из результата Wrangler; секрет вводится скрыто и не попадает в историю команд:

```sh
read -rsp 'SETUP_SECRET: ' SETUP_SECRET; echo
curl -fsS -X POST -H "Authorization: Bearer ${SETUP_SECRET}" "https://<worker-url>/admin/webhook"
curl -fsS -H "Authorization: Bearer ${SETUP_SECRET}" "https://<worker-url>/admin/webhook"
unset SETUP_SECRET
```

Первый запрос вызывает Telegram `setWebhook` с URL `/telegram` и секретным заголовком. Второй получает `getWebhookInfo`; проверьте, что `url` заканчивается на `/telegram`. Для проверки доступности Worker откройте `https://<worker-url>/health`. Endpoint удаления webhook — `DELETE /admin/webhook` с тем же Authorization header.

Для журналов используйте `npx wrangler tail pp-zagotovki-bot`. Чтобы обновить Worker после изменения кода: `npm test`, затем `npm run deploy`.

## Хранение paid-статусов

`/paid ID` записывает прежнюю запись `{ paid: true, at }` в KV по отдельному ключу `paid:<ID>`; кнопка покупки проверяет тот же ключ. Текущий `paid.json` не изменяется и Worker его не читает, а автоматического импорта статусов нет. Если в нём были активные пользователи, их потребуется активировать в Worker командой `/paid ID`; `.gitignore` исключает `paid.json` из Git.

Workers KV распространяет изменения не мгновенно по всем регионам, поэтому недавно активированный статус может короткое время отображаться как неоплаченный в другом регионе. Данные и резервные копии KV находятся в Cloudflare; экспорт из KV не настроен.

## Ограничения бесплатного плана

По текущей документации Cloudflare Workers Free предоставляет до 100 000 Worker-запросов в сутки и 10 ms CPU на invocation. Workers KV Free: до 100 000 чтений и 1 000 записей в сутки, 1 GB хранилища; запись одного ключа ограничена одной операцией в секунду. Суточные лимиты сбрасываются в 00:00 UTC; превышение лимита может приводить к ошибкам запросов/записей до сброса. Для небольшого бота это обычно достаточно, но лимиты и тарифы Cloudflare могут меняться.

Источники: [Workers pricing and limits](https://developers.cloudflare.com/workers/platform/pricing/), [Workers KV limits](https://developers.cloudflare.com/kv/platform/limits/).
