import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Nayaka fork: each database's upgrade, on its update. */
export class DatabaseUpgrades1798730000000 implements MigrationInterface {
  name = 'DatabaseUpgrades1798730000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "updates" ADD "database_upgrades" jsonb NOT NULL DEFAULT '[]'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "updates" DROP COLUMN "database_upgrades"`,
    );
  }
}
