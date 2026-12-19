import {
  getServerName,
  loadTorInstance,
  sendToDappmanager,
} from "./instance.ts";
import { logger } from "./logger.ts";
import { createMetricsServer, createRegisterServer } from "./servers.ts";
import { createTorRequest } from "./torRequest.ts";

const registerUrl = "https://ethical-metrics.dappnode.io";

for (const signal of ["SIGTERM", "SIGINT", "SIGQUIT"] as const) {
  process.on(signal, () => {
    logger.info(`${signal} received. Shutting down...`);
    process.exit(0);
  });
}

logger.info("Waiting for the Tor instance...");
const torInstance = await loadTorInstance();
const serverName = getServerName(torInstance);
logger.info(`Tor instance: ${torInstance}, server name: ${serverName}`);

await Promise.all([
  sendToDappmanager("torInstance", torInstance),
  sendToDappmanager("serverName", serverName),
]);

createRegisterServer({
  torInstance,
  serverName,
  registerUrl,
  torRequest: createTorRequest(),
}).listen(3000, () => logger.info("Register API is running on port 3000"));

createMetricsServer({ torInstance, serverName }).listen(9090, () =>
  logger.info("Metrics server listening on port 9090"),
);
