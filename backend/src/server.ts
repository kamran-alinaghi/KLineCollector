import { buildApp } from "./app.js";
import { config } from "./config.js";
import { closeDatabase } from "./services/kline-database.js";
import { stopKlineCollector } from "./services/kucoin-collector.js";
import { initializeDatabase } from "./services/kline-database.js";

const app = await buildApp();
try {
  await initializeDatabase();
  await app.listen({ port: config.port, host: config.host });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
const shutdown = async (signal: string) => {
  app.log.info(`Received ${signal}; shutting down.`);
  await stopKlineCollector();
  await app.close();
  await closeDatabase();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
