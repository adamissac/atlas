import { z } from "zod";
import type { Db } from "../db/client";
import { audit } from "../domain/events";
import { ATLAS_MODELS, AtlasProvider, atlasModel, type AtlasModel } from "./atlas";
import { chatGPTStatus, listAIConnections } from "./registry";
import { AIProviderError, type ProviderId } from "./types";

/**
 * Settings › Intelligence: which AI does the owner's work. Kept in workspaces.settings.intelligence.
 * Not chosen (null) means nothing changes: every path behaves as it did before this setting existed.
 * "auto" picks among Atlas's own models only. It never means ChatGPT or anything paid, and nothing here ever
 * moves to another provider when the chosen one cannot run: it says so instead.
 */
export const IntelligenceChoiceSchema = z.object({
  general: z.enum(["auto", "atlas-fast", "atlas-advanced", "chatgpt"]),
  /** The model that looks at pages and acts in Atlas's browser (Tasks). Always an Atlas model. */
  browser: z.enum(["auto", "atlas-fast", "atlas-advanced"]).default("auto"),
});
export type IntelligenceChoice = z.infer<typeof IntelligenceChoiceSchema>;

const NOT_SWITCHED = "Atlas did not switch to another AI by itself.";

/** The Atlas model a pick stands for. "auto" is the installed one; a model that is only a candidate cannot be picked. */
export function atlasPick(pick: string): AtlasModel {
  if (pick === "auto") {
    const m = ATLAS_MODELS.find((x) => x.status === "serving");
    if (!m) throw new AIProviderError("No Atlas model is installed yet.", "unavailable");
    return m;
  }
  const m = atlasModel(pick);
  if (m.status !== "serving") throw new AIProviderError(`${m.label} is not installed yet, so it can't be chosen.`, "unavailable");
  return m;
}

export async function getIntelligence(sql: Db, workspaceId: string): Promise<IntelligenceChoice | null> {
  const [w] = await sql`select settings->'intelligence' as choice from workspaces where id = ${workspaceId}`;
  const r = IntelligenceChoiceSchema.safeParse(w?.choice);
  return r.success ? r.data : null;
}

/** Save the choice, or pass null to go back to "not chosen". Refuses a model that is not installed. */
export async function setIntelligence(sql: Db, workspaceId: string, userId: string | null, choice: unknown): Promise<IntelligenceChoice | null> {
  const c = choice == null ? null : IntelligenceChoiceSchema.parse(choice);
  if (c) {
    if (c.general !== "chatgpt") atlasPick(c.general);
    atlasPick(c.browser);
  }
  if (c) await sql`update workspaces set settings = settings || ${sql.json({ intelligence: c })} where id = ${workspaceId}`;
  else await sql`update workspaces set settings = settings - 'intelligence' where id = ${workspaceId}`;
  await audit(sql, { workspaceId, userId, action: "intelligence.set", entity: "workspace", entityId: workspaceId, metadata: c ?? { cleared: true } });
  return c;
}

/**
 * What the owner's explicit choice resolves to right now, or null when nothing was chosen.
 * Throws a plain message when the chosen option cannot run at this moment. It never returns a different provider.
 */
export async function resolveGeneral(sql: Db, workspaceId: string): Promise<{ providerId: ProviderId; model: string; label: string } | null> {
  const c = await getIntelligence(sql, workspaceId);
  if (!c) return null;
  if (c.general === "chatgpt") {
    if (chatGPTStatus(await listAIConnections(sql, workspaceId)).status !== "connected")
      throw new AIProviderError(`You chose ChatGPT in Settings › Intelligence, and ChatGPT isn't connected. Connect it in Settings › Connections, or choose an Atlas model. ${NOT_SWITCHED}`, "unavailable");
    return { providerId: "codex_local", model: "", label: "ChatGPT (Codex)" };
  }
  const m = atlasPick(c.general);
  if (!(await new AtlasProvider().validateConnection()).ok)
    throw new AIProviderError(`You chose ${c.general === "auto" ? "Auto (Atlas's own models)" : m.label} in Settings › Intelligence, and Atlas's model service isn't running. Start it with ./atlas models. ${NOT_SWITCHED}`, "unavailable");
  return { providerId: "atlas", model: m.id, label: m.label };
}

/** The AI a new project starts with when the owner made a choice (null: the caller keeps its own default). Not checked for being up: a project waits. */
export async function newProjectAI(sql: Db, workspaceId: string): Promise<{ provider: ProviderId; model: string } | null> {
  const c = await getIntelligence(sql, workspaceId);
  if (!c) return null;
  // "" on an Atlas project means Auto: the model is picked when the work runs (atlasModelFor), and the run records which one answered.
  return c.general === "chatgpt" ? { provider: "codex_local", model: "" } : { provider: "atlas", model: c.general === "auto" ? "" : c.general };
}

/** The Atlas model for a call that names none: the one chosen in Settings, else Auto. */
export async function atlasModelFor(sql: Db, workspaceId: string): Promise<string> {
  const c = await getIntelligence(sql, workspaceId);
  return atlasPick(c && c.general !== "chatgpt" ? c.general : "auto").id;
}
