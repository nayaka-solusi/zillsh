import { apiErrorMessage } from "./error-message";

export type UploadOutcome<T> =
  | { status: "done"; data: T }
  | { status: "failed"; message: string }
  | { status: "cancelled" };

/**
 * Posts a multipart form with XMLHttpRequest, the one browser API that reports
 * how many bytes have been sent (fetch cannot). Same origin and cookies as the
 * generated client, which posts to the dashboard's own /api. `onProgress` gets
 * the bytes sent so far and the total; `cancel` aborts the request.
 */
export function uploadForm<T>(
  url: string,
  body: FormData,
  headers: Record<string, string>,
  onProgress: (sent: number, total: number) => void,
): { outcome: Promise<UploadOutcome<T>>; cancel: () => void } {
  const xhr = new XMLHttpRequest();
  let cancelled = false;
  const { promise: outcome, resolve } = Promise.withResolvers<UploadOutcome<T>>();
  xhr.open("POST", url);
  xhr.withCredentials = true;
  for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
  xhr.upload.onprogress = (event) => onProgress(event.loaded, event.total);
  xhr.onerror = () => resolve({ status: "failed", message: "The dashboard cannot be reached. Try again." });
  xhr.onabort = () => resolve({ status: "cancelled" });
  xhr.onload = () => {
    if (cancelled) return resolve({ status: "cancelled" });
    const json = parse(xhr.responseText);
    if (xhr.status === 201 || xhr.status === 200) return resolve({ status: "done", data: json as T });
    resolve({ status: "failed", message: apiErrorMessage(json) });
  };
  xhr.send(body);
  return {
    outcome,
    cancel: () => {
      cancelled = true;
      xhr.abort();
    },
  };
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
