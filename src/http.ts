import type { Post } from './client.ts';

export const PORT = 4315;

/** The server on your own computer, reached through `adb reverse`. Plain HTTP on purpose: the
 *  protocol may not depend on the transport. A real app still uses TLS, to hide the metadata. */
export const httpPost = (base = `http://127.0.0.1:${PORT}`): Post => async (path, body) => {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 10_000);
  try {
    const response = await fetch(`${base}/v1/${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: abort.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
};
