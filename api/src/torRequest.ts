import { setTimeout as delay } from "node:timers/promises";
import { request, Socks5ProxyAgent } from "undici";

const torProxyUrl = "socks5://tor-hidden-service.ethical-metrics.dappnode:9050";
const proxyRetryDelayMs = 500;
const retryableProxyErrors = new Set<unknown>([
  "ECONNREFUSED",
  "UND_ERR_SOCKS5_REPLY_1", // General SOCKS server failure
  "UND_ERR_SOCKS5_REPLY_3", // Network unreachable
  "UND_ERR_SOCKS5_REPLY_4", // Host unreachable
  "UND_ERR_SOCKS5_REPLY_5", // Connection refused by SOCKS target
]);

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
    const signal = AbortSignal.timeout(timeoutMs);
    const dispatcher = new Socks5ProxyAgent(proxyUrl, {
      connectTimeout: timeoutMs,
    });
    try {
      const options = {
        dispatcher,
        method,
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal,
      };
      let response: Awaited<ReturnType<typeof request>>;
      for (;;) {
        try {
          response = await request(url, options);
          break;
        } catch (error) {
          // On enable, DAPPMANAGER can register before Tor is ready. These
          // errors occur before the tunnel is established or HTTP is sent.
          if (
            !(error instanceof Error) ||
            !("code" in error) ||
            !retryableProxyErrors.has(error.code)
          ) {
            throw error;
          }
          await delay(proxyRetryDelayMs, undefined, { signal });
        }
      }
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
