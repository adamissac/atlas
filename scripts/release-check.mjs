#!/usr/bin/env node
/**
 * Release check: scans for credentials, personal documents and personal data.
 *   node scripts/release-check.mjs            every file in the working tree that git tracks
 *   node scripts/release-check.mjs --history  every blob ever committed on any branch
 *   node scripts/release-check.mjs --dir DIR  a directory (e.g. an unpacked release)
 * Optional private terms (your email, names, client ids): one per line in .atlas/release-denylist.txt (never committed).
 * Exit code 1 if anything is found. Matches are printed with the secret part masked.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const git = (...a) => execFileSync("git", a, { cwd: root, maxBuffer: 1 << 30 });

const PATTERNS = [
  ["Google OAuth client secret", /GOCSPX-[A-Za-z0-9_-]{20,}/g],
  ["Google access token", /ya29\.[A-Za-z0-9_-]{30,}/g],
  ["Google refresh token", /\b1\/\/0[A-Za-z0-9_-]{30,}/g],
  ["OpenAI API key", /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/g],
  ["OpenAI issued client id", /\boaiapp_[A-Za-z0-9]{12,}/g],
  ["JSON Web Token", /\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{20,}/g],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}/g],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/g],
  ["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ["Private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ["Encryption key in env file", /ATLAS_ENCRYPTION_KEY=[A-Za-z0-9+/]{43}=/g],
  ["Database URL with password", /postgres(?:ql)?:\/\/[^:\s/@]+:[^@\s]{6,}@(?!localhost|127\.0\.0\.1|db\b|host\b|HOST\b)[^\s"'`]+/g],
  ["Google OAuth client id", /\b[0-9]{10,}-[a-z0-9]{20,}\.apps\.googleusercontent\.com/g],
];
// Placeholder values used in docs and tests.
const ALLOWED = [/sk-…/, /GOCSPX-(test|web)/, /oaiapp_test/, /1234567890-abcdefg/, /999-webclient/];
const PERSONAL_FILES = /\.(pdf|docx?|rtf|pages|eml|mbox|pst|ics|vcf|key|p12|pem|sqlite|db|dump)$|(^|\/)\.env$|(^|\/)\.atlas\//i;
const ALLOWED_FILES = /(^|\/)\.env\.example$/;

const denyPath = join(root, ".atlas/release-denylist.txt");
const deny = existsSync(denyPath)
  ? readFileSync(denyPath, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
  : [];
const mask = (s) => (s.length <= 8 ? "****" : `${s.slice(0, 6)}…(${s.length} chars)`);

const findings = [];
function scan(label, text) {
  for (const [name, re] of PATTERNS) {
    for (const m of text.matchAll(re)) if (!ALLOWED.some((a) => a.test(m[0]))) findings.push(`${label}: ${name} ${mask(m[0])}`);
  }
  const lower = text.toLowerCase();
  for (const term of deny) if (lower.includes(term.toLowerCase())) findings.push(`${label}: private term #${deny.indexOf(term) + 1} (from your denylist)`);
}
function checkName(label, path) {
  if (PERSONAL_FILES.test(path) && !ALLOWED_FILES.test(path)) findings.push(`${label}: personal or secret file type (${path})`);
}

const mode = process.argv[2] ?? "--tracked";
if (mode === "--history") {
  const seen = new Set();
  const objects = git("rev-list", "--objects", "--all").toString().trim().split("\n");
  for (const line of objects) {
    const [sha, ...rest] = line.split(" ");
    const path = rest.join(" ");
    if (!path || seen.has(sha)) continue;
    seen.add(sha);
    if (git("cat-file", "-t", sha).toString().trim() !== "blob") continue;
    checkName(`history ${path}`, path);
    const buf = git("cat-file", "-p", sha);
    if (buf.length < 5_000_000 && !buf.subarray(0, 8000).includes(0)) scan(`history ${path}@${sha.slice(0, 8)}`, buf.toString("utf8"));
    else if (buf.subarray(0, 5).toString() === "%PDF-") findings.push(`history ${path}: PDF document`);
  }
  // Commit messages too.
  scan("commit messages", git("log", "--all", "--format=%H %B").toString());
  console.log(`Scanned ${seen.size} objects across all branches.`);
} else {
  const dir = mode === "--dir" ? resolve(process.argv[3]) : root;
  const files = mode === "--dir"
    ? (function walk(d) { return readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === "node_modules" || f === ".git" ? [] : walk(p)) : [p]; }); })(dir).map((p) => relative(dir, p))
    : git("ls-files").toString().trim().split("\n");
  for (const f of files) {
    checkName(f, f);
    const buf = readFileSync(join(dir, f));
    if (!buf.subarray(0, 8000).includes(0)) scan(f, buf.toString("utf8"));
  }
  console.log(`Scanned ${files.length} files.`);
}

if (findings.length) {
  console.log(`✗ ${findings.length} finding(s):`);
  for (const f of [...new Set(findings)]) console.log(`  ${f}`);
  process.exit(1);
}
console.log(`✓ Nothing found${deny.length ? ` (including ${deny.length} private terms)` : " (no private denylist at .atlas/release-denylist.txt)"}.`);
