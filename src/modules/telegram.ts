import type { Context } from 'grammy';
import { escapeHtml } from '../services/rendering/render.js';
import type { ModuleManager } from './store.js';

export const mention = (id: number, label: string) => '<a href="tg://user?id=' + id + '">' + escapeHtml(label) + '</a>';
export type TelegramRight = 'can_restrict_members' | 'can_delete_messages' | 'can_pin_messages';
export async function allowed(ctx: Context, right?: TelegramRight, botAlso = false) {
  if (!ctx.chat || !ctx.from || ctx.from.is_bot || ctx.message?.sender_chat) return false;
  const chat = ctx.chat.id;
  const actor = await ctx.api.getChatMember(chat,ctx.from.id).catch(() => undefined);
  const permitted = actor?.status === 'creator' || (actor?.status === 'administrator' && (!right || actor[right]));
  return !!permitted && (!botAlso || !right || await botRight(ctx,right));
}
export async function botRight(ctx: Context,right: TelegramRight) {
  if (!ctx.chat) return false;
  const bot = await ctx.api.getChatMember(ctx.chat.id,ctx.me.id).catch(() => undefined);
  return bot?.status === 'creator' || (bot?.status === 'administrator' && bot[right]);
}
export function activeMember(member: { status:string; is_member?:boolean } | undefined) {
  return !!member && !['left','kicked'].includes(member.status) && (member.status !== 'restricted' || member.is_member === true);
}
export async function target(ctx: Context,store: ModuleManager,args: string,former = false) {
  const match = /^@([a-z0-9_]{5,32})(?:\s+|$)/i.exec(args);
  const reply = ctx.message?.reply_to_message;
  const user = reply && !reply.sender_chat ? reply.from : undefined;
  const known = match ? store.find(ctx.chat!.id,match[1],former)
    : user ? {id:user.id,label:[user.first_name,user.last_name].filter(Boolean).join(' ')} : undefined;
  const rest = match ? args.slice(match[0].length).trim() : args.trim();
  if (!known || known.id === ctx.me.id) return { member:undefined, rest };
  const membership = await ctx.api.getChatMember(ctx.chat!.id,known.id).catch(() => undefined);
  if (!membership || (!former && !activeMember(membership)) ||
      (match && membership.user.username?.toLowerCase() !== match[1].toLowerCase())) return { member:undefined, rest };
  return { member: { ...known, membership }, rest };
}
