import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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

function panel(databases: Database[]) {
  render(
    <InstanceDatabases teamId="t1" instance={instance} prefix="shop" databases={databases} run={null} failedStep={null} canChange />,
  );
}

async function menuOf(name: string) {
  await act(async () => fireEvent.click(screen.getByRole("button", { name: `Actions for ${name}` })));
  return screen.getAllByRole("menuitem").map((item) => item.textContent);
}

test("the main database downloads, duplicates and restores, but is never made main or removed", async () => {
  panel([database("d1", "shop_main", { main: true })]);
  expect(await menuOf("shop_main")).toEqual(["Download backup (.zip)", "Download PostgreSQL dump", "Duplicate…", "Restore…"]);
});

test("another ready database can also be made main and removed; one being restored has no menu", async () => {
  panel([
    database("d1", "shop_main", { main: true }),
    database("d2", "shop_test"),
    database("d3", "shop_uat", { status: "restoring" }),
  ]);
  expect(screen.getByText("Restoring")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Actions for shop_uat" })).toBeNull();
  expect(await menuOf("shop_test")).toEqual([
    "Download backup (.zip)",
    "Download PostgreSQL dump",
    "Duplicate…",
    "Restore…",
    "Make main",
    "Remove",
  ]);
});

test("a download fetches the database's backup in the chosen format, leaving the page", async () => {
  const clicked: string[] = [];
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push(`${this.getAttribute("href")} download=${this.hasAttribute("download")}`);
  });
  panel([database("d1", "shop_main", { main: true })]);
  await menuOf("shop_main");
  await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Download PostgreSQL dump" })));
  expect(clicked).toEqual(["/api/teams/t1/instances/k3x9m2pa/databases/d1/backup?format=dump download=true"]);
  click.mockRestore();
});
