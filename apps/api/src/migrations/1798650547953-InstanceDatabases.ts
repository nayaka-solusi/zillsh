import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Nayaka fork (server-layout.md, Databases): an instance's databases, its own
 * one main, each added, removed or made main from the Databases panel; the
 * prefix of the databases added, and the instance's latest run changing them;
 * and a repository of kind source, at most one
 * per instance. Every instance gets its own database as its main one,
 * zill_<id>, as upstream names it.
 *
 * Down forgets every database but the instances' own zill_<id> (none of them
 * on a server) and the prefix.
 */
export class InstanceDatabases1798650547953 implements MigrationInterface {
  name = 'InstanceDatabases1798650547953';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "instance_databases" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "instance_id" character varying(8) NOT NULL, "name" character varying(40) NOT NULL, "main" boolean NOT NULL DEFAULT false, "status" character varying(16) NOT NULL DEFAULT 'ready', "operation" character varying(16), "options" jsonb NOT NULL DEFAULT '{}', "admin_password" text, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_instance_databases_name" UNIQUE ("instance_id", "name"), CONSTRAINT "PK_ecae753c49c758ca5365c7b2368" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_instance_databases_main" ON "instance_databases" ("instance_id") WHERE main`,
    );
    await queryRunner.query(
      `ALTER TABLE "instances" ADD "databases_run_id" uuid, ADD "database_prefix" character varying(24)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_repositories_one_source" ON "repositories" ("instance_id") WHERE kind = 'source'`,
    );
    await queryRunner.query(
      `ALTER TABLE "instance_databases" ADD CONSTRAINT "FK_ea510bdfe0ebb41129bfdc15367" FOREIGN KEY ("instance_id") REFERENCES "instances"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    // Every instance's own database, as upstream names it.
    await queryRunner.query(
      `INSERT INTO "instance_databases" ("instance_id", "name", "main", "status", "created_at")
       SELECT "id", 'zill_' || "id", true, 'ready', "created_at" FROM "instances"`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "instance_databases" DROP CONSTRAINT "FK_ea510bdfe0ebb41129bfdc15367"`,
    );
    await queryRunner.query(`DROP INDEX "public"."UQ_repositories_one_source"`);
    await queryRunner.query(
      `ALTER TABLE "instances" DROP COLUMN "database_prefix", DROP COLUMN "databases_run_id"`,
    );
    await queryRunner.query(`DROP INDEX "public"."UQ_instance_databases_main"`);
    await queryRunner.query(`DROP TABLE "instance_databases"`);
  }
}
