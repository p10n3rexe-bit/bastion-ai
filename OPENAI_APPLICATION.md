# BASTION AI — Sign in with ChatGPT and ChatGPT Plan Usage application draft

**Application status** — Draft for creator review. The public website has not enabled Sign in with ChatGPT or ChatGPT Plan Usage. No external application or approval is claimed.

**Product name** — BASTION AI. **Assistant** — Sebastian. **Public component** — BASTION WEB.

## Product and audience

BASTION AI is an independent education project for school learners. Sebastian helps students understand school topics, work through exercises and prepare study resources in Telegram. Learners can provide a grade level, curriculum, country, language and response preferences. The project includes separate private conversations, explicit educational requests in participating Telegram groups, study document exports and optional attachment analysis when supported by the configured model. Group moderation and social RP features operate locally and do not call AI. BASTION WEB provides product, contact, privacy, terms, security, FAQ and service status pages without a site account.

The intended audience includes minors. The operator will confirm jurisdictions, the minimum age, parental or guardian consent requirements and access restrictions before enabling any OpenAI-connected workflow for that audience. Until the requirements are clarified and implemented, the application proposes an adult owner or adult testing cohort for the integration. No usage statistics, customer endorsements or live provider commitments are asserted.

## Requested integration

We request guidance and eligibility review for the official Sign in with ChatGPT and ChatGPT Plan Usage program for a remotely hosted service. The goal is to support an approved, individually authorised educational use case. Public OAuth, account linking and model access remain disabled pending approval, client registration, implementation review and testing. The existing personal operator flow is separate and is not offered as a shared account for school users.

The proposed authentication entry point would transfer users to the provider’s official authorisation page. BASTION AI will not accept ChatGPT passwords, MFA codes or browser cookies. We do not propose pooling subscriptions, redistributing one owner’s ChatGPT entitlements or relying on personal self-hosted preview terms for the public service. Please confirm whether remote hosting and the intended educational cohort are eligible and specify the required client type, scopes, account linking rules, age restrictions and permitted request data.

The proposed public endpoint is HTTPS at the official domain with callback path /auth/openai/callback. In the submitted version only disabled endpoints are available. Any enabled implementation would use one-time state and nonce, PKCE S256, exact redirect matching, verified token claims, encrypted server-side token storage and one-time code handling. Public web users cannot access Bastion Control or owner account management. Integration endpoints, storage, revocation and release checks will be reviewed against the requirements provided by OpenAI before activation.

## Data handling

The public site reads no Telegram user database and calls no AI provider. The bot stores profiles and separate private or group education contexts in SQLite. An eligible educational request may send relevant context, text and supported attachments to the configured provider. Users can delete their private profile and history from the bot; existing backups, group moderation records and any provider-side data are subject to their own controls. Before submission, the operator will confirm provider-specific disclosures, retention, data location, support procedures and the handling of minors’ data.

## Creator fields to complete before submission

- Confirm the legal operator name, jurisdiction, support and privacy contact.
- Supply the actual HTTPS product URL and links to the RU/EN privacy, terms, contact and security pages.
- Supply the verified Telegram bot username and the planned hosting region and deployment topology.
- Confirm the intended adult testing cohort, the minimum age and consent approach for any later minors’ use.
- Document the intended providers, retention periods, data transfer terms and the process for parental requests.
- After OpenAI responds, record the approved client details, exact registered redirect URI, scopes and your approved usage scenario separately in deployment settings.

[OpenAI interest form](https://openai.com/form/sign-in-with-chatgpt-interest/) · [OpenAI preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)

The source repository is intended to remain private. Public product and policy links will use the creator-approved HTTPS site on Bothost after a separately authorised deployment. GitHub CI uses mocks and does not call OpenAI.
