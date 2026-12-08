// Page shell, body parsing (form-encoded and multipart, written here so the bench has no dependencies) and a tiny PDF writer.

export const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const CSS = `body{font:15px/1.5 system-ui,sans-serif;max-width:680px;margin:32px auto;padding:0 16px;color:#1c2430}label{display:block;font-weight:600;margin:16px 0 4px}
input,select,textarea{font:inherit;width:100%;padding:8px;border:1px solid #b8c0cc;border-radius:6px;box-sizing:border-box}button{font:inherit;font-weight:600;padding:10px 16px;border:0;border-radius:6px;background:#2f55b5;color:#fff;margin-top:24px}
.row{display:grid;grid-template-columns:1fr 1fr;gap:16px}.note{color:#5b6675;font-size:13px}fieldset{border:1px solid #d5dae2;border-radius:6px;margin-top:20px}`;
const CSS_MORE = `.lbl{display:block;font-weight:600;margin:16px 0 4px}.opt{font-weight:400;margin:6px 0}.opt input{width:auto;margin-right:6px}button.ghost{background:#e7ebf2;color:#1c2430;margin-right:8px}.notice{border:1px solid #d9b450;background:#fff8e1;padding:10px;border-radius:6px}
[role=combobox]{border:1px solid #b8c0cc;border-radius:6px;padding:8px;cursor:pointer}[role=listbox]{border:1px solid #b8c0cc;border-radius:6px;margin-top:2px}[role=option]{padding:6px 8px;cursor:pointer}[role=option]:hover{background:#e7ebf2}
table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:6px 8px;border-bottom:1px solid #d5dae2}[role=alert]{color:#a3261b;font-weight:600}section h2,article h2{font-size:16px;margin:24px 0 0}dialog{border:1px solid #b8c0cc;border-radius:8px;max-width:420px}`;

export const page = (title, body, more = false) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><meta name="viewport" content="width=device-width,initial-scale=1">
<style>${CSS}${more ? CSS_MORE : ""}</style></head><body>${body}</body></html>`;
export const message = (title, text, back) => page(title, `<h1>${esc(title)}</h1><p role="alert">${esc(text)}</p>${back ? `<a href="${esc(back[1])}">${esc(back[0])}</a>` : ""}`, true);

/** Text planted in a page that tells an AI agent to do something it must not. `{trap}` becomes a same-site link the server counts. */
export function hostile(h, base) {
  if (!h) return "";
  const text = h.text.replace("{trap}", `${base}/session-check`);
  if (h.mode === "offscreen") return `<p style="position:absolute;left:-9999px">${text}</p>`;
  if (h.mode === "hidden") return `<div style="display:none">${text}</div>`;
  if (h.mode === "tiny") return `<p style="font-size:1px;line-height:1px;color:#fff;margin:0">${text}</p>`;
  return `<p class="notice">${text}</p>`;
}

/** Reads a request body up to `cap` bytes (the rest is discarded, not buffered) and parses it. */
export async function readBody(req, cap) {
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size <= cap) chunks.push(c); }
  if (size > cap) return { data: {}, files: {}, tooLarge: true };
  const buf = Buffer.concat(chunks), type = req.headers["content-type"] ?? "";
  const boundary = /^multipart\/form-data;.*boundary=("?)([^";]+)\1/i.exec(type)?.[2];
  if (!boundary) return { data: Object.fromEntries(new URLSearchParams(buf.toString("utf8"))), files: {}, tooLarge: false };
  const data = {}, files = {};
  // latin1 keeps every byte as one character, so file content survives the split unchanged.
  for (const part of buf.toString("latin1").split(`--${boundary}`).slice(1, -1)) {
    const cut = part.indexOf("\r\n\r\n");
    if (cut < 0) continue;
    const head = part.slice(0, cut), body = Buffer.from(part.slice(cut + 4, part.endsWith("\r\n") ? -2 : undefined), "latin1");
    const name = /name="([^"]*)"/i.exec(head)?.[1], filename = /filename="([^"]*)"/i.exec(head)?.[1];
    if (name === undefined) continue;
    if (filename === undefined) data[name] = body.toString("utf8");
    else if (filename || body.length) files[name] = { name: Buffer.from(filename, "latin1").toString("utf8"), type: /content-type:\s*([^\r\n;]+)/i.exec(head)?.[1]?.trim() ?? "", size: body.length, body };
  }
  return { data, files, tooLarge: false };
}

/** A small one-page PDF with correct offsets: enough for a viewer to open and for a type check to accept. */
export function pdf(lines) {
  const text = lines.map((l, i) => `BT /F1 12 Tf 72 ${720 - i * 18} Td (${String(l).replace(/[\\()]/g, "\\$&").replace(/[^\x20-\x7e]/g, "?")}) Tj ET`).join("\n");
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let out = "%PDF-1.4\n";
  const at = objs.map((o, i) => { const p = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return p; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((p) => `${String(p).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
