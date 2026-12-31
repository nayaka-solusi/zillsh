import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiProduces,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { Upload, UPLOAD_HEADER } from '../auth/guards.js';
import type { Membership } from '../teams/entities.js';
import {
  CurrentMembership,
  TeamGuard,
  TeamRoles,
} from '../teams/team.guard.js';
import { DatabasesService, type UploadedFile } from './databases.service.js';
import {
  AddedDatabaseDto,
  DatabaseBackupQuery,
  DatabaseRunDto,
  DatabasesDto,
  InstanceConflictDto,
  NewDatabaseDto,
  RemoveDatabaseQuery,
  RestoreDatabaseDto,
  UploadDatabaseDto,
} from './dto.js';
import { rolesFor } from './permissions.js';
import { RemoveUploadsOnError } from './upload-cleanup.js';

const BUSY =
  "code busy: something runs on the instance. no_database: no update has created its database yet. stopped: it is stopped, start it first. removing: it is being removed. server_not_ready: its server is new. Without code: the name is taken, or the database isn't ready";

/**
 * An instance's databases (Nayaka fork, server-layout.md, Databases): the
 * main one and those served beside it, each added, removed, made main or
 * restored by an instance_database run that restarts Odoo, and downloaded as
 * Odoo's database manager backs them up.
 */
@ApiTags('instances')
@ApiCookieAuth()
@ApiNotFoundResponse({
  description: "Not in your team, or not one of this instance's databases",
})
@ApiParam({ name: 'teamId', type: String, format: 'uuid' })
@ApiParam({ name: 'instanceId', type: String, example: 'k3x9m2pa' })
@Controller('teams/:teamId/instances/:instanceId/databases')
@UseGuards(TeamGuard)
export class DatabasesController {
  constructor(private readonly databases: DatabasesService) {}

  @Get()
  @ApiOkResponse({
    type: DatabasesDto,
    description:
      "The databases, main first, the prefix of new ones, and the instance's latest databases run. Every role",
  })
  list(
    @CurrentMembership() me: Membership,
    @Param('instanceId') instanceId: string,
  ): Promise<DatabasesDto> {
    return this.databases.list(me.teamId, instanceId);
  }

  @Post()
  @TeamRoles(...rolesFor('change'))
  @ApiCreatedResponse({
    type: AddedDatabaseDto,
    description:
      'Stored as creating, with the queued instance_database run that adds it, then restarts Odoo serving it. adminPassword with create, shown only here',
  })
  @ApiBadRequestResponse({
    description:
      'A field breaks a rule, the full name is not one Zillsh can use, or the instance to copy from is on another server or Odoo version',
  })
  @ApiConflictResponse({ type: InstanceConflictDto, description: BUSY })
  @ApiForbiddenResponse({ description: 'Developers' })
  add(
    @CurrentMembership() me: Membership,
    @Param('instanceId') instanceId: string,
    @Body() body: NewDatabaseDto,
  ): Promise<AddedDatabaseDto> {
    return this.databases.add(me.teamId, instanceId, body, me.userId);
  }

