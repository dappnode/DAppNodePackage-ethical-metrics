import http, { type Server } from "node:http";
import { isIP } from "node:net";
import { logger } from "./logger.ts";
import type { TorRequest } from "./torRequest.ts";

const allowedOrigin = "http://my.dappnode";
const maxBodyBytes = 100 * 1024;

const healthUrls: Record<string, string> = {
  DMS: "http://prometheus.dms.dappnode:9090/-/healthy",
  Exporter: "http://cadvisor.dappnode-exporter.dappnode:8080/healthz",
};

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Handler = (
  req: http.IncomingMessage,
  url: URL,
) => object | Promise<object>;

/**
 * API used by the DAPPMANAGER to register this instance in the Ethical Metrics
 * server. Requests to that server always go through Tor.
 */
export function createRegisterServer({
  torInstance,
  serverName,
  registerUrl,
  torRequest,
  healthcheckUrls = healthUrls,
}: {
  torInstance: string;
  serverName: string;
  registerUrl: string;
  torRequest: TorRequest;
  healthcheckUrls?: Record<string, string>;
}): Server {
  const targets = new URL("/targets", registerUrl);
  const targetByInstance = new URL("/target-by-instance", registerUrl);
  const instance = torInstance;

  const routes: Record<string, Handler> = {
    "GET /instance": () => ({ instance }),

    "GET /package-healthcheck": async (_req, url) => {
      const name = url.searchParams.get("package") ?? "";
      if (!Object.hasOwn(healthcheckUrls, name)) {
        throw new HttpError(400, "Invalid package name");
      }
      const response = await fetch(healthcheckUrls[name]!, {
        signal: AbortSignal.timeout(30_000),
      });
      await response.body?.cancel();
      if (!response.ok) {
        throw new Error(`${name} is not healthy: ${response.status}`);
      }
      return { message: "OK" };
    },

    "POST /target-by-instance": async () => ({
      message: await torRequest("POST", targetByInstance, { instance }),
    }),

    "POST /targets": async (req) => {
      const { mail, tgChannelId } = await readJsonObject(req);
      logger.info(`Registering instance ${instance}`);
      return {
        message: await torRequest("POST", targets, {
          instance,
          serverName,
          ...(mail ? { mail } : {}),
          ...(tgChannelId ? { tgChannelId } : {}),
        }),
      };
    },

    "DELETE /targets": async () => {
      logger.info(`Unregistering instance ${instance}`);
      return { message: await torRequest("DELETE", targets, { instance }) };
    },
  };

  return http.createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", allowedOrigin);
    if (req.method === "OPTIONS") {
      res
        .writeHead(204, {
          "Access-Control-Allow-Methods": "GET,POST,DELETE",
          "Access-Control-Allow-Headers": "Content-Type",
        })
        .end();
      return;
    }

    let status = 200;
    let body: object;
    try {
      assertTrustedCaller(req);
      const url = new URL(req.url ?? "/", "http://localhost");
      const route = `${req.method} ${url.pathname}`;
      if (!Object.hasOwn(routes, route)) throw new HttpError(404, "Not found");
      body = await routes[route]!(req, url);
    } catch (error) {
      status = error instanceof HttpError ? error.status : 500;
      if (status === 500) {
        logger.error(`Error on ${req.method} ${req.url}`, error);
      }
      body = { error: error instanceof Error ? error.message : String(error) };
    }
    res
      .writeHead(status, { "Content-Type": "application/json; charset=utf-8" })
      .end(JSON.stringify(body));
  });
}

/**
 * Prometheus metrics scraped by the DMS
 */
export function createMetricsServer({
  torInstance,
  serverName,
}: {
  torInstance: string;
  serverName: string;
}): Server {
  const metrics = [
    "# HELP tor_instance_info Information about the Tor instance",
    "# TYPE tor_instance_info gauge",
    `tor_instance_info{serverName="${serverName}",torInstance="${torInstance}"} 1`,
    "",
  ].join("\n");

  return http.createServer((req, res) => {
    const found = req.method === "GET" && req.url?.split("?")[0] === "/metrics";
    res
      .writeHead(found ? 200 : 404, {
        "Content-Type": found
          ? "text/plain; version=0.0.4; charset=utf-8"
          : "text/plain; charset=utf-8",
      })
      .end(found ? metrics : "Not found");
  });
}

/**
 * CORS does not stop other websites from sending requests, only from reading
 * the responses. The DAPPMANAGER backend does not send an Origin header.
 */
function assertTrustedCaller(req: http.IncomingMessage): void {
  const { origin, host = "" } = req.headers;
  if (origin !== undefined && origin !== allowedOrigin) {
    throw new HttpError(403, "Origin not allowed");
  }
  // Against DNS rebinding, which needs a domain owned by the attacker
  const hostname = host.replace(/:\d+$/, "").toLowerCase();
  const trusted =
    hostname === "localhost" ||
    hostname.endsWith(".dappnode") ||
    isIP(hostname.replace(/^\[|\]$/g, "")) !== 0;
  if (!trusted) throw new HttpError(403, "Host not allowed");
}

async function readJsonObject(
  req: http.IncomingMessage,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBodyBytes) throw new HttpError(413, "Body too large");
    chunks.push(chunk);
  }
  if (size === 0) return {};
  const type = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") {
    throw new HttpError(415, "Content-Type must be application/json");
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body && typeof body === "object" && !Array.isArray(body)) {
      return body as Record<string, unknown>;
    }
  } catch {
    // Reported below
  }
  throw new HttpError(400, "Body must be a JSON object");
}
