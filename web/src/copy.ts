export type Lang = 'ru' | 'en';
export type Pair = readonly [string,string];
export const tr = (lang:Lang, pair:Pair) => pair[lang === 'ru' ? 0 : 1];

export const capabilities: { icon:string; name:Pair; desc:Pair; detail:Pair; beta?:boolean }[] = [
  { icon:'math', name:['Школьные задачи','School problems'],
    desc:['Разбирайте решения по шагам и понимайте, почему ответ получился именно таким.','Work through solutions step by step and understand why the answer follows.'],
    detail:['Математика, алгебра и геометрия: от дробей и уравнений до доказательств.','Math, algebra and geometry, from fractions and equations to proofs.'] },
  { icon:'learning', name:['Науки и языки','Sciences and languages'],
    desc:['Физика и химия, русский язык и литература, история, обществознание и иностранные языки.','Physics and chemistry, Russian and literature, history, social studies and foreign languages.'],
    detail:['Физика, химия, русский язык, литература, история, обществознание и иностранные языки.','Physics, chemistry, Russian, literature, history, social studies and foreign languages.'] },
  { icon:'photo', name:['Фото задания','Assignment photos'],
    desc:['Прикрепите снимок задания, чтобы разобрать его в диалоге.','Attach a photo of an assignment to work through it in chat.'],
    detail:['Возможность зависит от выбранной модели. Проверка с публичной конфигурацией ещё предстоит.','This requires a compatible model. Validation with the public configuration is pending.'], beta:true },
  { icon:'text', name:['Учебные документы','Study documents'],
    desc:['Добавляйте учебные файлы в диалог и задавайте вопросы по их содержанию.','Add study files to a conversation and ask questions about their contents.'],
    detail:['В проекте предусмотрены PDF, TXT, DOCX и PPTX. Доступность анализа зависит от формата и модели.','The project supports inputs in PDF, TXT, DOCX and PPTX. Analysis depends on format and model.'] },
  { icon:'presentation', name:['Материалы на выходе','Exportable materials'],
    desc:['Сохраняйте объяснения в PNG или PDF. Создавайте редактируемые презентации PPTX.','Save explanations as PNG or PDF. Create editable PPTX presentations.'],
    detail:['Генерация файлов проверена локально. Результаты можно сохранять и дорабатывать.','File generation has been tested locally. You can save and edit the resulting materials.'] },
  { icon:'history', name:['Профиль и история','Profile and history'],
    desc:['Подстройте объяснения под себя и продолжайте работу в отдельных диалогах.','Adapt explanations to your needs and continue work in separate conversations.'],
    detail:['Личный учебный профиль и история диалогов хранятся отдельно от групповых обращений.','Your personal study profile and conversations are separate from group requests.'] },
];
export const profile: { icon:string; name:Pair; sample:Pair }[] = [
  {icon:'learning',name:['Класс','Grade'],sample:['8 класс','Grade 8']},{icon:'geography',name:['Страна','Country'],sample:['По вашему выбору','Your choice']},
  {icon:'text',name:['Программа','Curriculum'],sample:['Школьная','School curriculum']},{icon:'language',name:['Язык','Language'],sample:['Русский','English']},
  {icon:'pdf',name:['Формат ответа','Answer format'],sample:['Текст или файл','Text or file']},{icon:'reasoning',name:['Детализация','Level of detail'],sample:['Пошагово','Step by step']},
];
export const steps: { icon:string; title:Pair; body:Pair }[] = [
  {icon:'connect',title:['Откройте бота','Open the bot'],body:['Перейдите в Telegram и откройте Sebastian.','Go to Telegram and open Sebastian.']},
  {icon:'profile',title:['Настройте профиль','Set up your profile'],body:['Укажите класс, программу и удобный язык.','Choose your grade, curriculum and language.']},
  {icon:'new',title:['Отправьте задание','Send an assignment'],body:['Начните с вопроса, фотографии или документа.','Start with a question, photo or document.']},
  {icon:'learning',title:['Получите объяснение','Get an explanation'],body:['Разберите решение или сохраните учебный материал.','Walk through the solution or save a study resource.']},
];
export const ecosystem: {icon:string; name:string; body:Pair}[] = [
  {icon:'learning',name:'Bastion Education',body:['Учебный помощник Sebastian.','Your study assistant, Sebastian.']},
  {icon:'presentation',name:'Bastion Studio',body:['Документы и редактируемые презентации.','Documents and editable presentations.']},
  {icon:'photo',name:'Bastion Vision',body:['Анализ изображений с совместимой моделью.','Image analysis with a compatible model.']},
  {icon:'connect',name:'Bastion RP',body:['Социальные взаимодействия в группах.','Social interactions in groups.']},
  {icon:'users',name:'Bastion Manager',body:['Настройки и модерация Telegram-групп.','Telegram group settings and moderation.']},
  {icon:'admin',name:'Bastion Control',body:['Закрытая административная система проекта.','The project’s private administration system.']},
];
export const faq: [Pair,Pair][] = [
  [['Для кого предназначен Sebastian?','Who is Sebastian for?'],['Для школьников, которые хотят разобраться в теме и увидеть ход решения. Учитель, учебник и собственная проверка остаются важными.','For school students who want to understand a subject and see how a solution works. Teachers, textbooks and independent checks remain important.']],
  [['Нужна ли регистрация на сайте?','Do I need a website account?'],['Нет. Все страницы открыты. Учебный профиль создаётся в личном чате с ботом.','No. All pages are public. You set up your study profile in a private chat with the bot.']],
  [['Какие файлы можно использовать?','Which files can I use?'],['Проект принимает фотографии и ряд учебных форматов. Анализ вложений зависит от выбранного провайдера и модели. Экспорт поддерживает PNG, PDF и редактируемый PPTX.','The project accepts photographs and several study file formats. Attachment analysis depends on the provider and model. Exports include PNG, PDF and editable PPTX.']],
  [['Нужна ли подписка ChatGPT?','Do I need a ChatGPT subscription?'],['Веб-сайт не требует подписки. Вход через ChatGPT и ChatGPT Plan Usage на публичном сайте отключены. Доступ к моделям в боте зависит от конфигурации сервиса.','The website requires no subscription. Sign in with ChatGPT and ChatGPT Plan Usage are disabled on the public website. Model access in the bot depends on service configuration.']],
  [['Отправляется ли переписка группы в ИИ?','Are ordinary group messages sent to AI?'],['Education в группе должен быть включён и отвечает только после явного обращения. Обычная переписка, RP и команды модерации не вызывают ИИ-провайдера.','Group Education must be enabled and only responds to an explicit request. Ordinary chat, RP and moderation commands do not call an AI provider.']],
  [['Как удалить данные?','How can I delete my data?'],['Отправьте /delete в личном чате с ботом и подтвердите действие. Политика объясняет, что происходит с резервными копиями, групповыми записями и данными у поставщиков.','Send /delete in a private chat with the bot and confirm. The privacy policy explains what happens to backups, group records and data held by providers.']],
  [['Может ли Sebastian ошибаться?','Can Sebastian make mistakes?'],['Да. Проверяйте вычисления, факты и важные выводы по учебным материалам или с преподавателем.','Yes. Check calculations, facts and important conclusions against study materials or with a teacher.']],
];
