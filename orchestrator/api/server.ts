import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createLogger } from "../src/logger.js";

/**
 * Entrada para Vercel Functions: Vercel acepta un http.Server exportado y le
 * pasa también los upgrades de WebSocket. Las conexiones se cierran al llegar a
 * la duración máxima de la Function; la app se reconecta sola y retoma la
 * conversación con su conversationId.
 */
const cfg = loadConfig();
const { server } = buildApp(cfg, createLogger(cfg.LOG_LEVEL));

export default server;
