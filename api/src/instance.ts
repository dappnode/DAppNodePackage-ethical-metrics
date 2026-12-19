import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import {
  adjectives,
  animals,
  colors,
  uniqueNamesGenerator,
} from "unique-names-generator";
import { logger } from "./logger.ts";

const hostnamePath = "/var/lib/tor/hidden_service/hostname";
const serverNameRegex = /^[a-zA-Z0-9]([a-zA-Z0-9\-_]{0,62})?[a-zA-Z0-9]$/;

/**
 * Wait for Tor to create the hidden service and return its address.
 */
export async function loadTorInstance({
  path = hostnamePath,
  retryMs = 5_000,
  timeoutMs = 5 * 60_000,
} = {}): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      const hostname = (await readFile(path, "utf8")).trim();
      if (hostname) return `${hostname}:9090`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (Date.now() >= deadline) {
      throw new Error(`Tor instance file ${path} is not available`);
    }
    await sleep(retryMs);
  }
}

/**
 * Use the name set by the user, or derive a stable one from the Tor address.
 * Changing the dictionaries or the seed renames every existing server.
 */
export function getServerName(
  torInstance: string,
  name = process.env.SERVER_NAME,
): string {
  if (name && serverNameRegex.test(name)) return name;
  return uniqueNamesGenerator({
    dictionaries: [adjectives, colors, animals],
    separator: "-",
    style: "capital",
    seed: torInstance,
  });
}

/**
 * Show a value in the package page of the Dappnode UI. Not essential, so it
 * never throws.
 */
export async function sendToDappmanager(
  key: string,
  data: string,
): Promise<void> {
  try {
    const url = new URL("http://my.dappnode/data-send");
    url.search = new URLSearchParams({ key, data }).toString();
    const response = await fetch(url, {
      method: "POST",
      signal: AbortSignal.timeout(30_000),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error(`status code ${response.status}`);
  } catch (error) {
    logger.error(`Error sending ${key} to the dappmanager`, error);
  }
}
