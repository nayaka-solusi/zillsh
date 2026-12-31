import type { EntityManager } from 'typeorm';
import { InstanceDatabase } from './entities.js';

// An instance's databases (Nayaka fork, server-layout.md, Databases): their
// rules, and the list every instance playbook gets as zill_databases.

/** A full name: a letter or _, then letters, digits and _, 40 at most. */
export const DATABASE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
/** What the user types after `<prefix>_`. */
export const DATABASE_SUFFIX = /^[A-Za-z0-9_]{1,30}$/;
/** An instance's prefix, 24 characters at most. */
export const DATABASE_PREFIX = /^[A-Za-z_][A-Za-z0-9_]{0,23}$/;

/** The prefix of an instance's new databases: its own, or `zill_<id>`. */
export const prefixOf = (instance: {
  id: string;
  databasePrefix: string | null;
}) => instance.databasePrefix ?? `zill_${instance.id}`;

/** Why a prefix doesn't fit the instance, or null. */
export function prefixProblem(prefix: string, instanceId: string) {
  if (!DATABASE_PREFIX.test(prefix))
    return 'databasePrefix must be a letter or _, then up to 23 letters, digits or _';
  if (/^zill_/i.test(prefix) && prefix !== `zill_${instanceId}`)
    return `databasePrefix may start with zill_ only as zill_${instanceId}, this instance's own`;
  return null;
}

/**
 * Why a full name can't be one of the instance's databases, or null: the
 * playbooks' rules (databases.yml), so a bad name fails here, not on the server.
 */
export function nameProblem(name: string, instanceId: string) {
  if (!DATABASE_NAME.test(name))
    return `${name} is too long or has characters other than letters, digits and _`;
  if (/(_restore|_old)$|_removed_/.test(name))
    return `${name} ends in _restore or _old, or holds _removed_: Zillsh gives such names to databases it sets aside`;
  if (/^(postgres|template0|template1)$/i.test(name))
    return `${name} is Postgres's own`;
  if (
    /^zill_/i.test(name) &&
    name !== `zill_${instanceId}` &&
    !name.startsWith(`zill_${instanceId}_`)
  )
    return `${name} is another instance's name`;
  return null;
}

/** What a database run changes in the list: the database it adds, removes or makes main. */
export interface DatabasesChange {
  add?: string;
  remove?: string;
  main?: string;
}

/**
 * The instance's `ready` (and `restoring`) databases as playbooks get them: the main one first,
 * then the others in the order they were added. With a change, the list after
 * it: a database added comes last, one made main first.
 */
export async function databaseNames(
  manager: EntityManager,
  instanceId: string,
  change: DatabasesChange = {},
): Promise<string[]> {
  const rows = await manager.find(InstanceDatabase, {
    where: { instanceId },
    order: { main: 'DESC', createdAt: 'ASC', name: 'ASC' },
  });
  const names = rows
    // A database being restored is still there, and still served.
    .filter((row) => row.status === 'ready' || row.status === 'restoring')
    .map((row) => row.name)
    .filter((name) => name !== change.remove && name !== change.add);
  if (change.add) names.push(change.add);
  if (change.main)
    return [change.main, ...names.filter((name) => name !== change.main)];
  return names;
}

/** `zill_databases` for a playbook of the instance: its databases as they are. */
export async function databasesVars(
  manager: EntityManager,
  instanceId: string,
): Promise<{ zill_databases: string[] }> {
  return { zill_databases: await databaseNames(manager, instanceId) };
}

/** The name of the instance's main database: its own, `zill_<id>` before any. */
export async function mainDatabase(
  manager: EntityManager,
  instanceId: string,
): Promise<string> {
  const main = await manager.findOneBy(InstanceDatabase, {
    instanceId,
    main: true,
  });
  return main?.name ?? `zill_${instanceId}`;
}
