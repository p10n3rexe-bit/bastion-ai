# Иконки Telegram

Комплект из 40 оригинальных контурных иконок находится в assets/icons. SVG — исходники. PNG 100×100 с прозрачным фоном предназначены для статических Custom Emoji. Опционально пересоберите их с `CHROMIUM_PATH=/usr/bin/chromium npm run icons`.

Создайте статический набор Custom Emoji в официальном @Stickers через /newemojipack и загрузите PNG как документы по его подсказкам. У каждого элемента укажите понятный обычный emoji для атрибуции Telegram. Получите официальный custom_emoji_id из поля custom_emoji_id элемента в ответе getStickerSet либо из сущности custom_emoji сообщения. Запишите фактические ID в config/icons.json или в Bastion Control. Установите CUSTOM_EMOJI=true.

BASTION AI передаёт icon_custom_emoji_id при наличии прав и использует нейтральные кнопки Telegram. Bot API разрешает custom emoji у ботов, купивших дополнительные username на Fragment, либо в сообщениях, отправленных ботом напрямую в личные чаты, группы и супергруппы, если владелец бота имеет Telegram Premium. Проверяйте условия для своего аккаунта. Ученику отдельная подписка для использования меню не требуется. При отказе Bot API меню повторно отправляется с текстовыми кнопками. [Telegram Bot API](https://core.telegram.org/bots/api#inlinekeyboardbutton) · [Требования к custom emoji](https://core.telegram.org/stickers#static-stickers-and-emoji)

Проверка комплекта локально: npm run icons:check. Скрипт проверяет 40 пар SVG/PNG, размер 100×100, RGBA, CRC, границы PNG и наличие прозрачного фона и видимых пикселей. Статические файлы подготовлены для загрузки, фактическое принятие @Stickers и возможность использования выданных ID требуют проверки в Telegram. Публикация из рабочих тестов не выполняется.
