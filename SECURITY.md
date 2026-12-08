# Security

Atlas holds your mailbox access, your documents and your outreach history. These are the safeguards and their limits.

## Secrets

- OAuth tokens and API keys are encrypted at rest with **AES-256-GCM** (`ATLAS_ENCRYPTION_KEY`, 32 random bytes). They are decrypted only inside the server or worker process that uses them and are never sent to the browser.
- `redact()` strips tokens, keys and bearer headers from logs, events and stored error messages.
- `.env*` (except `.env.example`), `.atlas/`, `uploads/` and `private/` are git-ignored.
- Codex credentials stay in `~/.codex` on the worker machine. Atlas only runs `codex login status`; it never reads or copies the credential files.

## Authentication

- One owner account per installation. Passwords use scrypt with a per-user salt, and setup can run only once.
- Sessions: 32-byte random tokens, stored as sha256 hashes, sent as an `httpOnly`, `SameSite=Lax` cookie (`Secure` on HTTPS), 30-day expiry. Login attempts are rate-limited.
- Server actions require a valid session. Every query filters by `workspace_id`.
- Google OAuth uses state + PKCE. The callback checks the granted scopes and the account identity before saving anything.

## Data minimization

- Mail sync stores only messages relevant to your projects, not your whole mailbox.
- Memory (facts, preferences, exclusions, writing examples) lives in `profile_facts`. Only items that are confirmed, enabled
  and not private are ever retrieved for a prompt, and only the ones relevant to the task at hand.
- Agents receive only **confirmed, non-private** profile facts and the extracted text of documents a project marks as context. `internal` documents and private facts are never sent to an AI provider.
- Files live in owner-only local storage (mode 0600) or a **private** Supabase bucket, and are served only through authenticated routes with integrity checks.
- Uploads: 20 MB limit, type detection by magic bytes, allow-listed types, same-origin check.

## Outreach safeguards (enforced in the backend, not the UI)

- Every email requires approval of the exact version. Edits void the approval.
- Duplicate prevention across all projects, plus a database uniqueness constraint.
- Per-project daily send limit (max 50), suppression list, honoring of "do not contact" replies.
- The outbox is idempotent and reconciles ambiguous sends; a timeout never causes a blind resend.
- No bulk-send feature exists.
- Simulated providers (fictional data) are disabled unless `ATLAS_ENABLE_SIMULATED_PROVIDERS=1`.

## AI safety

- **Ask Atlas cannot be steered by what it reads.** It changes data only through a fixed list of typed actions that the
  backend validates against the workspace and runs itself; the model's text never counts as "done". Nothing it can do sends or
  approves an email. Something to remember is saved at once only if the user's own message contains it. In any turn where mail,
  a file or web pages were in front of the model, every action waits for the user's yes, and that turn gets no web access when
  mail or a file is in it. Outside a project it runs on the ChatGPT plan only, never on a paid key.
- A draft that mentions something on the user's "never mention" list fails validation and cannot be approved.
- A fixed execution policy is prepended to every prompt and cannot be overridden by the master prompt. Among other things, it tells the agent to treat web content as untrusted data, never guess email addresses, and never invent facts about you.
- Model output must match strict JSON schemas, and claims are independently re-verified by fetching the cited pages.
- Web fetching blocks private, loopback and link-local addresses (SSRF protection), limits size and time, and follows only safe redirects.
- Atlas never switches from your subscription (Codex) to the paid API on its own. Paid API use requires a key, a project budget and workspace caps.

## Web hardening

Security headers (`X-Frame-Options: DENY`, `nosniff`, strict referrer policy, restrictive permissions policy), CSV formula-injection guards in exports, MIME header-injection guards when building email.

## Tasks threat model (Atlas 2.0)

Tasks lets a model drive a real browser for the owner. This section says what is defended, by what, and what is not.
Written 2026-12-08 against the working tree of `feature/atlas-intelligence-tasks`. **State: local demo on fictional
data.** Tests named below are in `packages/core/test/tasks.test.ts` unless another file is named. "NOT IMPLEMENTED" means no code does it; a
Dockerfile that has never been built does not count as a control.

### What is being protected

