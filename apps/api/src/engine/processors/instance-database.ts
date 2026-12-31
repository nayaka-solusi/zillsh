import { Injectable } from '@nestjs/common';
import { rm } from 'node:fs/promises';
import { DataSource } from 'typeorm';
import { ActivityService } from '../../modules/activity/activity.service.js';
import { databaseNames } from '../../modules/instances/databases-store.js';
import {
  Instance,
  InstanceDatabase,
  Repository,
} from '../../modules/instances/entities.js';
import { instanceLink } from '../../modules/instances/views.js';
import { AlertsService } from '../../modules/monitoring/alerts.service.js';
import { SecretBox } from '../../modules/secrets/secret-box.js';
import { Server } from '../../modules/servers/entities.js';
import { Team } from '../../modules/teams/entities.js';
import type { InstanceDatabaseJob, ServerOdooSourceJob } from '../jobs.js';
import { InstanceConfigure } from './instance-configure.js';
import { PlaybookRuns } from './playbook-runs.js';

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/**
 * instance.database (Nayaka fork): adds, removes, makes main or restores from
 * an upload one of an instance's databases with instance_database, which
 * starts from instance_configure's variables and restarts Odoo with the new
 * list. On success the row becomes ready, goes, or becomes main; on failure an
 * added row goes, and a removed or restored one is ready again. An upload's
 * files are deleted either way; a create's admin password is cleared.
 */
@Injectable()
export class InstanceDatabaseRun {
  constructor(
    private readonly dataSource: DataSource,
    private readonly runs: PlaybookRuns,
    private readonly configure: InstanceConfigure,
    private readonly secrets: SecretBox,
    private readonly alerts: AlertsService,
    private readonly activity: ActivityService,
  ) {}

  async run({ databaseId, runId }: InstanceDatabaseJob): Promise<void> {
    const db = this.dataSource.manager;
    const row = await db.findOne(InstanceDatabase, {
      where: { id: databaseId },
      select: {
        id: true,
        instanceId: true,
        name: true,
        main: true,
        status: true,
        operation: true,
        options: true,
        adminPassword: true,
        createdAt: true,
      },
    });
    try {
      const claimed = await this.runs.claim(runId);
      if (!claimed) return;
      const instance =
        row &&
        (await db.findOneBy(Instance, {
          id: row.instanceId,
          databasesRunId: runId,
        }));
      const server =
        instance && (await db.findOneBy(Server, { id: instance.serverId }));
      const team =
        instance && (await db.findOneBy(Team, { id: instance.teamId }));
      if (!row || !instance || !server || !team) {
        await this.skip(runId, 'the instance or its server is gone.');
        if (row) await this.failed(row);
        return;
      }
      if (instance.status === 'removing' || instance.status === 'stopped') {
        await this.skip(
          runId,
          `the instance is ${instance.status}, so its databases did not change.`,
        );
        await this.failed(row);
        return this.ended(instance, row, false, null, claimed.actorId);
      }

      const operation = row.operation ?? 'create';
      const { options } = row;
      const databases = await databaseNames(
        db,
        instance.id,
        operation === 'remove'
          ? { remove: row.name }
          : operation === 'main'
            ? { main: row.name }
            : operation === 'restore'
              ? {} // where it is: a restore keeps its place
              : { add: row.name },
      );
      const base = await this.configure.currentVars(instance, team);
      const outcome = await this.runs.execute(
        runId,
        server,
        'instance_database',
        () => ({
          ...base,
          zill_databases: databases,
          zill_database_action: operation,
          zill_database_name: row.name,
          zill_tls_email: team.tlsEmail ?? '',
          ...(operation === 'create' && {
            zill_language: options.language ?? instance.language,
            zill_country: options.country ?? instance.country,
            zill_demo: options.demo ?? false,
            // Encrypted on the row until this run ends; only ever in vars.json.
            zill_admin_password: this.secrets.decrypt(
              row.adminPassword as string,
            ),
          }),
          ...(operation === 'copy' && {
            zill_copy_from: options.copyFromInstanceId,
            zill_copy_from_database: options.copyFromDatabase,
            zill_neutralize: options.neutralize ?? true,
          }),
          ...((operation === 'upload' || operation === 'restore') && {
            zill_upload_format: options.format,
            zill_upload_dump: options.uploadDump,
            zill_upload_filestore: options.uploadFilestore ?? '',
            zill_neutralize: options.neutralize ?? false,
          }),
          ...((operation === 'remove' || operation === 'restore') && {
            zill_keep_database: options.keep ?? true,
          }),
        }),
      );
      await this.runs.finish(runId, outcome);
      if (!outcome.ok) {
        await this.failed(row);
        await this.alerts.runFailed(runId, {
          id: instance.id,
          name: instance.name,
        });
        return this.ended(instance, row, false, null, claimed.actorId);
      }

      await this.dataSource.transaction(async (manager) => {
        if (operation === 'remove')
          await manager.delete(InstanceDatabase, row.id);
        else if (operation === 'main') {
          // The old main first: one main per instance, checked per statement.
          await manager.update(
            InstanceDatabase,
            { instanceId: instance.id, main: true },
            { main: false },
          );
          await manager.update(InstanceDatabase, row.id, { main: true });
        } else
          await manager.update(InstanceDatabase, row.id, {
            status: 'ready',
            adminPassword: null,
          });
      });
      const managed = outcome.result?.odoo_conf_managed;
      if (typeof managed === 'string')
        await db.update(Instance, instance.id, { managedConf: managed });
      return this.ended(
        instance,
        row,
        true,
        operation === 'remove' || operation === 'restore'
          ? outcome.result
          : null,
        claimed.actorId,
      );
    } finally {
      // An upload's files never outlive its run.
      if (row)
        await Promise.all(
          [row.options.uploadDump, row.options.uploadFilestore]
            .filter((path) => path !== undefined)
            .map((path) => rm(path, { force: true })),
        );
    }
  }

