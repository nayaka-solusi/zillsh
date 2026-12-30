import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { components } from "@/lib/api/schema";
import { InstanceDatabases } from "./instance-databases";

type Database = components["schemas"]["InstanceDatabaseDto"];

const { get, post, patch, del } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({ api: { GET: get, POST: post, PATCH: patch, DELETE: del } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const database = (id: string, name: string, fields: Partial<Database> = {}): Database => ({
  id,
  name,
  main: false,
  status: "ready",
  operation: null,
  createdAt: "2026-12-12T09:00:00Z",
  ...fields,
});

const instance = {
  id: "k3x9m2pa",
  name: "shop",
  serverId: "s1",
  serverName: "odoo-1",
  odooVersion: "18.0",
  removing: false,
};

test("lists the main database first, with each database's status in words", () => {
  const databases = [
    database("d2", "shop_test", { status: "creating" }),
    database("d1", "shop_main", { main: true }),
  ];
  render(
    <InstanceDatabases
      teamId="t1"
      instance={instance}
      prefix="shop"
      databases={databases}
      run={null}
      failedStep={null}
      canChange
    />,
  );

  const names = screen.getAllByText(/^shop_/).map((node) => node.textContent);
  expect(names).toEqual(["shop_main", "shop_test"]);
  expect(screen.getByText("Creating")).toBeTruthy();
  expect(screen.getByText("Ready")).toBeTruthy();
});

test("members see the databases but cannot add one", () => {
  render(
    <InstanceDatabases
      teamId="t1"
      instance={instance}
      prefix="shop"
      databases={[database("d1", "shop_main", { main: true })]}
      run={null}
      failedStep={null}
      canChange={false}
    />,
  );

  expect(screen.getByText("shop_main")).toBeTruthy();
  expect(within(document.body).queryByRole("button", { name: "Add database" })).toBeNull();
});
