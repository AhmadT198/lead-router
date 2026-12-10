import { buildServer } from "./server";

const port = Number(process.env.MOCKS_PORT ?? 4010);
const host = process.env.MOCKS_HOST ?? "0.0.0.0"; // n8n reaches it from Docker via host.docker.internal
await buildServer().listen({ port, host });
console.log(`mocks listening on http://${host}:${port}  (LLM latency ${process.env.MOCK_LLM_LATENCY_MS ?? "0"} ms)`);
