import "dotenv/config";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createLogger } from "./logger.js";

const cfg = loadConfig();
const logger = createLogger(cfg.LOG_LEVEL);
const { server } = buildApp(cfg, logger);

server.listen(cfg.PORT, () => {
  logger.info("orquestador listo", { port: cfg.PORT, model: cfg.CLAUDE_MODEL, stt: cfg.STT_PROVIDER });
});

const shutdown = () => {
  logger.info("cerrando");
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
