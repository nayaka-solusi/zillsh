import { afterEach, expect, test, vi } from "vitest";
import { uploadForm } from "./upload";

type FakeEvent = { loaded: number; total: number };

class FakeXhr {
  static last: FakeXhr;
  opened: [string, string] | undefined;
  headers: Record<string, string> = {};
  status = 0;
  responseText = "";
  withCredentials = false;
  upload: { onprogress?: (event: FakeEvent) => void } = {};
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;

  constructor() {
    FakeXhr.last = this;
  }
  open(method: string, url: string) {
    this.opened = [method, url];
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send() {}
  abort() {
    this.onabort?.();
  }
}

afterEach(() => vi.unstubAllGlobals());

test("posts with the upload header, reports progress, and resolves with the 201 body", async () => {
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  const progress: [number, number][] = [];
  const { outcome } = uploadForm<{ runId: string }>("/api/upload", new FormData(), { "x-zill-upload": "1" }, (sent, total) =>
    progress.push([sent, total]),
  );
  const xhr = FakeXhr.last;
  expect(xhr.opened).toEqual(["POST", "/api/upload"]);
  expect(xhr.headers).toEqual({ "x-zill-upload": "1" });
  xhr.upload.onprogress?.({ loaded: 5, total: 10 });
  xhr.status = 201;
  xhr.responseText = JSON.stringify({ runId: "run-1" });
  xhr.onload?.();
  await expect(outcome).resolves.toEqual({ status: "done", data: { runId: "run-1" } });
  expect(progress).toEqual([[5, 10]]);
});

test("resolves with the API's message on a refused upload", async () => {
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  const { outcome } = uploadForm("/api/upload", new FormData(), { "x-zill-upload": "1" }, () => {});
  const xhr = FakeXhr.last;
  xhr.status = 409;
  xhr.responseText = JSON.stringify({ code: "busy", message: "Another run is active." });
  xhr.onload?.();
  await expect(outcome).resolves.toEqual({ status: "failed", message: "Another run is active." });
});

test("cancelling aborts the request and resolves as cancelled, not failed", async () => {
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  const { outcome, cancel } = uploadForm("/api/upload", new FormData(), { "x-zill-upload": "1" }, () => {});
  FakeXhr.last.onabort?.();
  cancel();
  await expect(outcome).resolves.toEqual({ status: "cancelled" });
});

test("a network failure says the dashboard cannot be reached", async () => {
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  const { outcome } = uploadForm("/api/upload", new FormData(), { "x-zill-upload": "1" }, () => {});
  FakeXhr.last.onerror?.();
  await expect(outcome).resolves.toEqual({ status: "failed", message: "The dashboard cannot be reached. Try again." });
});

test("a 202, as a restore answers, is done too", async () => {
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  const { outcome } = uploadForm<{ runId: string }>("/api/restore", new FormData(), { "x-zill-upload": "1" }, () => {});
  const xhr = FakeXhr.last;
  xhr.status = 202;
  xhr.responseText = JSON.stringify({ runId: "run-2" });
  xhr.onload?.();
  await expect(outcome).resolves.toEqual({ status: "done", data: { runId: "run-2" } });
});
