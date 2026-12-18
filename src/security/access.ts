import type { DatabaseSync } from 'node:sqlite';
import type { Mode, Request } from '../providers/providers.js';

export const permissions = {
  users: 'Пользователи и лимиты',
  prompts: 'Промпты',
  stats: 'Статистика и ошибки',
  models: 'Политика моделей',
  looks: 'Оформление',
  settings: 'Глобальные лимиты',
  queue: 'Очередь и отмена',
  maintenance: 'Обслуживание',
  high: 'Режим High',
} as const;
export type Permission = keyof typeof permissions;
export type Role = 'OWNER' | 'ADMIN' | 'STUDENT';
type Effort = NonNullable<Request['effort']>;

export function isPermission(value: string): value is Permission {
  return Object.hasOwn(permissions, value);
}

export class Access {
  constructor(private readonly db: DatabaseSync, private readonly ownerId: number) {}
  role(id: number): Role {
    if (this.ownerId > 0 && id === this.ownerId) return 'OWNER';
    const profile = this.db.prepare('SELECT role,blocked FROM users WHERE id=?').get(id);
    return profile?.role === 'admin' && !profile.blocked ? 'ADMIN' : 'STUDENT';
  }
  isOwner(id: number) { return this.role(id) === 'OWNER'; }
  isStaff(id: number) { return this.role(id) !== 'STUDENT'; }
  has(id: number, permission: Permission) {
    const role = this.role(id);
    return role === 'OWNER' || (role === 'ADMIN' && this.granted(id, permission));
  }
  granted(id: number, permission: Permission) {
    return Boolean(this.db.prepare('SELECT 1 FROM admin_permissions WHERE user_id=? AND permission=?').get(id, permission));
  }
  mayManage(actor: number, target: number) {
    if (this.isOwner(target)) return false;
    const targetProfile = this.db.prepare('SELECT role FROM users WHERE id=?').get(target);
    return !!targetProfile && (this.isOwner(actor) || (targetProfile.role !== 'admin' && this.has(actor, 'users')));
  }
  setAdmin(actor: number, target: number, enable: boolean) {
    if (!this.isOwner(actor) || !this.mayManage(actor, target)) return false;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.db.prepare("UPDATE users SET role=?,mode='instant' WHERE id=? AND role<>?")
        .run(enable ? 'admin' : 'student', target, enable ? 'admin' : 'student');
      if (result.changes) this.db.prepare('DELETE FROM admin_permissions WHERE user_id=?').run(target);
      this.db.exec('COMMIT');
      return Boolean(result.changes);
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  setPermission(actor: number, target: number, permission: Permission, enable: boolean) {
    if (!this.isOwner(actor) || this.isOwner(target) || !isPermission(permission)) return false;
    if (this.db.prepare('SELECT role FROM users WHERE id=?').get(target)?.role !== 'admin') return false;
    if (enable) this.db.prepare('INSERT OR IGNORE INTO admin_permissions VALUES (?,?)').run(target, permission);
    else this.db.prepare('DELETE FROM admin_permissions WHERE user_id=? AND permission=?').run(target, permission);
    return true;
  }
  allowsEffort(id: number, effort: Effort) {
    const profile = this.db.prepare('SELECT blocked FROM users WHERE id=?').get(id);
    if (profile?.blocked && !this.isOwner(id)) return false;
    if (effort === 'xhigh') return this.isOwner(id);
    if (effort === 'high') return this.has(id, 'high');
    return effort === 'medium' && (this.isStaff(id) ||
      this.db.prepare("SELECT value FROM settings WHERE key='medium'").get()?.value !== 'false');
  }
}

export function authorizeMode(mode: Mode, allows: (effort: Effort) => boolean): Request['effort'] {
  if (mode === 'instant') return undefined;
  if (mode === 'auto') return allows('medium') ? 'medium' : undefined;
  const effort = mode === 'extra' ? 'xhigh' : mode;
  if (['medium','high','xhigh'].includes(effort) && allows(effort)) return effort;
  throw new Error('mode_forbidden');
}
