import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { Response } from 'express';
import { rm } from 'node:fs/promises';
import { Writable } from 'node:stream';
import { DataSource, type EntityManager } from 'typeorm';
import { ENGINE_QUEUE } from '../../engine/engine.module.js';
import {
  INSTANCE_DATABASE,
  type InstanceDatabaseJob,
} from '../../engine/jobs.js';
import { runError } from '../../engine/processors/run-error.js';
import { serverTarget } from '../../engine/ssh/server-target.js';
import { SshExec } from '../../engine/ssh/ssh-exec.js';
import { ActivityService } from '../activity/activity.service.js';
import { SecretBox } from '../secrets/secret-box.js';
import { Run, Server } from '../servers/entities.js';
import { conflict } from './conflict.js';
import { backupCommand, backupFileName } from './database-backup.js';
import { nameProblem, prefixOf } from './databases-store.js';
import type {
  AddedDatabaseDto,
  BackupFormat,
  DatabaseRunDto,
  DatabasesDto,
  InstanceDatabaseDto,
  NewDatabaseDto,
  RestoreDatabaseDto,
  UploadDatabaseDto,
} from './dto.js';
import {
  type DatabaseOperation,
  type DatabaseOptions,
  Instance,
  InstanceDatabase,
} from './entities.js';
import { newAdminPassword } from './rules.js';
import { lockReadyServer } from './server-ready.js';
import { refuseWhileStopped } from './stopped.js';
import { INSTANCE_ID, UpdatesService } from './updates.service.js';
import { instanceLink } from './views.js';

/** A file of an upload, as multer stored it. */
export interface UploadedFile {
  path: string;
  size: number;
}

const toDto = (row: InstanceDatabase): InstanceDatabaseDto => ({
  id: row.id,
  name: row.name,
  main: row.main,
  status: row.status,
  operation: row.operation,
  createdAt: row.createdAt,
});

const WHAT: Record<DatabaseOperation, string> = {
  create: 'adding (empty) queued',
  copy: 'adding (copy) queued',
  upload: 'adding (upload) queued',
  remove: 'removal queued',
  main: 'making it main queued',
  restore: 'restoring (upload) queued',
};

/** The files of an upload, as multer stored them. */
interface UploadedFiles {
  dump?: UploadedFile;
  filestore?: UploadedFile;
}

/** A download may take hours for a large database; it stops after 12. */
const BACKUP_TIMEOUT_MS = 12 * 60 * 60 * 1000;

/**
 * An instance's databases (Nayaka fork, server-layout.md, Databases): listed,
 * added empty, as a copy or from an upload, removed, made main, restored from
 * an upload, or downloaded as a backup. Each change is one instance_database
 * run, recorded as the instance's databasesRunId, so it counts as running on
 * the instance.
 */
@Injectable()
export class DatabasesService {
  constructor(
    @InjectQueue(ENGINE_QUEUE) private readonly jobs: Queue,
    private readonly dataSource: DataSource,
    private readonly updates: UpdatesService,
    private readonly secrets: SecretBox,
    private readonly activity: ActivityService,
    private readonly ssh: SshExec,
  ) {}

  async list(teamId: string, instanceId: string): Promise<DatabasesDto> {
    const instance = await this.updates.find(teamId, instanceId);
    const db = this.dataSource.manager;
    const rows = await db.find(InstanceDatabase, {
      where: { instanceId: instance.id },
      order: { main: 'DESC', createdAt: 'ASC', name: 'ASC' },
    });
    const run = instance.databasesRunId
      ? await db.findOneBy(Run, { id: instance.databasesRunId })
      : null;
    return {
      prefix: prefixOf(instance),
      databases: rows.map(toDto),
      run: run && {
        id: run.id,
        status: run.status,
        createdAt: run.createdAt,
        finishedAt: run.finishedAt,
        error: run.status === 'failed' ? runError(run.log) : null,
      },
    };
  }

