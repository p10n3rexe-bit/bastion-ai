# Подключение OpenAI
[ChatGPT Plus](https://help.openai.com/en/articles/6950777-what-is-chatgpt-plus) и биллинг API разделены. [Sign in with ChatGPT](https://learn.chatgpt.com/codex/sign-in-with-chatgpt) позволяет дать поддерживаемому приложению согласие на использование своего плана для подходящих задач. [Token Sharing](https://learn.chatgpt.com/siwc/token-sharing-open-source) связывает OAuth-регистрацию с пользователем и рабочим пространством. Для удалённо размещаемых приложений документация предлагает [подать заявку](https://openai.com/form/sign-in-with-chatgpt-interest/). Применимость общего плана владельца к запросам учеников не подтверждена. [Ограничения preview](https://learn.chatgpt.com/siwc/token-sharing-open-source/preview-limitations) также отличаются от обычного Responses API.

[Codex SDK](https://learn.chatgpt.com/docs/codex-sdk) предназначен для сценариев Codex. Веб-автоматизация ChatGPT и передача учётных данных не входят в используемый сценарий. [Условия использования](https://openai.com/policies/terms-of-use/).

BASTION AI использует только ChatGPT Plan Usage через OAuth для реальных вызовов модели. MockProvider используется в локальных тестах.

## Целевая интеграция Plan Usage

OpenAI позволяет одному приложению хранить несколько независимых регистраций. Каждая привязана к владельцу Telegram, валидированному субъекту, workspace и выданному client ID. Совпадающие email не объединяются. Владелец выбирает активную регистрацию. Запросы не переключаются на чужой аккаунт при лимите или ошибке. Bastion Control показывает операционный статус. [Accounts and sessions](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)

Руководство для self-hosted VM описывает локальный loopback OAuth и защищённый перенос выбранной регистрации того же пользователя на свою VM с сохранением отдельного host ID VM. Эта процедура не подтверждает право использовать preview для общего размещённого Telegram-сервиса. Для BASTION AI подайте заявку как для remotely hosted app. Укажите Bothost Pro, Telegram, подтверждённую аудиторию, индивидуальный OAuth и согласие каждого владельца, возрастную аудиторию, хранение и удаление данных, управление кредитами, лимиты и отсутствие общего пула. Получите подтверждение допустимого размещения, использования детьми и схемы redirect URI. [Self-hosted VMs](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms) · [Форма заявки](https://openai.com/form/sign-in-with-chatgpt-interest/)

После согласования зарегистрируйте клиент по выданным условиям. Связывайте одноразовую OAuth-сессию с Telegram-владельцем, проверяйте state, nonce, PKCE и подпись, issuer, audience, expiry ID-токена. Проверяйте выданные права Plan Usage и привязку workspace до сохранения. Выполняйте одно обновление токенов на регистрацию одновременно и атомарно заменяйте вращаемый refresh token. При отключении прекращайте запросы, отзывайте токен через endpoint из discovery и удаляйте локальные секреты. Секреты храните с AES-GCM и отдельным ключом хоста.

Каталог запрашивается официальным `GET https://api.openai.com/v1/models` для выбранного аккаунта. При выборе сохраняется slug, а пользователю показывается display_name. Inference использует публичный Responses со `store:false` и `stream:true`. Возможности определяются отдельно для каждого аккаунта и модели. Hosted tools и часть типов входов ограничены preview. [Models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) · [Preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)

## Реализованный личный режим

Соберите проект на своём компьютере, задайте `PLAN_USAGE_ENABLED=true`, числовой `OWNER_TELEGRAM_ID`, `ENCRYPTION_KEY` из 32 случайных байт в Base64 и отдельный `DATABASE_PATH`. Реестр моделей задаётся `MODEL_ALLOWLIST_JSON`. Чтобы узнать фактические ID для конфигурации, после входа используйте локальную команду `npm run plan -- catalog`. В боте видны только разрешённые модели.

### Вход из меню бота на личном компьютере

В личной установке задайте `PLAN_LOCAL_SIGNIN_ENABLED=true` вместе с `PLAN_USAGE_ENABLED=true`. Запустите бот на компьютере, где будет открыт браузер. В личном чате OWNER выберите `/owner → Подключения → Войти через OpenAI`. Скопируйте одноразовый адрес `127.0.0.1` из сообщения и откройте его на этом компьютере в течение трёх минут. Локальный обработчик направит браузер на официальный экран согласия OpenAI. При успехе бот сохраняет подключение в зашифрованном виде и выбирает его. В Telegram передаётся только временный локальный адрес запуска. OpenAI-код и токены обрабатывает сервер.

Для общего бота на Bothost оставьте `PLAN_LOCAL_SIGNIN_ENABLED=false`, `PLAN_USAGE_ENABLED=false` и `OPENAI_OAUTH_ENABLED=false`. Адрес 127.0.0.1 доступен только на устройстве, где работает локальный обработчик.

### Вход из командной строки

1. Остановите бот, который использует базу. Выполните `npm run plan -- signin` и откройте ссылку Continue with ChatGPT на той же машине. Loopback-порт выбирается при запуске сеанса.
2. Команда `npm run plan -- list` показывает отдельные регистрации. Команды `select <id>`, `reauthorize <id>` и `disconnect <id>` применяются только к указанному подключению. Bastion Control показывает операционный статус владельцу, позволяет выбрать и отключить регистрацию. Сами секреты доступны только серверному процессу.
3. Для собственной VM установите ту же версию приложения. Скопируйте нужную регистрацию командой `npm run plan -- export <id> account.bastion`, затем перенесите зашифрованный файл, например через SSH. На VM укажите тот же секрет шифрования и Telegram ID. Импортируйте `npm run plan -- import account.bastion` и удалите промежуточный файл после проверки. Целевой host ID создаётся отдельно. Запускайте обновление токенов только на VM. Для повторного входа в локальном браузере используйте loopback из доверенного локального сеанса для целевой установки. [Self-hosted VMs](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms)

Приложение хранит историю в своём SQLite и заново передаёт ограниченное окно сообщений. Диалог закреплён за выбранной регистрацией. При переключении аккаунта для продолжения работы начните новый диалог или верните прежний аккаунт. Production OAuth с аккаунтом и реальные лимиты конкретного плана требуют проверки владельцем. Образовательные ответы в общей установке ждут допуска к публичному OAuth. RP, модерация и сайт доступны без подключения ChatGPT.

В личном режиме владелец управляет доступом к кредитам в ChatGPT Settings → Usage. Если платные действия не разрешены, оставьте использование кредитов для приложения выключенным.

## Обновление окружения

Удалите старые `AI_PROVIDER`, `ENABLE_PAID_OPENAI`, `OPENAI_API_KEY`, `COMPATIBLE_BASE_URL`, `COMPATIBLE_API_KEY`, `OPENAI_MODELS_JSON` и `PLAN_PRIVATE_OWNER_ID` из закрытой конфигурации. Перенесите проверенные правила моделей из старого списка в `MODEL_ALLOWLIST_JSON`, если ранее использовали его как источник правил. Для уже авторизованной личной установки задайте `PLAN_USAGE_ENABLED=true` и сохраните прежние `OWNER_TELEGRAM_ID`, `DATABASE_PATH` и `ENCRYPTION_KEY`, чтобы открыть существующие подключения.

GitHub CI использует MockProvider либо локальные фикстуры. Регистрации Plan Usage, защищённые файлы переноса, шифровальные ключи и реальные .env не входят в репозиторий. Публикация исходников не подтверждает допуск OpenAI.
