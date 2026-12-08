import type { Server } from "node:http";
export interface BenchState { submissions: { ref: string; layout: string; data: Record<string, string>; at: string }[]; drafts: number; requests: string[] }
export function createBench(): { server: Server; state: BenchState };