  /** An empty database, or a copy of one of this or another instance's. */
  async add(
    teamId: string,
    instanceId: string,
    input: NewDatabaseDto,
    userId: string,
  ): Promise<AddedDatabaseDto> {
    if (input.mode === 'copy' && !input.copyFrom)
      throw new BadRequestException('copyFrom is required to copy a database');
    const adminPassword = input.mode === 'create' ? newAdminPassword() : null;
    const queued = await this.queueRun(
      teamId,
      instanceId,
      userId,
      async (manager, instance) => {
        const options: DatabaseOptions =
          input.mode === 'create'
            ? {
                language: input.language ?? instance.language,
                country: (input.country ?? instance.country).toUpperCase(),
                demo: input.demo ?? false,
              }
            : {
                ...(await this.copySource(manager, instance, input)),
                neutralize: input.neutralize ?? true,
              };
        return this.newRow(manager, instance, input.name, {
          operation: input.mode,
          options,
          adminPassword: adminPassword && this.secrets.encrypt(adminPassword),
        });
      },
    );
    return { database: queued.database, runId: queued.runId, adminPassword };
  }

  /**
   * A database restored from an upload. The files are the run's from here: it
   * deletes them when it ends. Refused before the run, they are deleted now.
   */
  upload(
    teamId: string,
    instanceId: string,
    input: UploadDatabaseDto,
    files: UploadedFiles,
    userId: string,
  ): Promise<AddedDatabaseDto> {
    return this.withUpload(files, async () => {
      const options = this.uploadOptions(input, files);
      const queued = await this.queueRun(
        teamId,
        instanceId,
        userId,
        (manager, instance) =>
          this.newRow(manager, instance, input.name, {
            operation: 'upload',
            options,
            adminPassword: null,
          }),
      );
      return {
        database: queued.database,
        runId: queued.runId,
        adminPassword: null,
      };
    });
  }

  /**
   * Replaces one of the instance's databases with an upload, the main one
   * included: the database it replaces is kept or dropped as a removal does.
   * The files are the run's, as for an upload.
   */
  restore(
    teamId: string,
    instanceId: string,
    databaseId: string,
    input: RestoreDatabaseDto,
    files: UploadedFiles,
    userId: string,
  ): Promise<DatabaseRunDto> {
    return this.withUpload(files, () => {
      const options: DatabaseOptions = {
        ...this.uploadOptions(input, files),
        keep: input.keep !== 'false',
      };
      return this.queueRun(
        teamId,
        instanceId,
        userId,
        async (manager, instance) => {
          const row = await this.ready(manager, instance, databaseId);
          row.operation = 'restore';
          row.options = options;
          row.status = 'restoring';
          return manager.save(row);
        },
      );
    });
  }

  /**
   * Streams a backup of one of the instance's ready databases to `out`, as
   * Odoo's database manager makes it, while the server makes it. Until its
   * first byte, a failure is a JSON answer; after it, the download is cut.
   */
  async backup(
    teamId: string,
    instanceId: string,
    databaseId: string,
    format: BackupFormat,
    out: Response,
  ): Promise<void> {
    const instance = await this.updates.find(teamId, instanceId);
    if (instance.status === 'removing')
      throw conflict('removing', 'This instance is being removed');
    const db = this.dataSource.manager;
    const row = await db.findOneBy(InstanceDatabase, {
      id: databaseId,
      instanceId: instance.id,
    });
    if (!row) throw new NotFoundException('Database not found');
    if (row.status !== 'ready')
      throw new ConflictException(`${row.name} is ${row.status}`);
    const server = await db.findOneByOrFail(Server, { id: instance.serverId });
    if (!server.hostKey)
      throw new ConflictException(
        "This instance's server has no trusted host key yet",
      );

    let started = false;
    const sink = new Writable({
      write(chunk: Buffer, _encoding, done) {
        if (!started) {
          started = true;
          out.writeHead(200, {
            'Content-Type':
              format === 'zip' ? 'application/zip' : 'application/octet-stream',
            'Content-Disposition': `attachment; filename="${backupFileName(row.name, format)}"`,
            'Cache-Control': 'no-store',
            'X-Accel-Buffering': 'no',
          });
        }
        if (out.write(chunk)) done();
        else out.once('drain', () => done());
      },
    });
    // Gone, the client takes the sink with it, and SshExec stops the command.
    sink.on('error', () => undefined);
    out.once('close', () => sink.destroy());
    let result: { exitCode: number | null; stderr: string };
    try {
      result = await this.ssh.stream(
        serverTarget(server, this.secrets),
        backupCommand(instance.id, row.name, instance.odooVersion, format),
        sink,
        { maxBytes: Number.MAX_SAFE_INTEGER, timeoutMs: BACKUP_TIMEOUT_MS },
      );
    } catch {
      result = { exitCode: null, stderr: 'Could not reach the server' };
    }
    if (result.exitCode === 0) {
      await new Promise<void>((resolve) => sink.end(resolve));
      out.end();
      return;
    }
    if (started) {
      out.destroy(); // the client sees an incomplete download
      return;
    }
    const why = result.stderr.trim().split('\n').at(-1) ?? '';
    throw new ServiceUnavailableException(
      `Could not back up ${row.name}${why ? `: ${why}` : ''}`,
    );
  }

