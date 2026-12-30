// An instance's daily size reading (T-089): the commands, their output, and
// which days are kept. Pure, so the rules are unit-tested.

/** Readings are kept 90 days, today included. */
export const KEEP_DAYS = 90;
const DAY_MS = 24 * 60 * 60_000;

const INSTANCE_ID = /^[a-z0-9]{8}$/;
const checked = (instanceId: string) => {
  if (!INSTANCE_ID.test(instanceId)) throw new Error('Not an instance id');
  return instanceId;
};

/** The UTC day of `at`, as a date column holds it: `YYYY-MM-DD`. */
export const utcDay = (at: Date) => at.toISOString().slice(0, 10);

/** The oldest day still kept at `now`: readings before it are deleted. */
export const oldestKeptDay = (now: Date) =>
  utcDay(new Date(now.getTime() - (KEEP_DAYS - 1) * DAY_MS));

/**
 * The size of the databases the instance's role owns, read as that role over peer
 * authentication from the postgres database: its own, zill_<id> or the one its
 * databases.txt names first, and any extra ones (Nayaka fork, server-layout.md,
 * Databases).
 */
export function databaseSizeCommand(instanceId: string): string[] {
  const user = `zill_${checked(instanceId)}`;
  return [
    'sudo',
    '-n',
    '-u',
    user,
    'psql',
    '-X',
    '-q',
    '-t',
    '-A',
    '-d',
    'postgres',
    '-c',
    'SELECT coalesce(sum(pg_database_size(oid)), 0) FROM pg_database WHERE datdba = (SELECT oid FROM pg_roles WHERE rolname = current_user)',
  ];
}

/**
 * The size of the filestores of all the instance's databases, read at the lowest disk
 * and CPU priority.
 */
export function filestoreSizeCommand(instanceId: string): string[] {
  const id = checked(instanceId);
  return [
    'sudo',
    '-n',
    '-u',
    `zill_${id}`,
    'ionice',
    '-c',
    '3',
    'nice',
    '-n',
    '19',
    'du',
    '-sb',
    `/opt/zill/instances/${id}/data/filestore`,
  ];
}

/** psql's one number, or `du -sb`'s first field; null when it is not one. */
export function parseBytes(stdout: string): number | null {
  const match = /^\s*(\d+)(?:\s|$)/.exec(stdout);
  const bytes = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(bytes) ? bytes : null;
}

/** An instance whose first update hasn't made its filestore yet has none: 0 bytes. */
export const noFilestore = (stderr: string) =>
  stderr.includes('No such file or directory');
