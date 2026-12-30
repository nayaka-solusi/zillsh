import type { Metadata } from "next";
import { cookies } from "next/headers";
import { Suspense } from "react";
import { InstanceDatabases } from "@/components/instance-databases";
import { SectionSkeleton } from "@/components/kit/page-skeleton";
import { serverApi } from "@/lib/api/client";
import { getTeam } from "@/lib/current-user";
import { getInstance, getRunFailure } from "@/lib/instance";
import { canManageInstances } from "@/lib/roles";

export const metadata: Metadata = { title: "Instance databases" };

type Props = Pick<PageProps<"/teams/[teamId]/instances/[instanceId]/databases">, "params">;

export default function DatabasesPage({ params }: Props) {
  return (
    <Suspense fallback={<SectionSkeleton />}>
      <Databases params={params} />
    </Suspense>
  );
}

async function Databases({ params }: Props) {
  const { teamId, instanceId } = await params;
  const [team, instance, databases] = await Promise.all([
    getTeam(teamId),
    getInstance(teamId, instanceId),
    serverApi((await cookies()).toString()).GET("/teams/{teamId}/instances/{instanceId}/databases", {
      params: { path: { teamId, instanceId } },
    }),
  ]);
  if (!databases.data) throw new Error(`GET databases answered ${databases.response.status}`);
  const { run } = databases.data;
  // A failed database run's step comes from the end of its log, as an update's does.
  const failure = run?.status === "failed" ? await getRunFailure(teamId, instance.serverId, run.id) : null;

  return (
    <InstanceDatabases
      teamId={teamId}
      instance={{
        id: instance.id,
        name: instance.name,
        serverId: instance.serverId,
        serverName: instance.serverName,
        odooVersion: instance.odooVersion,
        removing: instance.status === "removing",
      }}
      prefix={databases.data.prefix}
      databases={databases.data.databases}
      run={run}
      failedStep={failure?.step ?? null}
      canChange={canManageInstances(team.role)}
    />
  );
}
