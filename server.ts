import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { createCareCallApiApp } from "./src/server/createApp.ts";

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  const { app } = createCareCallApiApp();

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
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

startServer();
