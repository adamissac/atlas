import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { config } from "../config";

/** Private object storage. Local filesystem by default; Supabase Storage (private bucket) when configured. */
export interface StorageDriver {
  name: string;
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
}

export class LocalStorage implements StorageDriver {
  name = "local";
  constructor(private root: string) {}
  private path(key: string) {
    const p = resolve(this.root, key);
    if (!p.startsWith(resolve(this.root) + sep)) throw new Error("Invalid storage key");
    return p;
  }
  async put(key: string, data: Buffer) {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true, mode: 0o700 });
    await writeFile(p, data, { mode: 0o600 });
  }
  async get(key: string) {
    return readFile(this.path(key));
  }
  async remove(key: string) {
    await unlink(this.path(key)).catch(() => {});
  }
}

export class SupabaseStorage implements StorageDriver {
  name = "supabase";
  /** upsert: overwrite an existing object (only the one-time copy from the Mac uses it). */
  constructor(private url: string, private key: string, private bucket: string, private upsert = false) {}
  private headers(extra: Record<string, string> = {}) {
    return { Authorization: `Bearer ${this.key}`, apikey: this.key, ...extra };
  }
  async put(key: string, data: Buffer, contentType: string) {
    const r = await fetch(`${this.url}/storage/v1/object/${this.bucket}/${encodeURI(key)}`, {
      method: "POST",
      headers: this.headers({ "Content-Type": contentType, "x-upsert": String(this.upsert) }),
      body: new Uint8Array(data),
    });
    if (!r.ok) throw new Error(`Supabase Storage upload failed: ${r.status} ${await r.text()}`);
  }
  async get(key: string) {
    const r = await fetch(`${this.url}/storage/v1/object/${this.bucket}/${encodeURI(key)}`, { headers: this.headers() });
    if (!r.ok) throw new Error(`Supabase Storage download failed: ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  }
  async remove(key: string) {
    await fetch(`${this.url}/storage/v1/object/${this.bucket}`, {
      method: "DELETE",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ prefixes: [key] }),
    });
  }
}

let driver: StorageDriver | null = null;
export function storage(): StorageDriver {
  if (driver) return driver;
  driver =
    config.storageDriver === "supabase"
      ? new SupabaseStorage(config.supabaseUrl, config.supabaseServiceKey, config.storageBucket)
      : new LocalStorage(config.storageDir);
  return driver;
}

export function setStorage(d: StorageDriver) {
  driver = d;
}
