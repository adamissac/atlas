import type { Sql } from "../db/client";
import { signOutChatGPT } from "../ai/chatgpt-auth";
import { disconnectEmailAccount } from "../email/accounts";
import { storage } from "../storage";
import { deleteAccountData } from "./auth";

/**
 * Deletes a user and everything they own. External credentials are revoked first (Gmail, ChatGPT), stored files
 * are removed, then the database rows (every table cascades from the workspace). Supabase's auth user is deleted
 * by the caller afterwards. Best-effort external steps never block deleting the data.
 */
export async function deleteAccountEverywhere(sql: Sql, userId: string) {
  const owned = await sql`select m.workspace_id as id from workspace_members m where m.user_id = ${userId} and m.role = 'owner'
    and not exists (select 1 from workspace_members o where o.workspace_id = m.workspace_id and o.user_id <> ${userId})`;
  for (const { id } of owned) {
    for (const a of await sql`select id from email_accounts where workspace_id = ${id} and status <> 'disconnected'`) {
      await disconnectEmailAccount(sql, id, a.id).catch(() => {});
    }
    await signOutChatGPT(sql, id).catch(() => {});
    for (const v of await sql`select dv.storage_key from document_versions dv join documents d on d.id = dv.document_id where d.workspace_id = ${id}`) {
      await storage().remove(v.storage_key).catch(() => {});
    }
  }
  return deleteAccountData(sql, userId);
}
