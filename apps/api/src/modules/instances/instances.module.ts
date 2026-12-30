import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { TypeOrmModule } from '@nestjs/typeorm';
import { loadConfig } from '../../config/config.js';
import { EngineModule } from '../../engine/engine.module.js';
import { ActivityModule } from '../activity/activity.module.js';
import { SecretsModule } from '../secrets/secrets.module.js';
import { TeamsModule } from '../teams/teams.module.js';
import { DatabasesController } from './databases.controller.js';
import { DatabasesService } from './databases.service.js';
import { DnsResolver } from './domain-check.js';
import { DomainsController } from './domains.controller.js';
import { DomainsService } from './domains.service.js';
import {
  Domain,
  Instance,
  InstanceDatabase,
  Repository,
  SettingsVersion,
  Update,
} from './entities.js';
import { InstancesController } from './instances.controller.js';
import { InstancesService } from './instances.service.js';
import { RepositoriesService } from './repositories.service.js';
import { SettingsController } from './settings.controller.js';
import { SettingsService } from './settings.service.js';
import { UpdatesService } from './updates.service.js';
import { WebhooksController } from './webhooks.controller.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Instance,
      Repository,
      Update,
      SettingsVersion,
      Domain,
      InstanceDatabase,
    ]),
    // Database uploads (Nayaka fork) go to disk, never to memory.
    MulterModule.registerAsync({
      useFactory: () => {
        const { uploadDir, uploadMaxBytes } = loadConfig();
        return {
          dest: uploadDir,
          limits: { fileSize: uploadMaxBytes, files: 2, fields: 10 },
        };
      },
    }),
    TeamsModule,
    EngineModule,
    SecretsModule,
    ActivityModule,
  ],
  controllers: [
    InstancesController,
    SettingsController,
    DomainsController,
    DatabasesController,
    WebhooksController,
  ],
  providers: [
    InstancesService,
    RepositoriesService,
    UpdatesService,
    SettingsService,
    DomainsService,
    DatabasesService,
    DnsResolver,
  ],
})
export class InstancesModule {}
