import type { BenchTask, TraceStep } from "./tasks.mjs";
/** Plays a trace over plain HTTP, finding every element by its visible label. Throws when a label is not on the page. */
export function playTrace(task: BenchTask, trace: TraceStep[]): Promise<{ pages: { url: string; status: number; type: string; html: string }[]; asked: string[] }>;
