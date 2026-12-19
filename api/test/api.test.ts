import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http, { type Server } from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { getServerName, loadTorInstance } from "../src/instance.ts";
import { createMetricsServer, createRegisterServer } from "../src/servers.ts";
import { createTorRequest } from "../src/torRequest.ts";

const torInstance = "exampletestonionaddress.onion:9090";
const serverName = "Grubby-Black-Shark";
const servers = new Set<net.Server>();
after(() => servers.forEach((server) => server.close()));

async function listen(server: net.Server | Server, port = 0): Promise<string> {
  servers.add(server);
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function startApi(
  torRequest: Parameters<typeof createRegisterServer>[0]["torRequest"],
  healthcheckUrls?: Record<string, string>,
): Promise<string> {
  return `http://${await listen(
    createRegisterServer({
      torInstance,
      serverName,
      registerUrl: "https://register.test",
      torRequest,
      ...(healthcheckUrls ? { healthcheckUrls } : {}),
    }),
  )}`;
}

test("server names", () => {
  // Pinned: a different result renames the servers of existing users
  assert.equal(getServerName(torInstance, undefined), serverName);
  assert.equal(getServerName(torInstance, "my_server-1"), "my_server-1");
  assert.equal(getServerName(torInstance, 'bad"name'), serverName);
});

test("waits for the Tor hostname file", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "ethical-metrics-"));
  const file = path.join(dir, "hostname");
  try {
    const loading = loadTorInstance({ path: file, retryMs: 5 });
    await writeFile(file, "abc.onion\n");
    assert.equal(await loading, "abc.onion:9090");
    await assert.rejects(
      loadTorInstance({ path: `${file}-missing`, retryMs: 1, timeoutMs: 5 }),
      /not available/,
    );
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("metrics", async () => {
  const url = await listen(createMetricsServer({ torInstance, serverName }));
  const response = await fetch(`http://${url}/metrics`);
  assert.equal(response.status, 200);
  assert.equal(
    response.headers.get("content-type"),
    "text/plain; version=0.0.4; charset=utf-8",
  );
  assert.equal(
    await response.text(),
    `# HELP tor_instance_info Information about the Tor instance
# TYPE tor_instance_info gauge
tor_instance_info{serverName="${serverName}",torInstance="${torInstance}"} 1
`,
  );
  assert.equal((await fetch(`http://${url}/other`)).status, 404);
});

test("register API", async () => {
  const calls: unknown[] = [];
  const api = await startApi(async (method, url, body) => {
    calls.push([method, url.href, body]);
    return "done";
  });
  const post = (body: string) =>
    fetch(`${api}/targets`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });

  const instance = await fetch(`${api}/instance`);
  assert.deepEqual(await instance.json(), { instance: torInstance });

  const registered = await post('{"mail":"a@example.com","tgChannelId":"42"}');
  assert.equal(registered.status, 200);
  assert.deepEqual(await registered.json(), { message: "done" });
  await post('{"mail":"a@example.com","tgChannelId":null}');
  await fetch(`${api}/target-by-instance`, { method: "POST" });
  await fetch(`${api}/targets`, { method: "DELETE" });
  const base = { instance: torInstance };
  const targets = "https://register.test/targets";
  assert.deepEqual(calls, [
    [
      "POST",
      targets,
      { ...base, serverName, mail: "a@example.com", tgChannelId: "42" },
    ],
    ["POST", targets, { ...base, serverName, mail: "a@example.com" }],
    ["POST", "https://register.test/target-by-instance", base],
    ["DELETE", targets, base],
  ]);

  assert.equal((await post("{")).status, 400);
  assert.equal((await post("[]")).status, 400);
  assert.equal((await post(`"${"x".repeat(200_000)}"`)).status, 413);
  assert.equal((await fetch(`${api}/nope`)).status, 404);
  assert.equal(calls.length, 4);
});

test("rejects requests from other websites", async () => {
  let calls = 0;
  const api = await startApi(async () => ++calls);
  const send = (
    method: string,
    path: string,
    headers: http.OutgoingHttpHeaders,
  ) =>
    new Promise<number | undefined>((resolve, reject) => {
      http
        .request(`${api}${path}`, { method, headers }, (res) => {
          res.resume();
          resolve(res.statusCode);
        })
        .on("error", reject)
        .end(method === "POST" ? '{"mail":"evil@example.com"}' : undefined);
    });
  const json = { "Content-Type": "application/json" };
  const evil = { Origin: "http://evil.test" };

  assert.equal(await send("POST", "/targets", { ...json, ...evil }), 403);
  assert.equal(
    await send("POST", "/targets", { ...json, Origin: "null" }),
    403,
  );
  assert.equal(await send("DELETE", "/targets", evil), 403);
  assert.equal(await send("POST", "/target-by-instance", evil), 403);
  assert.equal(await send("GET", "/instance", { Host: "evil.test:3000" }), 403);
  const text = { "Content-Type": "text/plain" };
  assert.equal(await send("POST", "/targets", text), 415);
  assert.equal(calls, 0);

  const Host = "api-ui.ethical-metrics.dappnode:3000";
  assert.equal(await send("POST", "/targets", { ...json, Host }), 200);
  const Origin = "http://my.dappnode";
  assert.equal(await send("DELETE", "/targets", { Host, Origin }), 200);
  assert.equal(calls, 2);
});

