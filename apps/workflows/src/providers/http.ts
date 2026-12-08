// A small fetch wrapper for provider APIs: timeouts, readable errors, and no
// secrets in messages. Retrying is left to the flow step (AI_RETRY in tasks.ts),
// so a replay never repeats a call that already succeeded.

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export type Fetch = typeof fetch;

export async function request(
  provider: string,
  url: string,
  init: { headers: Record<string, string>; body: string | FormData },
  opts: { fetch?: Fetch; timeoutMs?: number } = {},
): Promise<unknown> {
  const doFetch = opts.fetch ?? globalThis.fetch;
  let res: Response;
  try {
    res = await doFetch(url, { method: "POST", headers: init.headers, body: init.body, signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000) });
  } catch (err) {
    throw new ProviderError(`${provider}: request failed (${(err as Error).message})`);
  }
  const text = await res.text();
  if (!res.ok) {
    let detail = text.slice(0, 300);
    try {
      const j = JSON.parse(text);
      detail = j?.error?.message ?? j?.message ?? detail;
    } catch { /* not JSON */ }
    const hint = res.status === 401 || res.status === 403 ? " Check the API key." : res.status === 429 ? " Rate limited or out of quota; the step will retry." : "";
    throw new ProviderError(`${provider}: HTTP ${res.status}: ${detail}.${hint}`, res.status);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError(`${provider}: reply isn't JSON: ${text.slice(0, 200)}`, res.status);
  }
}

/** "audio/webm;codecs=opus" -> "audio/webm". */
export function baseMime(type: string): string {
  return (type.split(";")[0] || "application/octet-stream").trim().toLowerCase();
}

/** A file name with an extension the API recognizes, from the MIME type. */
export function fileNameFor(type: string): string {
  const ext: Record<string, string> = {
    "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/m4a": "m4a", "audio/x-m4a": "m4a",
    "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/flac": "flac", "video/webm": "webm",
  };
  return `answer.${ext[baseMime(type)] ?? "webm"}`;
}