  private async skip(runId: string, reason: string) {
    await this.dataSource.query(
      'UPDATE runs SET log = log || $2 WHERE id = $1',
      [runId, `Zillsh: ${reason}\n`],
    );
    await this.runs.finish(runId, { ok: false, unreachable: false });
  }

  /**
   * An added row goes; a removed or restored one is ready again; a main one
   * stays as it was.
   */
  private async failed(row: InstanceDatabase) {
    if (row.status === 'creating')
      await this.dataSource.manager.delete(InstanceDatabase, row.id);
    else if (row.status === 'removing' || row.status === 'restoring')
      await this.dataSource.manager.update(InstanceDatabase, row.id, {
        status: 'ready',
      });
  }

  private async ended(
    instance: Instance,
    row: InstanceDatabase,
    ok: boolean,
    removed: Record<string, unknown> | null | undefined,
    actorId: string | null,
  ) {
    const { teamId } = instance;
    const operation = row.operation ?? 'create';
    const kept = text(removed?.database_kept);
    const message = ok
      ? operation === 'remove'
        ? `Database ${row.name} removed from ${instance.name}${kept ? `; kept as ${kept}, owned by postgres` : ''}`
        : operation === 'restore'
          ? `Database ${row.name} of ${instance.name} restored from an upload${kept ? `; the one it replaced is kept as ${kept}, owned by postgres` : ''}`
          : operation === 'main'
            ? `Database ${row.name} is now the main database of ${instance.name}`
            : `Database ${row.name} added to ${instance.name}`
      : operation === 'remove'
        ? `Removing database ${row.name} from ${instance.name} failed`
        : operation === 'restore'
          ? `Restoring database ${row.name} of ${instance.name} failed; it is as it was`
          : operation === 'main'
            ? `Making ${row.name} the main database of ${instance.name} failed`
            : `Adding database ${row.name} to ${instance.name} failed`;
    await this.activity.changed(teamId, { kind: 'databases', id: instance.id });
    await this.activity.changed(teamId, { kind: 'instance', id: instance.id });
    await this.activity.record({
      teamId,
      kind: ok ? 'databases.applied' : 'databases.failed',
      message,
      link: `${instanceLink(teamId, instance.id)}/databases`,
      instanceId: instance.id,
      serverId: instance.serverId,
      actorId,
    });
  }
}

/**
 * server.odoo_source (Nayaka fork): brings a server's shared Odoo source of
 * one version to its branch's head with server_odoo_source. With `restart`,
 * the playbook restarts the running instances of that version that run it,
 * when the commit changed.
 */
@Injectable()
export class ServerOdooSource {
  constructor(
    private readonly dataSource: DataSource,
    private readonly runs: PlaybookRuns,
    private readonly alerts: AlertsService,
    private readonly activity: ActivityService,
  ) {}

  async run({
    serverId,
    version,
    runId,
    restart,
  }: ServerOdooSourceJob): Promise<void> {
    const claimed = await this.runs.claim(runId);
    if (!claimed) return;
    const db = this.dataSource.manager;
    const server = await db.findOneBy(Server, { id: serverId });
    if (!server) {
      await this.runs.finish(runId, { ok: false, unreachable: false });
      return;
    }
    // The running instances of that version without a source of their own.
    const instances = restart
      ? (
          (await this.dataSource.query(
            `SELECT i.id FROM instances i
             WHERE i.server_id = $1 AND i.odoo_version = $2
               AND i.status IN ('running', 'failed') AND i.current_update_id IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM repositories r
                               WHERE r.instance_id = i.id AND r.kind = $3)`,
            [serverId, version, 'source' satisfies Repository['kind']],
          )) as { id: string }[]
        ).map((i) => i.id)
      : [];
    const outcome = await this.runs.execute(
      runId,
      server,
      'server_odoo_source',
      () => ({
        zill_odoo_version: version,
        zill_restart_instances: instances,
      }),
    );
    await this.runs.finish(runId, outcome);
    // The version stays on the run, failed or not: the page finds its latest run by it.
    await this.dataSource.query(
      `UPDATE runs SET result = coalesce(result, '{}'::jsonb) || jsonb_build_object('odoo_version', $2::text) WHERE id = $1`,
      [runId, version],
    );
    const result = outcome.result ?? {};
    const commit = text(result.commit).slice(0, 7);
    const previous = text(result.previous_commit).slice(0, 7);
    const restarted = Array.isArray(result.restarted)
      ? result.restarted.length
      : 0;
    if (!outcome.ok) await this.alerts.runFailed(runId);
    await this.activity.changed(server.teamId, {
      kind: 'server',
      id: server.id,
    });
    await this.activity.record({
      teamId: server.teamId,
      kind: outcome.ok ? 'server.source_updated' : 'server.source_failed',
      message: outcome.ok
        ? commit === previous
          ? `Odoo ${version} source of ${server.name} is up to date at ${commit}`
          : `Odoo ${version} source of ${server.name} updated to ${commit} (${text(result.message)})${restarted ? `, ${restarted} instance(s) restarted` : ''}`
        : `Updating the Odoo ${version} source of ${server.name} failed`,
      link: `/teams/${server.teamId}/servers/${server.id}`,
      serverId: server.id,
      actorId: claimed.actorId,
    });
  }
}