  /** An upload's options, checked; its files are deleted if they are refused. */
  private uploadOptions(
    input: Pick<UploadDatabaseDto, 'format' | 'neutralize'>,
    files: UploadedFiles,
  ): DatabaseOptions {
    if (!files.dump)
      throw new BadRequestException('dump is required: the backup file');
    if (files.filestore && input.format !== 'pg_dump')
      throw new BadRequestException(
        'filestore goes only with a pg_dump archive: an Odoo backup holds its own',
      );
    return {
      format: input.format,
      neutralize: input.neutralize === 'true',
      uploadDump: files.dump.path,
      ...(files.filestore ? { uploadFilestore: files.filestore.path } : {}),
    };
  }

  /** Runs `queue`; if it throws, the upload's files go before the error does. */
  private async withUpload<T>(
    files: UploadedFiles,
    queue: () => Promise<T>,
  ): Promise<T> {
    try {
      return await queue();
    } catch (error) {
      await Promise.all(
        [files.dump, files.filestore]
          .filter((file) => file !== undefined)
          .map((file) => rm(file.path, { force: true })),
      );
      throw error;
    }
  }

  /** Makes it the instance's own database. */
  makeMain(
    teamId: string,
    instanceId: string,
    databaseId: string,
    userId: string,
  ): Promise<DatabaseRunDto> {
    return this.queueRun(
      teamId,
      instanceId,
      userId,
      async (manager, instance) => {
        const row = await this.ready(manager, instance, databaseId);
        if (row.main)
          throw new ConflictException(
            `${row.name} is the main database already`,
          );
        row.operation = 'main';
        row.options = {};
        return manager.save(row);
      },
    );
  }

  /** Removes it, kept or dropped. Never the main one. */
  remove(
    teamId: string,
    instanceId: string,
    databaseId: string,
    keep: boolean,
    userId: string,
  ): Promise<DatabaseRunDto> {
    return this.queueRun(
      teamId,
      instanceId,
      userId,
      async (manager, instance) => {
        const row = await this.ready(manager, instance, databaseId);
        if (row.main)
          throw new ConflictException(
            'The main database is never removed: make another one main first, or remove the instance',
          );
        row.operation = 'remove';
        row.options = { keep };
        row.status = 'removing';
        return manager.save(row);
      },
    );
  }

