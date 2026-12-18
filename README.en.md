# BASTION AI

**Fortress of Knowledge** — an independent educational Telegram project with Sebastian, private study conversations, group moderation and social RP. BASTION Studio produces PNG, PDF and editable PPTX files. BASTION WEB provides nine public pages in Russian and English without access to the bot database or administration.

The initial release is **v0.1.0-alpha**. Node.js 22.18+ and npm are required. Run npm ci, npm run lint, npm run build, npm run build:web and npm test. Start the website with npm run start:web after optionally copying web/.env.example to web/.env. Start the bot with npm start after configuring the one bot token and OWNER ID. Use MockProvider for verification only. The paid API and public OpenAI OAuth are disabled by default.

SQLite tables are initialised idempotently; keep operational data, tokens, backups and local .env files outside Git. Use separate containers for stricter isolation, or the combined launcher when an authorised host permits a single instance. Never start multiple pollers for one Telegram token.

[Russian overview](README.md) · [GitHub workflow](GITHUB_SETUP.md) · [Security](SECURITY.md) · [Testing](TESTING.md) · [Bothost](DEPLOY_BOTHOST.md) · [Web deployment](WEB_DEPLOY.md)
