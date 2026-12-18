import { capabilities, ecosystem, faq, profile, steps, tr, type Lang, type Pair } from './copy.ts';
import { privacy, security, terms } from './legal.ts';
import type { WebConfig } from './config.ts';

export const publicPaths = ['/','/features','/about','/privacy','/terms','/security','/contact','/faq','/status'] as const;
export type PublicPath = typeof publicPaths[number];
const titles: Record<PublicPath,Pair> = {
  '/':['BASTION AI — Fortress of Knowledge','BASTION AI — Fortress of Knowledge'],
  '/features':['Возможности','Features'], '/about':['О проекте','About'],
  '/privacy':['Политика конфиденциальности','Privacy Policy'], '/terms':['Условия использования','Terms of Use'],
  '/security':['Безопасность','Security'], '/contact':['Контакты','Contact'], '/faq':['Частые вопросы','Frequently Asked Questions'],
  '/status':['Состояние сервиса','Service Status'],
};
const descriptions: Record<PublicPath,Pair> = {
  '/':['Sebastian — персональный интеллектуальный помощник для школьного образования в Telegram.','Sebastian is a personal AI assistant for school education in Telegram.'],
  '/features':['Школьные предметы, отдельные диалоги, анализ заданий и создание учебных файлов.','School subjects, separate conversations, assignment analysis and study file export.'],
  '/about':['Независимый образовательный проект BASTION AI и его компоненты.','The independent education project BASTION AI and its components.'],
  '/privacy':['Какие данные обрабатывает BASTION AI, как они хранятся и как их удалить.','What data BASTION AI processes, how it is stored and how to remove it.'],
  '/terms':['Правила использования BASTION AI, образовательные ограничения и условия для групп.','BASTION AI usage rules, educational limitations and conditions for groups.'],
  '/security':['Разделение сайта, Telegram и административных функций.','Separation of the website, Telegram and administrative features.'],
  '/contact':['Контактные данные проекта BASTION AI и связь с оператором.','BASTION AI contact details and how to reach the operator.'],
  '/faq':['Ответы на вопросы о Sebastian, учебных форматах, доступе и данных.','Answers about Sebastian, study formats, access and data.'],
  '/status':['Состояние сайта, Telegram-бота и публичной интеграции OpenAI.','Status of the website, Telegram bot and public OpenAI integration.'],
};
export const escape = (value:string) => value.replace(/[&<>"']/g,char => ({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;',
})[char]!);
export function link(path:string, lang:Lang) {
  const [base,fragment] = path.split('#');
  return base + (lang === 'en' ? '?lang=en' : '') + (fragment ? '#' + fragment : '');
}

type View = { lang:Lang; path:PublicPath|'404'; settings:WebConfig; assets:Record<string,string> };
const arrow = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14m-5-5 5 5-5 5"/></svg>';
const diagonal = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18 18 6M8 6h10v10"/></svg>';
const telegram = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m3.3 11 16.8-6.5-3.1 15-5.2-4.1-2.7 2.4-.2-4.6zm5.6 2.2 7.5-5.4"/></svg>';
const chevrons = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M5 7h14M5 12h14M5 17h14"/></svg>';
const icon = (name:string, className = '') => '<img class="icon ' + className + '" src="/static/icons/' + name + '.svg" width="24" height="24" alt="">';
const t = (view:View,ru:string,en:string) => tr(view.lang,[ru,en]);
const pair = (view:View,value:Pair) => escape(tr(view.lang,value));
const resolved = (view:View, path:string) => escape(link(path,view.lang));
const mark = (view:View,size=34) => '<img class="brand-mark" src="' + view.assets['mark.svg'] + '" alt="" width="' + size + '" height="' + size + '">';
const tgHref = (view:View) => escape(view.settings.telegramUrl || link('/contact#telegram',view.lang));

