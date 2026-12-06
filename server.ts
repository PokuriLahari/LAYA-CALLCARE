import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { createCareCallApiApp } from "./src/server/createApp.ts";

function resolvePort(): number {
  const portIdx = process.argv.indexOf("--port");
  if (portIdx !== -1 && process.argv[portIdx + 1]) {
    const cliPort = Number(process.argv[portIdx + 1]);
    if (Number.isFinite(cliPort) && cliPort > 0) return cliPort;
  }
  const envPort = Number(process.env.PORT);
  return Number.isFinite(envPort) && envPort > 0 ? envPort : 3000;
}

const PORT = resolvePort();

async function startServer() {
  const { app } = createCareCallApiApp();

  if (process.env.NODE_ENV !== "production") {
    const viteReady = import("vite").then(({ createServer: createViteServer }) =>
      createViteServer({
        server: {
          middlewareMode: true,
          hmr: process.env.DISABLE_HMR === "true" ? false : undefined,
        },
        appType: "spa",
      }),
    );

    viteReady.catch((err) => {
      console.error("[Laya] Failed to initialize Vite dev middleware:", err);
    });

    app.use((req, res, next) => {
      viteReady
        .then((vite) => vite.middlewares(req, res, next))
        .catch(next);
    });
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("/{*path}", (_req, res) => {
      const indexFile = path.join(distDir, "index.html");
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send("Build artifacts not found.");
      }
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Laya server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("[Laya] Fatal server startup error:", err);
  process.exit(1);
});
