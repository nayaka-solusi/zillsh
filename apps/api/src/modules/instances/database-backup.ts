// Downloads one of an instance's databases as Odoo's database manager backs it up
// (Nayaka fork): streamed from the server as it is made, nothing written to disk on
// either side. The command is fixed; only checked values go in its arguments.
import { DATABASE_NAME } from './databases-store.js';
import type { BackupFormat } from './dto.js';

const INSTANCE_ID = /^[a-z0-9]{8}$/;
const ODOO_VERSION = /^\d{2}\.\d$/;

/**
 * Runs as root: reads the database as the instance's role and user, who reach
 * only their own databases, and its files under the instance's home. Writes
 * nothing before pg_dump wrote something, so a database it cannot read ends
 * with an exit code and stderr, and no bytes.
 *
 * zip is the file Odoo's database manager makes: dump.sql (plain, no owner),
 * manifest.json, filestore/. dump is pg_dump's custom format, no owner.
 */
const SCRIPT = String.raw`
import json, os, shutil, subprocess, sys, zipfile
iid, db, version, fmt = sys.argv[1:5]
user = 'zill_' + iid
as_user = ['runuser', '-u', user, '--']
out = sys.stdout.buffer

def fail(message):
    sys.stderr.write((message or 'failed').strip() + '\n')
    sys.exit(1)

def query(sql):
    r = subprocess.run(as_user + ['psql', '-XAtq', '--dbname=' + db, '-c', sql],
                       capture_output=True, text=True)
    if r.returncode:
        fail(r.stderr)
    return r.stdout.strip()

if query('SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()') != user:
    fail('Database ' + db + ' is not this instance\'s')
if fmt == 'zip':
    modules = json.loads(query("SELECT coalesce(json_object_agg(name, latest_version), '{}') "
                               "FROM ir_module_module WHERE state = 'installed'") or '{}')
    pg = int(query('SHOW server_version_num'))
cmd = as_user + ['pg_dump', '--no-owner', '--dbname=' + db] + (['--format=custom'] if fmt == 'dump' else [])
p = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
first = p.stdout.read(1 << 16)
if not first:
    err = p.stderr.read().decode(errors='replace')
    p.wait()
    fail(err or 'pg_dump wrote nothing')

def finish_dump():
    err = p.stderr.read().decode(errors='replace')
    if p.wait():
        fail(err)

if fmt == 'dump':
    out.write(first)
    shutil.copyfileobj(p.stdout, out, 1 << 20)
    finish_dump()
    out.flush()
    sys.exit(0)

major = [int(n) for n in version.split('.')]
zf = zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, allowZip64=True)
with zf.open('dump.sql', 'w', force_zip64=True) as w:
    w.write(first)
    shutil.copyfileobj(p.stdout, w, 1 << 20)
finish_dump()
zf.writestr('manifest.json', json.dumps({
    'odoo_dump': '1', 'db_name': db, 'version': version,
    'version_info': major + [0, 'final', 0, ''], 'major_version': version,
    'pg_version': '%d.%d' % (pg // 10000, pg % 10000), 'modules': modules,
}, indent=4))
root = '/opt/zill/instances/' + iid + '/data/filestore/' + db
for path, dirs, files in os.walk(root):
    dirs.sort()
    for name in sorted(files):
        file = os.path.join(path, name)
        if os.path.isfile(file) and not os.path.islink(file):
            zf.write(file, 'filestore/' + os.path.relpath(file, root), compresslevel=1)
zf.close()
out.flush()
`;

/** The command that writes the backup to stdout. */
export function backupCommand(
  instanceId: string,
  database: string,
  odooVersion: string,
  format: BackupFormat,
): string[] {
  if (!INSTANCE_ID.test(instanceId)) throw new Error('Not an instance id');
  if (!DATABASE_NAME.test(database)) throw new Error('Not a database name');
  if (!ODOO_VERSION.test(odooVersion)) throw new Error('Not an Odoo version');
  return [
    'sudo',
    '-n',
    'python3',
    '-c',
    SCRIPT,
    instanceId,
    database,
    odooVersion,
    format,
  ];
}

/** The file name a download gets: <database>-<UTC time>.<zip|dump>. */
export function backupFileName(
  database: string,
  format: BackupFormat,
  now = new Date(),
): string {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
  return `${database}-${stamp}.${format}`;
}
