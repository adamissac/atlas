import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "./helpers";
import type { Sql } from "../src/db/client";
import { atlasModel } from "../src/ai/atlas";
import { atlasModelFor, getIntelligence, newProjectAI, resolveGeneral, setIntelligence } from "../src/ai/choice";
import { getProvider, noProjectProviderId } from "../src/ai/registry";

let sql: Sql, ws: string, other: string, server: Server, up: string;
const DOWN = "http://127.0.0.1:9/v1";
const connectChatGPT = (id: string) => sql`insert into ai_connections (workspace_id, provider, status, config) values (${id}, 'chatgpt', 'connected', '{}')`;

beforeAll(async () => {
  sql = await freshDb();
  // A stand-in for Atlas's model service: it only says it is there.
  server = createServer((_, res) => res.end("{}")).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  up = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(async () => { server.close(); await sql.end(); });
beforeEach(async () => {
  await sql`delete from workspaces`;
  [{ id: ws }, { id: other }] = await sql<{ id: string }[]>`insert into workspaces (name) values ('mine'), ('other') returning id`;
  process.env.ATLAS_INFERENCE_URL = up;
});

describe("Settings › Intelligence", () => {
  it("not chosen: work outside a project goes where it went before", async () => {
    expect(await getIntelligence(sql, ws)).toBeNull();
    expect(await resolveGeneral(sql, ws)).toBeNull();
    expect(await newProjectAI(sql, ws)).toBeNull();
    expect(await noProjectProviderId(sql, ws)).toBe("simulated");
    await connectChatGPT(ws);
    expect(await noProjectProviderId(sql, ws)).toBe("codex_local");
  });

  it("Auto is an Atlas model, even when ChatGPT is connected", async () => {
    await connectChatGPT(ws);
    await setIntelligence(sql, ws, null, { general: "auto" });
    expect(await resolveGeneral(sql, ws)).toMatchObject({ providerId: "atlas", model: "atlas-fast" });
    expect(await noProjectProviderId(sql, ws)).toBe("atlas");
    expect(await newProjectAI(sql, ws)).toEqual({ provider: "atlas", model: "" });
  });

  it("ChatGPT chosen but not connected: says so, and does not use Atlas or the simulated AI", async () => {
    await setIntelligence(sql, ws, null, { general: "chatgpt" });
    await expect(noProjectProviderId(sql, ws)).rejects.toThrow(/ChatGPT isn't connected.*did not switch/);
    await connectChatGPT(ws);
    expect(await noProjectProviderId(sql, ws)).toBe("codex_local");
  });

  it("a model that is not installed cannot be saved", async () => {
    const m = atlasModel("atlas-advanced"), was = m.status;
    m.status = "candidate";
    try {
      await expect(setIntelligence(sql, ws, null, { general: "atlas-advanced" })).rejects.toThrow(/not installed yet/);
      await expect(setIntelligence(sql, ws, null, { general: "auto", browser: "atlas-advanced" })).rejects.toThrow(/not installed yet/);
      await expect(setIntelligence(sql, ws, null, { general: "gpt-5" })).rejects.toThrow();
      expect(await getIntelligence(sql, ws)).toBeNull();
    } finally { m.status = was; }
  });

  it("one workspace's choice is not another's, and clearing it goes back to not chosen", async () => {
    await setIntelligence(sql, ws, null, { general: "atlas-fast" });
    expect(await getIntelligence(sql, ws)).toEqual({ general: "atlas-fast", browser: "auto" });
    expect(await getIntelligence(sql, other)).toBeNull();
    expect(await noProjectProviderId(sql, other)).toBe("simulated");
    expect((await sql`select action from audit_logs where workspace_id = ${ws}`).map((r) => r.action)).toEqual(["intelligence.set"]);
    await setIntelligence(sql, ws, null, null);
    expect(await getIntelligence(sql, ws)).toBeNull();
  });

  it("Atlas chosen with its service off: stops with a plain message instead of switching", async () => {
    await connectChatGPT(ws);
    await setIntelligence(sql, ws, null, { general: "atlas-fast" });
    process.env.ATLAS_INFERENCE_URL = DOWN;
    await expect(noProjectProviderId(sql, ws)).rejects.toThrow(/model service isn't running.*did not switch/);
    await expect(resolveGeneral(sql, ws)).rejects.toMatchObject({ kind: "unavailable" });
  });

  it("the chosen model is the one asked for when a call names none", async () => {
    await setIntelligence(sql, ws, null, { general: "atlas-fast" });
    expect(await atlasModelFor(sql, ws)).toBe("atlas-fast");
    let asked = "";
    const real = globalThis.fetch;
    globalThis.fetch = (async (_: unknown, init: { body: string }) => {
      asked = JSON.parse(init.body).model;
      return new Response(JSON.stringify({ choices: [{ message: { content: "{\"a\":1}" } }] }));
    }) as never;
    try {
      const r = await (await getProvider(sql, ws, "atlas")).execute({ instructions: "i", input: "x", schema: {}, schemaName: "s" } as never);
      expect(asked).toBe(atlasModel("atlas-fast").repo);
      expect(r.model).toContain("atlas-fast");
    } finally { globalThis.fetch = real; }
  });
});
