import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { components } from "@/lib/api/schema";
import { OdooSources, outcomeOf } from "./odoo-sources";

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
      lastRun: {
        id: "r9",
        status: "success",
        previousCommit: "6bd914b8c356fac8e4f389739beafcf935cec390",
        commit: "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432",
        restarted: [],
        finishedAt: "2026-12-31T01:49:38Z",
      },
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

test("says how the latest update went: updated, already latest, failed", () => {
  render(<OdooSources teamId="t1" serverId="s1" initial={sources} canManage />);
  expect(screen.getByRole("status").textContent).toMatch(/^Updated 6bd914b8 → 9f8e7d6c \(/);

  const run = sources.sources[0].lastRun!;
  const same = "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432";
  expect(outcomeOf({ ...run, previousCommit: same })).toMatch(/^Already at the branch's latest commit/);
  expect(outcomeOf({ ...run, restarted: ["k3x9m2pa"] })).toMatch(/restarted 1 instance/);
  expect(outcomeOf({ ...run, status: "failed", previousCommit: null, commit: null })).toBe(
    "The last update failed. Its log says why.",
  );
});

test("while an update runs, the button waits and the panel reads again until it ends", async () => {
  vi.useFakeTimers();
  const running: Sources = {
    ...sources,
    sources: [{ ...sources.sources[0], lastRun: { ...sources.sources[0].lastRun!, status: "running", previousCommit: null, commit: null, finishedAt: null } }],
  };
  get.mockResolvedValue({ data: sources });
  render(<OdooSources teamId="t1" serverId="s1" initial={running} canManage />);
  const button = screen.getByRole("button", { name: "Updating…" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);

  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(get).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Update source" })).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(6000));
  expect(get).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
});
