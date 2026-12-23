import { buildApp } from "./app.js";
import { config } from "./config.js";
import { closeDatabase } from "./services/kline-database.js";
import { startKlineCollector, stopKlineCollector } from "./services/kucoin-collector.js";

const app = await buildApp();
try {
  await startKlineCollector();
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
