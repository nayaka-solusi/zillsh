import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { components } from "@/lib/api/schema";
import { OdooSources } from "./odoo-sources";

type Sources = components["schemas"]["OdooSourcesDto"];

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ api: { GET: get, POST: post } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const sources: Sources = {
  reachable: true,
  sources: [
    {
      version: "18.0",
      commit: "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432",
      committedAt: "2026-12-10T08:30:00Z",
      message: "[FIX] base: fix the thing",
      instances: 3,
      runId: "r9",
    },
  ],
};

test("shows each version's commit and instance count", () => {
  render(<OdooSources teamId="t1" serverId="s1" initial={sources} canManage />);

  expect(screen.getByText("Odoo 18.0")).toBeTruthy();
  expect(screen.getByText("9f8e7d6c")).toBeTruthy();
  expect(screen.getByText("3 instances")).toBeTruthy();
  expect(screen.queryByText(/cannot reach this server/)).toBeNull();
});

test("says so when the server cannot be reached", () => {
  render(<OdooSources teamId="t1" serverId="s1" initial={{ ...sources, reachable: false }} canManage />);

  expect(screen.getByText(/cannot reach this server/)).toBeTruthy();
});

test("updating a source leaves the instances running unless asked to restart them", async () => {
  post.mockResolvedValue({ data: {}, response: new Response(null, { status: 202 }) });
  render(<OdooSources teamId="t1" serverId="s1" initial={sources} canManage />);

  fireEvent.click(screen.getByRole("button", { name: "Update source" }));

  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  expect(post).toHaveBeenCalledWith(
    "/teams/{teamId}/servers/{serverId}/odoo-sources/{version}/update",
    expect.objectContaining({
      params: { path: { teamId: "t1", serverId: "s1", version: "18.0" } },
      body: { restart: false },
    }),
  );
});

test("members see the sources but cannot update them", () => {
  render(<OdooSources teamId="t1" serverId="s1" initial={sources} canManage={false} />);

  expect(screen.getByText("Odoo 18.0")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Update source" })).toBeNull();
});
