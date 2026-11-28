export class RequestError extends Error {
  constructor(public status: number, message: string, public mutationSaved = false) { super(message); }
}

export async function fetchWithTimeout(url: string, options: RequestInit = {}) {
  const controller = new AbortController();
  const write = options.method && options.method !== "GET";
  const timeout = window.setTimeout(() => controller.abort(), write ? 120000 : 25000);
  const abort = () => controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) controller.abort();
  try {
    const response = await fetch(url, { ...options, signal: controller.signal, cache: "no-store" });
    // Buffer the body while the timeout and cancellation are still active.
    const body = await response.arrayBuffer();
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  } catch (error) {
    if (options.signal?.aborted) throw new DOMException("Request cancelled.", "AbortError");
    if (controller.signal.aborted) throw new Error(write
      ? "The save could not be confirmed in time. Refresh records before retrying."
      : "The request timed out. Check your connection and retry.");
    if (error instanceof TypeError) throw new Error("Could not reach the HRMS website. Check your connection and retry.");
    throw error;
  } finally {
    window.clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
  }
}

export async function requestJson<T>(url: string, options: RequestInit = {}): Promise<T> {
  const response = await fetchWithTimeout(url, options);
  let body;
  try { body = await response.json(); }
  catch { throw new RequestError(response.status, "The server returned an unexpected response. Reload the page and retry."); }
  if (!response.ok) throw new RequestError(response.status, body.error ?? "Could not complete the request.", body.mutationSaved === true);
  return body as T;
}
