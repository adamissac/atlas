import * as core from "@atlas/core";
import { intelligenceAction } from "@/app/actions";
import { ActionForm, Submit } from "@/components/action-form";
import { Badge, Card, CardHeader, Dot, Field, Notice, Select, Table, td, th } from "@/components/ui";

const ATLAS_RUNS = "Runs on Atlas's own model service. No other AI account needed.";
const ABOUT: Record<string, string> = { "atlas-fast": "The smaller, quicker model.", "atlas-advanced": "The larger model. Slower." };

/** Settings › Intelligence: which AI does the work. Saving changes what actually runs; each run records the model that answered. */
export async function Intelligence({ workspaceId, chatgptConnected }: { workspaceId: string; chatgptConnected: boolean }) {
  const [choice, atlasOn] = await Promise.all([core.getIntelligence(core.db(), workspaceId), core.atlasModelsOnline()]);
  const auto = core.ATLAS_MODELS.find((m) => m.status === "serving");
  const webSearch = new core.AtlasProvider().getCapabilities().webSearch;
  const options: { value: string; title: string; text: string; off?: boolean; ready: boolean | null }[] = [
    { value: "", title: "Not chosen", text: "Atlas works as it did before: on your ChatGPT plan when it is connected.", ready: null },
    { value: "auto", title: "Auto", text: `Atlas picks among its own models${auto ? ` (right now: ${auto.label})` : ""}. Never ChatGPT, never anything paid. ${ATLAS_RUNS}`, off: !auto, ready: atlasOn },
    ...core.ATLAS_MODELS.map((m) => ({ value: m.id, title: m.label, text: `${ABOUT[m.id] ?? ""} ${ATLAS_RUNS}`.trim(), off: m.status !== "serving", ready: atlasOn })),
    { value: "chatgpt", title: "ChatGPT (Codex)", text: "Runs on your ChatGPT plan, through your own sign-in.", ready: chatgptConnected },
  ];
  return (
    <Card id="intelligence">
      <CardHeader title="Intelligence" sub="Which AI does the work. What you choose is what runs: if it can't run, Atlas says so and waits. It never switches to another AI by itself." />
      <ActionForm action={intelligenceAction} className="space-y-3 p-4">
        <fieldset className="space-y-1">
          <legend className="sr-only">AI for projects, emails and Ask Atlas</legend>
          {options.map((o) => (
            <label key={o.value} className="flex items-start gap-3 rounded-md px-2 py-2 text-[13px] hover:bg-panel-2 has-[:disabled]:opacity-60">
              <input type="radio" name="general" value={o.value} defaultChecked={(choice?.general ?? "") === o.value} disabled={o.off} className="mt-1 accent-accent" />
              <span className="min-w-0 flex-1">
                <span className="font-medium">{o.title}</span>
                <span className="block text-xs text-muted">{o.text}</span>
              </span>
              {o.off ? <Badge>Not installed yet</Badge> : o.ready != null && (
                <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted"><Dot tone={o.ready ? "ok" : "warn"} />{o.value === "chatgpt" ? (o.ready ? "Connected" : "Not connected") : o.ready ? "Running" : "Not running"}</span>
              )}
            </label>
          ))}
        </fieldset>
        {!atlasOn && <p className="text-xs text-muted">Atlas&apos;s model service is not running on this computer. Start it with ./atlas models.</p>}
        {!webSearch && (
          <Notice tone="warn">Atlas&apos;s own models can&apos;t search the web yet. With an Atlas option, writing emails works; research, and Ask Atlas when it may need to look something up, stop with a plain message.</Notice>
        )}
        <p className="text-xs text-muted">New projects start with this choice. A project you already have keeps its AI until you change it in that project&apos;s Settings.</p>
        <details className="text-xs">
          <summary className="cursor-pointer text-muted hover:text-fg">Advanced</summary>
          <div className="mt-3 space-y-3">
            <Field label="Model for tasks in the browser" hint="Tasks always run on an Atlas model, because it has to see the page. ChatGPT is not used for them, whatever is chosen above. Saved together with a choice above; one task can use a different model from its own Advanced." className="max-w-sm">
              <Select name="browser" defaultValue={choice?.browser ?? "auto"}>
                <option value="auto">Auto{auto ? ` (${auto.label})` : ""}</option>
                {core.ATLAS_MODELS.map((m) => <option key={m.id} value={m.id} disabled={m.status !== "serving"}>{m.label}{m.status !== "serving" ? " (Not installed yet)" : ""}</option>)}
              </Select>
            </Field>
            <Table className="text-xs">
              <thead><tr>{["Model", "Runs", "Base model", "License", "Runtime", "Quantization", "Status"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody>
                {core.ATLAS_MODELS.map((m) => (
                  <tr key={m.id}>
                    <td className={td}>{m.id}</td>
                    <td className={`${td} break-all font-mono`}>{m.repo}@{m.revision}</td>
                    <td className={`${td} break-all font-mono`}>{m.base}</td>
                    <td className={td}>{m.license}</td>
                    <td className={td}>{m.runtime}</td>
                    <td className={td}>{m.quantization}</td>
                    <td className={td}>{m.status === "serving" ? "Installed" : "Not installed yet"}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        </details>
        <Submit>Save</Submit>
      </ActionForm>
    </Card>
  );
}
