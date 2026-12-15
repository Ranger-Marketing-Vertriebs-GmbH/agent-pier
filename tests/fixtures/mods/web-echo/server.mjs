// The client library agentpier-mod.mjs is copied next to this file by the test.
import { connect } from "./agentpier-mod.mjs";

let count = 0;
const host = connect({
  routes: {
    "GET /items": async ({ query }) => ({ items: [1, 2], query }),
    "GET /items/:id": async ({ params }) => ({ id: params.id }),
    "POST /echo": async ({ body, query }) => ({ body, query }),
    "GET /conflict": async () => {
      throw Object.assign(new Error("Already there"), { status: 409 });
    },
    "GET /status/:code": async ({ params }) => {
      throw Object.assign(new Error("chosen"), { status: Number(params.code) });
    },
    "GET /broken": async () => {
      throw new Error("boom");
    },
    "POST /crash": async () => {
      setTimeout(() => process.exit(1), 10);
      return { crashing: true };
    },
    "GET /hang": () => new Promise(() => {}),
    "GET /big": async () => ({ text: "x".repeat(600 * 1024) }),
    "GET /huge": async () => ({ text: "x".repeat(2 * 1024 * 1024) }),
    "GET /circular": async () => {
      const loop = {};
      loop.self = loop;
      return loop;
    },
    "POST /signal": async ({ body }) => {
      try {
        return await host.live.signal(body.name);
      } catch (error) {
        return { refused: error.message, code: error.code };
      }
    },
  },
  live: { status: async () => ({ ok: true, count: ++count }) },
});