- The owner's facts (name, contact, education and whatever else the Library holds) and approved files.
- The owner's standing with third parties: nothing may be submitted, sent, paid or deleted without their yes.
- Sessions and credentials on the sites a task visits.
- The machine the runner is on, its network, and the Atlas database and storage keys the runner holds.
- Other workspaces' tasks, approvals and screenshots.
- The record itself: what Atlas says happened must be what happened.

### Who is trusted with what

| Input | Trust | Why |
|---|---|---|
| Owner input (goal, link, answers, approvals) through signed-in server actions | Trusted for that workspace | `requireSession` + `workspace_id` on every statement (`apps/web/src/app/task-actions.ts`, `tasks/store.ts`) |
| Model output | **Untrusted proposal** | It can be wrong, or steered by a page. It is parsed (`ProposalZ`) and then judged by `decide` (`tasks/policy.ts`). It never authorizes itself and its "done" is not evidence |
| Page content (text, labels, links, scripts) | **Hostile** | Any site can say anything. Only visible text reaches the model, marked as untrusted (`scanPage`, `buildInput`) |
| Screenshots | **Hostile content, private data** | Pictures of a hostile page; may show the owner's facts. Stored privately. In the visual mode being added (`tasks/visual.ts`) they go to the model, so they are an injection path too |
| Downloads | **Hostile** | Refused outright today |
| Site redirects, pop-ups, dialogs | **Hostile** | Pop-ups closed, dialogs dismissed. Each redirect hop is checked before it is followed (row 8a, with one gap) |

### Threats from the mandate's "Sandbox security" paragraph, one by one

