import { request, Socks5ProxyAgent } from "undici";

const torProxyUrl = "socks5://tor-hidden-service.ethical-metrics.dappnode:9050";

export type TorRequest = (
  method: "POST" | "DELETE",
  url: URL,
  body: object,
) => Promise<unknown>;

/**
 * Send requests through Tor, which also resolves the hostname.
 *
 * Uses undici because node:http drops new TLS connections made through a proxy
 * since Node.js 24.24.0: https://github.com/nodejs/node/issues/68144
 */
export function createTorRequest({
  proxyUrl = torProxyUrl,
  timeoutMs = 60_000,
} = {}): TorRequest {
  return async (method, url, body) => {
    const dispatcher = new Socks5ProxyAgent(proxyUrl, {
      connectTimeout: timeoutMs,
    });
    try {
      const response = await request(url, {
        dispatcher,
        method,
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await response.body.text();
      if (response.statusCode < 200 || response.statusCode > 299) {
        throw new Error(
          `Request failed with status code ${response.statusCode}`,
        );
      }
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    } finally {
      await dispatcher.destroy();
    }
  };
}
