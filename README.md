# BASTION AI

Учебный Telegram-бот. Sebastian ведёт отдельные диалоги и составляет ответы с учётом школьного профиля. Bastion Studio создаёт PNG, PDF и редактируемый PPTX. Bastion Control управляет доступом, шаблонами, очередями и эксплуатацией.

Для запуска нужны Node.js 22.18+ либо 24 LTS и npm. Перенесите нужные поля из .env.example в закрытый .env, выполните npm ci, npm run build и npm start. Для Telegram требуется токен отдельного бота. MockProvider проверяет интерфейс без подключения к языковой модели. Для общей установки с собственной моделью выберите compatible и заполните серверный список моделей. Платный OpenAI API выключен по умолчанию.

- [Развёртывание Bothost Pro](DEPLOY_BOTHOST.md) и [резервный Altare Always Free](DEPLOY_ALTARE.md)
- [Plan Usage и провайдеры](OPENAI_AUTH.md)
- [Администрирование](ADMIN_GUIDE.md), [иконки](ICONS_SETUP.md) и [промпты](PROMPTS_GUIDE.md)
- [Архитектура](ARCHITECTURE.md), [безопасность](SECURITY.md) и [проверки](TESTING.md)
- [Состояние](PROGRESS.md) и [план](TASKS.md)

[Локальный запуск на Windows](LOCAL_SETUP.md) · [Группы и три модуля](docs/GROUPS_GUIDE.md) · [Дополненное ТЗ](docs/MODULES_SPEC.md) · [Учебные задания](docs/SCHOOL_TEST_CASES.md)

[BASTION WEB: локальный запуск](WEB_SETUP.md) · [Сайт на Bothost](WEB_DEPLOY.md) · [Черновик заявки OpenAI](OPENAI_APPLICATION.md)

Предварительный релиз v0.1.0-alpha: [история изменений](CHANGELOG.md) · [репозиторий и версии](GITHUB_SETUP.md) · [English documentation](README.en.md).