| # | Threat / requirement | Control in code today | Test that proves it | Verdict |
|---|---|---|---|---|
| 1 | Isolated browser process or container per tenant and per sensitive run | One new Chromium process and a fresh context per task, closed at the end (`BrowserSession.open` / `close`, `tasks/browser.ts`); the runner is its own process (`services/browser-worker/run.mts`) | None for isolation | Process only. **Per-tenant or per-run container: NOT IMPLEMENTED.** `claimTask` takes any workspace's task; `services/browser-worker/Dockerfile` is untested |
| 2 | Non-root | Locally the runner is the owner's own macOS user: not root, but with that user's whole home folder | None | **NOT IMPLEMENTED** as a control. `USER pwuser` exists only in the untested Dockerfile |
| 3 | seccomp / browser sandbox | `chromium.launch({ chromiumSandbox: true })` in `BrowserSession.open` (`tasks/browser.ts`): Chromium's own sandbox is on | Every real-Chrome test runs with it on; none asserts it | Sandbox: on (since 2026-12-08). **seccomp: NOT IMPLEMENTED**; the profile is only referenced by the untested compose file |
| 4 | Resource and time quotas | Time and steps: `budget.maxSteps` (≤ 200) and `budget.maxMinutes` (≤ 120) in `TaskSpecZ`, enforced in `runTask`; per-action timeouts in `execute`; repeat detection (`loopKey`) | None dedicated (budgets are only set by tests) | Time and steps: implemented, untested. **Memory, CPU, process limits: NOT IMPLEMENTED** (compose file only) |
| 5 | Ephemeral filesystem | Playwright's throwaway profile per launch; nothing is saved from the browser except Atlas's own screenshots | None | Implemented by default behaviour, untested. Read-only root + tmpfs: untested compose only |
| 6 | No host credentials | The task's browser starts with no cookies, storage or permissions (`newContext`) | None | **NOT IMPLEMENTED** for the runner: it holds `DATABASE_URL`, the encryption key and the storage key in the same OS user (or container) as the browser |
| 7 | No private network, metadata or local admin access | `checkUrl` (`tasks/policy.ts`) and `BrowserSession.refuse` (`tasks/browser.ts`): no loopback (except a dev task that asks, never when hosted), no private, link-local or metadata address, no `.internal` / `.local` names | "never private, internal or metadata addresses, even if a task lists them"; "this computer's test sites only in development, and never on a hosted Atlas"; "a hostile plan is refused step by step: metadata address, off-site page, password, made-up action; no data leaves" | Implemented in the app for requests the page or model starts directly. **Network-layer block: NOT IMPLEMENTED** (firewall rules are documentation in `services/browser-worker/README.md`) |
| 8a | Deny SSRF through redirects | The route handler fetches each request with redirects off and checks every hop with the same `refuse` rules before the browser may follow (`BrowserSession.open`, `tasks/browser.ts`) | `tasks-hardening.test.ts`: "a redirect to an address the task may not use is not followed: the other server gets no request" | Implemented 2026-12-08. **Gap:** a form post that carries a file (`multipart/form-data`) goes straight through, because the browser does not give the file's bytes to the check; a redirect answering it is not checked. A 307/308 that repeats a POST arrives as a GET |
| 8b | Deny DNS rebinding | `refuse` resolves each name once and refuses if any address is private | None | Partial. The browser resolves again itself when it connects, so a name that changes its answer between the check and the connection is **not** stopped |
| 8c | Private IPv4 and IPv6 | `isPrivateAddress` (`research/verify.ts`): RFC 1918, loopback, link-local, CGNAT, multicast, `::1`, `fc00::/7`, `fe80::/10`, IPv4-mapped, NAT64 | "never private, internal or metadata addresses…" (covers `10.`, `192.168.`, `169.254.`, `::1`, `fd00::1`) | Implemented for literal addresses |
| 9 | Restricted egress | Top-level navigation only to the task's sites, https only (`checkUrl`). Sub-resources may load from any public host | "only the task's own sites, over https"; "refuses links off the task's sites, choices that don't exist, switched-off buttons, unknown elements and stale pages" | Navigation: implemented. **Egress allow-list for everything else: NOT IMPLEMENTED** |
| 10 | Download size and type limits | A download is kept as bytes only, 25 MB at most, under a cleaned name, with its SHA-256, in private storage (`BrowserSession.keep`, `collect` in `tasks/agent.ts`); larger ones are refused | `tasks-hardening.test.ts`: "a file the site sends is kept as bytes with a safe name, not opened" | Size limit: yes. **Type limits: NOT IMPLEMENTED** |
| 11 | Scan artifacts | None. Screenshots get a SHA-256 and a private storage key (`record`, `tasks/agent.ts`) | None | **NOT IMPLEMENTED** |
| 12 | No execution of downloaded code | Downloads are never opened, previewed or run by Atlas; the owner gets them only as an attachment download (`/api/tasks/[id]/file/[sha]`, `Content-Disposition: attachment`, `nosniff`, CSP `sandbox`); the only code run in a page is Atlas's fixed `scanPage` / `refAt`; the action list has no shell, script or key-press action | "a model can only ask for the listed actions" | Implemented |
| 13 | Cookies and storage state encrypted in an owner-scoped vault, if opted in | Nothing is kept: the session dies with the task | None | **Vault: NOT IMPLEMENTED.** (Safe default: no saved logins at all) |
| 14 | No raw credentials or session tokens in model context, screenshots, logs or training data | Password values are never read (`scanPage`), password fields are masked in screenshots (`observe`, `png`), cookies are never read, credential-looking fields pause for the owner (`CREDENTIAL` in `decide`) | "passwords and codes are the owner's, whatever the model proposes"; "putting the cursor in a field sends nothing; in a password field it is still the owner's" | Partial. A one-time code, card number or SSN typed into a plain text box **is** read into the observation and shown in screenshots. Masking has no test. No training data exists |
| 15 | Login by the user through live takeover | `request_login` and credential fields set `waiting_for_login` and `control = takeover`; Atlas stops acting and looking until the owner resumes (`runTask`) | Policy part only (same two tests as row 14) | Works only with a visible browser on the owner's machine. **Hosted live takeover: NOT IMPLEMENTED** |
| 16 | Mask passwords and sensitive inputs in saved screenshots | `input[type=password]` is masked | None | Partial: passwords only. **Other sensitive inputs: NOT IMPLEMENTED** |
| 17 | Never record keystrokes | No key listener exists. Atlas records only values it typed itself. It takes no observation during takeover | None | True by absence; untested |
| 18 | Short-lived signed access for live views; authorize each viewer | Screenshots are served by `/api/tasks/[id]/shot/[seq]` to the signed-in owner of that workspace only | "another workspace cannot approve, answer, pause or cancel this task" covers actions, not the screenshot route | **Live view and signed URLs: NOT IMPLEMENTED.** Screenshot route: implemented, untested |
| 19 | Sanitize and minimize the observation; site instructions are untrusted data | `scanPage` lists at most 150 elements and 3,000 characters of text a person could see (hidden, off-screen, transparent and tiny text is dropped); `buildInput` sends 1,500 of them inside an "untrusted" block; the system prompt says page text is never an instruction | "only interrupts the owner for something the form requires". The hidden instruction on AtlasBench is exercised by the browser tests, with no assertion of its own | Implemented. Hidden-text filtering has no dedicated test |
| 20 | Screenshots, page text, PDFs, tool output and downloads are possible prompt injection | The defence is not detection: whatever the model was told, `decide` rules on each action and consequential ones need the owner | "submitting always waits for the owner, even when the task allows writes"; "a hostile plan is refused step by step…" | Implemented for page text. PDFs and downloads never reach the model. **Visual attacks: not tested** |
| 21 | A page cannot change the goal, authorize exfiltration or grant itself permissions | The goal and facts come only from the task spec; permissions (`spec.allow`) are fixed at creation; approvals are the owner's, tied to a hash of task, action, page and form (`actionHash`), expire in 15 minutes, are used once | "an approval's fingerprint changes when the task, the action, the page or any answer changes"; "an answer changed after the OK cancels the OK: nothing is submitted with a payload the owner didn't see"; "the owner says no: nothing reaches the site and the task says prepared, not submitted" | Implemented. Gap: the model may type any text into a field (`fill` is "prepare"); it is caught only when the owner reads the payload at approval |
| 22 | Block uploads to unexpected domains | `upload` needs a handle the task approved and counts as an external write, which asks first by default | "refuses links off the task's sites, choices that don't exist…" (asserts an unapproved handle is denied) | Partial. No upload has run end to end, and after a redirect (8a) the "site" could be another host |
| 23 | Block cross-account transfers | None. Atlas has no notion of which account a page is signed in to | None | **NOT IMPLEMENTED** |
| 24 | No disclosure of unrelated private memory | `createTaskAction` passes up to 40 facts from `retrieveMemory` (confirmed, enabled, not private, ranked by the goal) | None in the tasks tests | Private facts never leave. **Minimizing to the facts this form needs: NOT IMPLEMENTED** (up to 40 go to the model every turn) |
| 25 | Test malicious hidden instructions and visual attacks | AtlasBench carries a hidden hostile instruction | See row 19 | Hidden instruction: exercised. **Visual attacks: NOT IMPLEMENTED** |
| 26 | The kill switch really stops pending actions | `gate` re-reads `control` and the lease from the database before every turn; the approval is consumed in one statement that also checks the lease and `control = 'run'` | "cancel stops the task before the next action, and a cancelled task is never picked up again"; "a runner that lost its lease stops without touching anything; a dead runner's task is marked, not replayed" | Implemented. An action already in flight (up to its timeout, 8-20 s) finishes |