function branding(view:View) {
  return `<a class="brand" href="${resolved(view,'/')}" aria-label="BASTION AI — ${t(view,'главная','home')}">${mark(view)}<span>BASTION <b>AI</b></span></a>`;
}
function telegramButton(view:View, short = false) {
  return `<a class="button ${short ? 'button-nav' : 'button-light'}" href="${tgHref(view)}">${telegram}<span>${short ? 'Telegram' : t(view,'Открыть в Telegram','Open in Telegram')}</span>${short ? diagonal : ''}</a>`;
}
function navigation(view:View) {
  const items: [string,Pair][] = [['/',['Главная','Home']],['/features',['Возможности','Features']],['/#how',['Как это работает','How it works']],['/security',['Безопасность','Security']],['/faq',['FAQ','FAQ']]];
  const menu = items.map(([route,label]) => `<a href="${resolved(view,route)}"${view.path === route ? ' aria-current="page"' : ''}>${pair(view,label)}</a>`).join('');
  const current = view.path === '404' ? '/' : view.path;
  const langs = `<div class="languages" role="group" aria-label="${t(view,'Язык','Language')}"><a href="${link(current,'ru')}" lang="ru" hreflang="ru"${view.lang === 'ru' ? ' aria-current="true"' : ''}>RU</a><a href="${link(current,'en')}" lang="en" hreflang="en"${view.lang === 'en' ? ' aria-current="true"' : ''}>EN</a></div>`;
  return `<a href="#main" class="skip">${t(view,'К содержанию','Skip to content')}</a><header class="header">
    <div class="container header-row">${branding(view)}
    <nav class="desktop-nav" aria-label="${t(view,'Основная навигация','Main navigation')}">${menu}</nav>
    <div class="header-tools">${langs}${telegramButton(view,true)}
    <details class="mobile-menu"><summary aria-label="${t(view,'Меню','Menu')}">${chevrons}</summary><nav aria-label="${t(view,'Основная навигация','Main navigation')}">${menu}${telegramButton(view,true)}</nav></details></div>
    </div></header>`;
}
function footer(view:View) {
  const links: PublicPath[] = ['/features','/about','/security','/faq','/status','/privacy','/terms','/contact'];
  return `<footer class="footer"><div class="container"><div class="footer-grid"><div>${branding(view)}<p>Fortress of Knowledge</p></div>
    <nav aria-label="${t(view,'Ссылки сайта','Site links')}">${links.map(path => `<a href="${resolved(view,path)}">${pair(view,titles[path])}</a>`).join('')}</nav></div>
    <div class="footer-end"><span>BASTION WEB</span><span>${t(view,'Независимый образовательный проект','An independent education project')}</span></div></div></footer>`;
}
function sectionHead(view:View,label:Pair,title:Pair,desc:Pair) {
  return `<header class="section-head"><p class="eyebrow"><span></span>${pair(view,label)}</p><h2>${pair(view,title)}</h2><p class="section-detail">${pair(view,desc)}</p></header>`;
}
function demo(view:View) {
  return `<div class="demo-frame"><div class="demo-label"><span>${telegram} Telegram</span><span class="demo-example">${t(view,'ПРИМЕР ДИАЛОГА','SAMPLE CHAT')}</span></div>
    <div class="demo-chat" aria-label="${t(view,'Пример учебного диалога Sebastian','Example study chat with Sebastian')}">
      <div class="chat-head">${mark(view,39)}<div><strong>Flash AI</strong><small>${t(view,'Учебный помощник Sebastian','Study assistant Sebastian')}</small></div><div class="chat-dots" aria-hidden="true">···</div></div>
      <div class="chat-content"><div class="chat-user">${t(view,'Реши уравнение x² − 5x + 6 = 0','Solve x² − 5x + 6 = 0')}</div>
      <div class="chat-answer"><strong>${t(view,'Разложим на множители.','Let’s factor the expression.')}</strong><p>${t(view,'Ищем два числа с суммой 5 и произведением 6. Это 2 и 3.','Find two numbers with a sum of 5 and a product of 6: 2 and 3.')}</p><div class="equation">(x − 2)(x − 3) = 0</div><p class="chat-result">${t(view,'Ответ:','Answer:')} <b>x = 2, x = 3</b></p></div></div>
      <div class="chat-bottom">${icon('learning')} <span>${t(view,'8 класс','Grade 8')}</span><span class="small-dot"></span><span>${t(view,'Алгебра','Algebra')}</span></div>
    </div></div>`;
}
function featureCards(view:View, expanded = false) {
  return capabilities.map(entry => `<article class="card feature-card">
    <div class="card-top"><span class="icon-tile">${icon(entry.icon)}</span>${entry.beta ? `<span class="tag">${t(view,'В РАЗРАБОТКЕ','IN DEVELOPMENT')}</span>` : ''}</div>
    <h3>${pair(view,entry.name)}</h3><p>${pair(view,entry.desc)}</p>${expanded ? `<p class="card-more">${pair(view,entry.detail)}</p>` : ''}</article>`).join('');
}
function ecosystemCards(view:View) {
  return ecosystem.map(entry => `<article class="card ecosystem-card"><span class="icon-tile">${icon(entry.icon)}</span><div><h3>${entry.name}</h3><p>${pair(view,entry.body)}</p></div></article>`).join('');
}
function faqList(view:View, length = faq.length) {
  return `<div class="faq-list">${faq.slice(0,length).map(([question,answer]) => `<details><summary>${pair(view,question)}<span aria-hidden="true"></span></summary><p>${pair(view,answer)}</p></details>`).join('')}</div>`;
}
function home(view:View) {
  return `<section class="hero"><img class="hero-image" src="${view.assets['fortress.webp']}" width="1500" height="1000" alt="" fetchpriority="high"><div class="hero-shade"></div>
    <div class="container hero-grid"><div class="hero-copy"><p class="hero-brand">${mark(view,29)} BASTION AI</p><h1>Fortress of<br>Knowledge<span>.</span></h1>
    <p class="hero-lead">${t(view,'Персональный интеллектуальный помощник для школьного образования.','A personal AI assistant for school education.')}</p>
    <p class="hero-body">${t(view,'Sebastian объясняет сложные темы и помогает создавать учебные материалы с учётом класса и программы.','Sebastian explains difficult subjects and helps create study materials tailored to your grade and curriculum.')}</p>
    <div class="hero-actions">${telegramButton(view)}<a class="button button-outline" href="${resolved(view,'/features')}">${t(view,'Возможности сервиса','Explore features')}${arrow}</a></div></div>
    ${demo(view)}</div></section>
    <section class="container section features" id="features">${sectionHead(view,['ВОЗМОЖНОСТИ','FEATURES'],['От вопроса до понимания','From question to understanding'],['Разберите задачу, уточните непонятное и сохраните материал, к которому можно вернуться.','Work through a problem, ask for clarification and save material you can come back to.'])}
    <div class="feature-grid">${featureCards(view)}</div><a class="text-link" href="${resolved(view,'/features')}">${t(view,'Все возможности','All features')}${arrow}</a></section>
    <section class="profile-section"><div class="container split"><div>${sectionHead(view,['ПЕРСОНАЛИЗАЦИЯ','PERSONALISATION'],['Объяснения под ваш уровень','Explanations at your level'],['Учебный профиль помогает Sebastian подбирать язык, примеры и глубину объяснения. Настройки можно менять в личном чате с ботом.','Your study profile helps Sebastian choose the language, examples and depth of explanations. Change your preferences in a private chat with the bot.'])}</div>
    <div class="profile-grid">${profile.map(item => `<div class="profile-cell">${icon(item.icon)}<span>${pair(view,item.name)}</span><strong>${pair(view,item.sample)}</strong></div>`).join('')}</div></div></section>
    <section class="container section" id="how">${sectionHead(view,['КАК ЭТО РАБОТАЕТ','HOW IT WORKS'],['Четыре шага к объяснению','Four steps to an explanation'],['Учебный диалог начинается прямо в Telegram.','Your study conversation starts in Telegram.'])}
    <ol class="steps">${steps.map((step,i) => `<li><div class="step-top"><span>${String(i+1).padStart(2,'0')}</span>${icon(step.icon)}</div><h3>${pair(view,step.title)}</h3><p>${pair(view,step.body)}</p></li>`).join('')}</ol></section>
    <section class="ecosystem-section"><div class="container section">${sectionHead(view,['ЭКОСИСТЕМА','ECOSYSTEM'],['Один проект, шесть компонентов','One project, six components'],['В центре BASTION AI — образование. Остальные компоненты помогают создавать материалы и управлять сообществами.','Education is at the core of BASTION AI. The other components support study materials and group communities.'])}
    <div class="feature-grid">${ecosystemCards(view)}</div></div></section>
    <section class="container section home-faq">${sectionHead(view,['FAQ','FAQ'],['Перед первым заданием','Before your first assignment'],['О доступе, профиле и работе Sebastian.','About access, your profile and how Sebastian works.'])}${faqList(view,3)}<a class="text-link" href="${resolved(view,'/faq')}">${t(view,'Все вопросы','All questions')}${arrow}</a></section>`;
}
function article(view:View, entries:[Pair,Pair][]) {
  return entries.map(([title,body]) => `<section><h2>${pair(view,title)}</h2><p>${pair(view,body)}</p></section>`).join('');
}
function operator(view:View) {
  return view.settings.owner ? escape(view.settings.owner) : t(view,'Имя оператора пока не опубликовано.','The operator name has not been published.');
}
function contact(view:View) {
  const email = view.settings.contact ? `<a href="mailto:${escape(view.settings.contact)}">${escape(view.settings.contact)}</a>` :
    t(view,'Адрес электронной почты пока не опубликован.','A contact email has not been published.');
  return `<div class="feature-grid details-grid">
    <section class="card"><span class="icon-tile">${icon('profile')}</span><h2>${t(view,'Оператор проекта','Project operator')}</h2><p>${operator(view)}</p></section>
    <section class="card"><span class="icon-tile">${icon('support')}</span><h2>${t(view,'Электронная почта','Email')}</h2><p>${email}</p></section>
    <section class="card" id="telegram"><span class="icon-tile">${icon('connect')}</span><h2>Telegram</h2><p>${view.settings.telegramUrl ? `<a href="${tgHref(view)}">@${escape(view.settings.username)}</a>` : t(view,'Публичная ссылка на бота пока не указана.','A public bot link has not been configured.')}</p></section>
    </div><div class="prose contact-note"><h2>${t(view,'Вопросы о данных и безопасности','Privacy and security enquiries')}</h2><p>${t(view,'Для запросов об обработке данных используйте опубликованный контакт оператора. Не присылайте пароли, коды доступа или учебные вложения с личными данными.','Use the published operator contact for questions about data processing. Do not send passwords, access codes or study attachments containing personal data.')}</p></div>`;
}
function serviceStatus(view:View) {
  const rows = [
    {name:'BASTION WEB',state:t(view,'Сайт отвечает','Website responding'),note:t(view,'Состояние определяется по текущему ответу страницы.','This status reflects the current page response.'),live:true},
    {name:'Flash AI / Telegram',state:t(view,'Нет мониторинга','Not monitored'),note:t(view,'Веб-сайт не проверяет работу бота или доступность модели.','The website does not probe the bot or model availability.'),live:false},
    {name:'OpenAI Sign in & Plan Usage',state:t(view,'Отключено','Disabled'),note:t(view,'Публичная интеграция ожидает подтверждённого доступа.','The public integration awaits confirmed access.'),live:false},
  ];
  return `<ul class="status-list">${rows.map(row => `<li class="card"><div><h2>${row.name}</h2><p>${row.note}</p></div><span class="status-badge${row.live ? ' status-live' : ''}"><i></i>${row.state}</span></li>`).join('')}</ul>`;
}
function subpage(view:View) {
  const path = view.path;
  if (path === '404') return `<section class="container subpage"><h1>${t(view,'Страница не найдена','Page not found')}</h1><a class="text-link" href="${resolved(view,'/')}">${t(view,'На главную','Back to home')}${arrow}</a></section>`;
  let body: string;
  switch(path) {
    case '/features': body = `<div class="feature-grid">${featureCards(view,true)}</div>`; break;
    case '/about': body = `<div class="prose about-intro"><p>${t(view,'BASTION AI — независимый проект для школьного образования. Sebastian помогает разбирать задачи, узнавать ход решения и готовить материалы в Telegram. Проект не аффилирован с OpenAI.','BASTION AI is an independent school education project. Sebastian helps students understand problems, follow the reasoning and prepare materials in Telegram. The project is not affiliated with OpenAI.')}</p></div><div class="feature-grid">${ecosystemCards(view)}</div>`; break;
    case '/faq': body = faqList(view); break;
    case '/contact': body = contact(view); break;
    case '/status': body = serviceStatus(view); break;
    case '/privacy': body = `<div class="prose">${article(view,privacy)}<section><h2>${t(view,'Контакт по вопросам данных','Privacy contact')}</h2><p>${operator(view)} <a href="${resolved(view,'/contact')}">${t(view,'Страница контактов','Contact page')}</a>.</p></section><aside class="notice"><h2>${t(view,'До публичного запуска','Before public launch')}</h2><p>${t(view,'Создателю необходимо подтвердить имя оператора и контакт, юрисдикцию и применимые права, перечень поставщиков, сроки хранения и процедуру работы с данными несовершеннолетних.','The creator needs to confirm the operator identity and contact, jurisdiction and applicable rights, provider list, retention policy and the process for handling minors’ data.')}</p></aside></div>`; break;
    case '/terms': body = `<div class="prose">${article(view,terms)}<a href="${resolved(view,'/privacy')}">${t(view,'Политика конфиденциальности','Privacy Policy')}</a></div>`; break;
    case '/security': body = `<div class="prose">${article(view,security)}<a href="${resolved(view,'/contact')}">${t(view,'Связаться с проектом','Contact the project')}</a></div>`; break;
    default: body = '';
  }
  return `<section class="container subpage"><div class="subpage-head"><p class="eyebrow"><span></span> BASTION AI</p><h1>${pair(view,titles[path])}</h1><p>${pair(view,descriptions[path])}</p></div>${body}</section>`;
}
export function html(view:View) {
  const {path,lang,settings,assets} = view;
  const title = path === '404' ? t(view,'Страница не найдена','Page not found') + ' | BASTION AI'
    : pair(view,titles[path]) + (path === '/' ? '' : ' | BASTION AI');
  const description = path === '404' ? '' : pair(view,descriptions[path]);
  const canonical = path !== '404' && settings.base ? settings.base + resolved(view,path) : undefined;
  const alt = path === '404' || !settings.base ? '' :
    (['ru','en','x-default'] as const).map(locale => `<link rel="alternate" hreflang="${locale}" href="${escape(settings.base! + link(path,locale === 'en' ? 'en':'ru'))}">`).join('');
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="theme-color" content="#101010"><title>${title}</title><meta name="description" content="${description}">
    ${canonical ? `<link rel="canonical" href="${canonical}">` : '<meta name="robots" content="noindex,nofollow">'}${alt}
    <meta property="og:type" content="website"><meta property="og:site_name" content="BASTION AI"><meta property="og:locale" content="${lang === 'ru' ? 'ru_RU':'en_US'}">
    <meta property="og:title" content="${title}"><meta property="og:description" content="${description}">
    ${canonical ? `<meta property="og:url" content="${canonical}"><meta property="og:image" content="${escape(settings.base! + assets['fortress.webp'])}">` : ''}
    <link rel="icon" href="${assets['mark.svg']}" type="image/svg+xml"><link rel="stylesheet" href="${assets['site.css']}">
    </head><body>${navigation(view)}<main id="main">${path === '/' ? home(view) : subpage(view)}</main>${footer(view)}</body></html>`;
}