  @Post('upload')
  @Upload()
  @TeamRoles(...rolesFor('change'))
  @UseInterceptors(
    FileFieldsInterceptor([
      { name: 'dump', maxCount: 1 },
      { name: 'filestore', maxCount: 1 },
    ]),
    RemoveUploadsOnError,
  )
  @ApiConsumes('multipart/form-data')
  @ApiHeader({
    name: UPLOAD_HEADER,
    required: true,
    description: 'Must be 1: a form another site posts cannot set it',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['name', 'format', 'dump'],
      properties: {
        name: { type: 'string', example: 'restored' },
        format: { type: 'string', enum: ['odoo_zip', 'pg_dump'] },
        neutralize: { type: 'string', enum: ['true', 'false'] },
        dump: { type: 'string', format: 'binary' },
        filestore: { type: 'string', format: 'binary' },
      },
    },
    description:
      'The fields of UploadDatabaseDto, and the files: dump (the Odoo backup .zip, or the pg_dump archive), filestore (only with pg_dump: a .tar.gz of its filestore). At most ZILL_UPLOAD_MAX_MB each',
  })
  @ApiCreatedResponse({
    type: AddedDatabaseDto,
    description:
      'Stored as creating, with the queued instance_database run that restores it, then restarts Odoo serving it. The run deletes the files',
  })
  @ApiBadRequestResponse({
    description: 'A field breaks a rule, or dump is missing',
  })
  @ApiConflictResponse({ type: InstanceConflictDto, description: BUSY })
  @ApiForbiddenResponse({ description: 'Developers' })
  upload(
    @CurrentMembership() me: Membership,
    @Param('instanceId') instanceId: string,
    @Body() body: UploadDatabaseDto,
    @UploadedFiles()
    files: { dump?: UploadedFile[]; filestore?: UploadedFile[] } = {},
  ): Promise<AddedDatabaseDto> {
    return this.databases.upload(
      me.teamId,
      instanceId,
      body,
      { dump: files.dump?.[0], filestore: files.filestore?.[0] },
      me.userId,
    );
  }

  @Get(':databaseId/backup')
  @TeamRoles(...rolesFor('change'))
  @ApiProduces('application/zip', 'application/octet-stream')
  @ApiOkResponse({
    description:
      'The backup, streamed from the server while it is made (Content-Disposition: attachment; filename="<database>-<UTC time>.<zip|dump>"). A failure after the first byte cuts the download',
  })
  @ApiConflictResponse({
    type: InstanceConflictDto,
    description:
      'code removing: the instance is being removed. Without code: the database is not ready, or the server has no trusted host key yet',
  })
  @ApiServiceUnavailableResponse({
    description: 'The server could not back it up; the message says why',
  })
  @ApiForbiddenResponse({ description: 'Developers' })
  backup(
    @CurrentMembership() me: Membership,
    @Param('instanceId') instanceId: string,
    @Param('databaseId', ParseUUIDPipe) databaseId: string,
    @Query() query: DatabaseBackupQuery,
    @Res() res: Response,
  ): Promise<void> {
    return this.databases.backup(
      me.teamId,
      instanceId,
      databaseId,
      query.format ?? 'zip',
      res,
    );
  }

  @Post(':databaseId/restore')
  @HttpCode(202)
  @Upload()
  @TeamRoles(...rolesFor('change'))
  @UseInterceptors(
    FileFieldsInterceptor([
      { name: 'dump', maxCount: 1 },
      { name: 'filestore', maxCount: 1 },
    ]),
    RemoveUploadsOnError,
  )
  @ApiConsumes('multipart/form-data')
  @ApiHeader({
    name: UPLOAD_HEADER,
    required: true,
    description: 'Must be 1: a form another site posts cannot set it',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['format', 'dump'],
      properties: {
        format: { type: 'string', enum: ['odoo_zip', 'pg_dump'] },
        neutralize: { type: 'string', enum: ['true', 'false'] },
        keep: { type: 'string', enum: ['true', 'false'] },
        dump: { type: 'string', format: 'binary' },
        filestore: { type: 'string', format: 'binary' },
      },
    },
    description:
      'The fields of RestoreDatabaseDto, and the files as for an upload. At most ZILL_UPLOAD_MAX_MB each',
  })
  @ApiAcceptedResponse({
    type: DatabaseRunDto,
    description:
      'Being restored by the queued instance_database run: the upload is restored beside it, then Odoo stops, the database it replaces is kept or dropped, the restored one takes its name, and Odoo starts. If the restore fails, the database is as it was. The run deletes the files',
  })
  @ApiBadRequestResponse({
    description: 'A field breaks a rule, or dump is missing',
  })
  @ApiConflictResponse({ type: InstanceConflictDto, description: BUSY })
  @ApiForbiddenResponse({ description: 'Developers' })
  restore(
    @CurrentMembership() me: Membership,
    @Param('instanceId') instanceId: string,
    @Param('databaseId', ParseUUIDPipe) databaseId: string,
    @Body() body: RestoreDatabaseDto,
    @UploadedFiles()
    files: { dump?: UploadedFile[]; filestore?: UploadedFile[] } = {},
  ): Promise<DatabaseRunDto> {
    return this.databases.restore(
      me.teamId,
      instanceId,
      databaseId,
      body,
      { dump: files.dump?.[0], filestore: files.filestore?.[0] },
      me.userId,
    );
  }

  @Post(':databaseId/main')
  @HttpCode(202)
  @TeamRoles(...rolesFor('change'))
  @ApiAcceptedResponse({
    type: DatabaseRunDto,
    description:
      "The queued instance_database run that makes it the instance's own database and restarts Odoo",
  })
  @ApiConflictResponse({ type: InstanceConflictDto, description: BUSY })
  @ApiForbiddenResponse({ description: 'Developers' })
  makeMain(
    @CurrentMembership() me: Membership,
    @Param('instanceId') instanceId: string,
    @Param('databaseId', ParseUUIDPipe) databaseId: string,
  ): Promise<DatabaseRunDto> {
    return this.databases.makeMain(
      me.teamId,
      instanceId,
      databaseId,
      me.userId,
    );
  }

  @Delete(':databaseId')
  @HttpCode(202)
  @TeamRoles(...rolesFor('change'))
  @ApiAcceptedResponse({
    type: DatabaseRunDto,
    description:
      'Being removed by the queued instance_database run: Odoo restarts without it, then it is kept or dropped. Never the main one',
  })
  @ApiConflictResponse({
    type: InstanceConflictDto,
    description: `${BUSY}. Without code: it is the main database`,
  })
  @ApiForbiddenResponse({ description: 'Developers' })
  remove(
    @CurrentMembership() me: Membership,
    @Param('instanceId') instanceId: string,
    @Param('databaseId', ParseUUIDPipe) databaseId: string,
    @Query() query: RemoveDatabaseQuery,
  ): Promise<DatabaseRunDto> {
    return this.databases.remove(
      me.teamId,
      instanceId,
      databaseId,
      query.keep !== 'false',
      me.userId,
    );
  }
}