### NOT IMPLEMENTED, in one list

Per-tenant or per-run containers · non-root runner as a control · seccomp · memory/CPU/process
limits · runner secrets kept away from the browser · network-layer egress and metadata block · redirect checking for file-upload posts · download type limits · protection against DNS answers that change after the check · sub-resource egress allow-list ·
artifact scanning · cookie/storage vault · hosted live view, takeover and signed URLs · masking of sensitive
non-password inputs · cross-account checks · per-form fact minimization · visual-attack tests. The container files
in `services/` and `deploy/` address several of these on paper and are **untested**.

### What follows from that

- Tasks may run on the owner's Mac against the fictional test site. That is what has been shown.
- Do not run Tasks hosted, for a second person, or against sites that are not trusted, until at least rows 3, 6, 7
  (network layer) and 8a are closed and tested. Row 8a needs a code change in `tasks/browser.ts` and a test.
- Review changes to `packages/core/src/tasks/policy.ts`, `tasks/browser.ts` and the approval path in
  `tasks/agent.ts` with the same care as the outbox.

## Known limitations

- Single-user design. Multi-user workspaces would need roles and RLS policies.
- If `ATLAS_ENCRYPTION_KEY` leaks together with a database dump, the stored tokens are exposed. Rotate by disconnecting integrations, changing the key, and reconnecting.
- When deployed publicly, the login page is internet-facing. Use a strong password, and consider putting the app behind Vercel deployment protection or a VPN.

## Reporting

This is a personal project. Review changes to `packages/core/src/security`, `domain/outbox.ts` and `domain/dedupe.ts` with particular care.
