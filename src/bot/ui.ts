import { readFileSync } from 'node:fs';
import { InlineKeyboard, type Context } from 'grammy';
import { escapeHtml } from '../services/rendering/render.js';

export const botDisplayName = 'Flash AI';

type Icon = { id: string | null; fallback: string };
const icons: Record<string, Icon> = (() => {
  try { return JSON.parse(readFileSync('config/icons.json', 'utf8')); }
  catch { return {}; }
})();
export class UI {
  constructor(private readonly emoji: boolean,
    private readonly iconOverride?: (name: string) => string | undefined,
    private readonly labelOverride?: (name: string) => string | undefined) {}
  keyboard() { return new InlineKeyboard(); }
  button(keyboard: InlineKeyboard, label: string, data: string, icon = '') {
    const id = this.iconOverride?.(icon) || icons[icon]?.id;
    const valid = this.emoji && id && /^\d{1,24}$/.test(id);
    return keyboard.add({
      text: (icon ? this.labelOverride?.(icon) : undefined) || label, callback_data: data,
      ...(valid ? { icon_custom_emoji_id: id } : {}),
    });
  }
  async show(ctx: Context, text: string, keyboard?: InlineKeyboard) {
    const options = { parse_mode: 'HTML' as const, reply_markup: keyboard };
    const plain = keyboard ? InlineKeyboard.from(keyboard.inline_keyboard.map(row => row.map(button => {
      if ('callback_data' in button) return { text: button.text, callback_data: button.callback_data };
      return button;
    }))) : undefined;
    const show = async (markup?: InlineKeyboard, content = text) => {
      const selected = { ...options, reply_markup: markup };
      if (ctx.callbackQuery?.message) await ctx.editMessageText(content, selected);
      else await ctx.reply(content, selected);
    };
    try { await show(keyboard); }
    catch (error) {
      const description = String((error as { description?: string }).description ?? '');
      if (description.includes('message is not modified')) return;
      if (!/emoji|BUTTON|button/i.test(description)) throw error;
      await show(plain,text.replace(/<\/?tg-emoji[^>]*>/g,''));
    }
  }
  brand(title: string, subtitle: string) {
    const id = this.iconOverride?.('ai') || icons.ai?.id;
    const glyph = this.emoji && id && /^\d{1,24}$/.test(id)
      ? '<tg-emoji emoji-id="' + id + '">◇</tg-emoji>' : '◈';
    return '<b>' + glyph + '  ' + escapeHtml(title) + '</b>\n<i>' + escapeHtml(subtitle) + '</i>';
  }
}