  /**
   * One database run: checks the instance can take it, lets `change` store
   * the database's row, then stores the run and queues its job.
   */
  private async queueRun(
    teamId: string,
    instanceId: string,
    userId: string,
    change: (
      manager: EntityManager,
      instance: Instance,
    ) => Promise<InstanceDatabase>,
  ): Promise<DatabaseRunDto> {
    const { instance, row, run } = await this.dataSource.transaction(
      async (manager) => {
        const instance = await this.updates.lock(manager, teamId, instanceId);
        if (instance.status === 'removing')
          throw conflict('removing', 'This instance is being removed');
        if (!instance.currentUpdateId)
          throw conflict(
            'no_database',
            'This instance has no database yet: change its databases once an update created it',
          );
        // The run restarts Odoo.
        refuseWhileStopped(instance);
        if (await this.updates.active(manager, instance))
          throw conflict(
            'busy',
            'Something is running on this instance: change its databases once that finishes',
          );
        await lockReadyServer(manager, instance.serverId);
        const row = await change(manager, instance);
        const run = await manager.save(
          manager.create(Run, {
            serverId: instance.serverId,
            playbook: 'instance_database',
            status: 'queued',
            createdBy: userId,
          }),
        );
        await manager.update(Instance, instance.id, {
          databasesRunId: run.id,
        });
        return { instance, row, run };
      },
    );
    const job: InstanceDatabaseJob = { databaseId: row.id, runId: run.id };
    try {
      await this.jobs.add(INSTANCE_DATABASE, job, {
        jobId: run.id,
        attempts: 1,
        removeOnComplete: 1000,
        removeOnFail: 5000,
      });
    } catch {
      // Without a job the run would wait forever, and keep the instance busy.
      await this.dataSource.manager.update(Run, run.id, {
        status: 'failed',
        log: 'Could not queue the job. Is Redis running?',
      });
      throw new ServiceUnavailableException(
        'Could not queue the job. Try again.',
      );
    }
    await this.activity.record({
      teamId,
      kind: 'databases.queued',
      message: `Database ${row.name} of ${instance.name}: ${WHAT[row.operation ?? 'main']}`,
      link: `${instanceLink(teamId, instance.id)}/databases`,
      instanceId: instance.id,
      relatedInstanceId:
        row.options.copyFromInstanceId &&
        row.options.copyFromInstanceId !== instance.id
          ? row.options.copyFromInstanceId
          : null,
      serverId: instance.serverId,
      actorId: userId,
    });
    await this.activity.changed(teamId, { kind: 'databases', id: instance.id });
    return { database: toDto(row), runId: run.id };
  }

  /** A new row, `creating`, named `<prefix>_<name>`. */
  private async newRow(
    manager: EntityManager,
    instance: Instance,
    suffix: string,
    fields: Pick<InstanceDatabase, 'operation' | 'options' | 'adminPassword'>,
  ): Promise<InstanceDatabase> {
    const name = `${prefixOf(instance)}_${suffix}`;
    const problem = nameProblem(name, instance.id);
    if (problem) throw new BadRequestException(problem);
    if (
      await manager.existsBy(InstanceDatabase, {
        instanceId: instance.id,
        name,
      })
    )
      throw new ConflictException(
        `This instance already has a database ${name}`,
      );
    return manager.save(
      manager.create(InstanceDatabase, {
        instanceId: instance.id,
        name,
        main: false,
        status: 'creating',
        ...fields,
      }),
    );
  }

  /** One of the instance's ready databases. */
  private async ready(
    manager: EntityManager,
    instance: Instance,
    databaseId: string,
  ): Promise<InstanceDatabase> {
    const row = await manager.findOneBy(InstanceDatabase, {
      id: databaseId,
      instanceId: instance.id,
    });
    if (!row) throw new NotFoundException('Database not found');
    if (row.status !== 'ready')
      throw new ConflictException(`${row.name} is ${row.status}`);
    return row;
  }

  /**
   * The database a copy reads: one of this instance's, or of another of the
   * team's on the same server at the same Odoo version.
   */
  private async copySource(
    manager: EntityManager,
    instance: Instance,
    input: NewDatabaseDto,
  ): Promise<Pick<DatabaseOptions, 'copyFromInstanceId' | 'copyFromDatabase'>> {
    const from = input.copyFrom as NonNullable<NewDatabaseDto['copyFrom']>;
    const source =
      from.instanceId === instance.id
        ? instance
        : INSTANCE_ID.test(from.instanceId)
          ? await manager.findOneBy(Instance, {
              id: from.instanceId,
              teamId: instance.teamId,
            })
          : null;
    if (!source)
      throw new NotFoundException('The instance to copy from was not found');
    if (source.serverId !== instance.serverId)
      throw new BadRequestException(
        'The instance to copy from must be on the same server',
      );
    if (source.odooVersion !== instance.odooVersion)
      throw new BadRequestException(
        `The instance to copy from runs Odoo ${source.odooVersion}, this one ${instance.odooVersion}`,
      );
    if (source.status === 'removing' || !source.currentUpdateId)
      throw new ConflictException(
        'The instance to copy from is being removed, or has no database yet',
      );
    const database = await manager.findOneBy(InstanceDatabase, {
      id: from.databaseId,
      instanceId: source.id,
    });
    if (!database || database.status !== 'ready')
      throw new NotFoundException('The database to copy was not found');
    return { copyFromInstanceId: source.id, copyFromDatabase: database.name };
  }
}