test("reports upstream errors", async () => {
  const api = await startApi(async () => {
    throw new Error("Request failed with status code 422");
  });
  const response = await fetch(`${api}/targets`, { method: "DELETE" });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), {
    error: "Request failed with status code 422",
  });
});

test("package healthcheck", async () => {
  const healthy = await listen(http.createServer((_req, res) => res.end()));
  const broken = await listen(
    http.createServer((_req, res) => res.writeHead(503).end()),
  );
  const api = await startApi(async () => "", {
    DMS: `http://${healthy}`,
    Exporter: `http://${broken}`,
  });
  const check = async (name: string) =>
    (await fetch(`${api}/package-healthcheck?package=${name}`)).status;
  assert.equal(await check("DMS"), 200);
  assert.equal(await check("Exporter"), 500);
  assert.equal(await check("toString"), 400);
});

function createSocksProxy(
  target: string,
  replyTo: (hostname: string) => number,
) {
  return net.createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.once("data", () => {
      socket.write(Buffer.from([5, 0]));
      socket.once("data", (data) => {
        assert.equal(data[3], 3, "the hostname was resolved locally");
        const reply = replyTo(data.subarray(5, 5 + data[4]!).toString());
        const response = Buffer.from([5, reply, 0, 1, 0, 0, 0, 0, 0, 0]);
        if (reply !== 0) {
          socket.end(response);
          return;
        }
        socket.pause();
        const [host, port] = target.split(":");
        const upstream = net.connect(Number(port), host, () => {
          socket.write(response);
          socket.pipe(upstream).pipe(socket);
        });
        upstream.on("error", () => socket.destroy());
      });
    });
  });
}

test("requests go through the proxy, which resolves the hostname", async () => {
  const target = await listen(
    http.createServer(async (req, res) => {
      const body = Buffer.concat(await req.toArray()).toString();
      if (req.url === "/fail") res.writeHead(422);
      else res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ method: req.method, body }));
    }),
  );
  const hostnames: string[] = [];
  const proxy = await listen(
    createSocksProxy(target, (hostname) => {
      hostnames.push(hostname);
      return 0;
    }),
  );

  const request = createTorRequest({ proxyUrl: `socks5://${proxy}` });
  assert.deepEqual(
    await request("DELETE", new URL("http://hidden.test/targets"), { a: 1 }),
    { method: "DELETE", body: '{"a":1}' },
  );
  await assert.rejects(
    request("POST", new URL("http://hidden.test/fail"), {}),
    /status code 422/,
  );
  assert.deepEqual(hostnames, ["hidden.test", "hidden.test"]);
});

test(
  "registration waits for Tor to start and is sent only once",
  { timeout: 5000 },
  async () => {
    const registrations: string[] = [];
    const target = await listen(
      http.createServer(async (req, res) => {
        assert.equal(req.method, "POST");
        assert.equal(req.url, "/targets");
        registrations.push(Buffer.concat(await req.toArray()).toString());
        res.end("registered");
      }),
    );
    let tunnelAttempts = 0;
    const proxy = createSocksProxy(target, () =>
      tunnelAttempts++ === 0 ? 1 : 0,
    );
    const proxyAddress = await listen(proxy);
    const { port } = proxy.address() as AddressInfo;
    await new Promise<void>((resolve, reject) => {
      proxy.close((error) => (error ? reject(error) : resolve()));
    });

    const proxyUrl = `socks5://${proxyAddress}`;
    const url = new URL("http://hidden.test/targets");
    const body = { instance: torInstance };
    const requestWithShortTimeout = createTorRequest({
      proxyUrl,
      timeoutMs: 100,
    });
    await assert.rejects(requestWithShortTimeout("POST", url, body), {
      name: "AbortError",
    });

    const request = createTorRequest({ proxyUrl });
    const proxyReady = delay(100).then(() => listen(proxy, port));
    const [result] = await Promise.all([
      request("POST", url, body),
      proxyReady,
    ]).finally(() => proxyReady);
    assert.equal(result, "registered");
    assert.equal(tunnelAttempts, 2);
    assert.deepEqual(registrations, [JSON.stringify(body)]);
  },
);
