import "dotenv/config";
import { createCareCallApiApp } from "../src/server/createApp.ts";

const { app } = createCareCallApiApp();

export default app;
