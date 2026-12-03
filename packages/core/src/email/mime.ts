import { randomBytes } from "node:crypto";
import type { OutgoingMessage } from "./types";

/** RFC 2047 encode a header value when it contains non-ASCII. */
export function encodeHeader(v: string) {
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7F]*$/.test(v)) return v.replace(/[\r\n]+/g, " ");
  return `=?UTF-8?B?${Buffer.from(v.replace(/[\r\n]+/g, " "), "utf8").toString("base64")}?=`;
}

function wrap76(b64: string) {
  return b64.replace(/.{1,76}/g, "$&\r\n").trimEnd();
}

function sanitizeAddress(a: string) {
  if (/[\r\n]/.test(a)) throw new Error("Invalid address");
  return a.trim();
}

/** Build an RFC 5322 message with real attachment bytes (base64) as multipart/mixed. */
/** The X-Atlas-Id value for a message: Atlas's Message-ID without brackets or line breaks. */
export const atlasIdOf = (rfcMessageId: string) => rfcMessageId.replace(/[<>\s]/g, "");

export function buildMime(m: OutgoingMessage): string {
  const boundary = `atlas_${randomBytes(12).toString("hex")}`;
  const from = m.fromName ? `${encodeHeader(m.fromName)} <${sanitizeAddress(m.from)}>` : sanitizeAddress(m.from);
  const headers = [
    `From: ${from}`,
    `To: ${sanitizeAddress(m.to)}`,
    `Subject: ${encodeHeader(m.subject)}`,
    `Message-ID: ${m.rfcMessageId}`,
    `X-Atlas-Id: ${atlasIdOf(m.rfcMessageId)}`,
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
  ];
  if (m.inReplyTo) headers.push(`In-Reply-To: ${m.inReplyTo}`);
  if (m.references) headers.push(`References: ${m.references}`);

  const textPart = [
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrap76(Buffer.from(m.bodyText.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64")),
  ].join("\r\n");

  if (!m.attachments.length) {
    return [...headers, textPart].join("\r\n");
  }
  const parts = [textPart];
  for (const a of m.attachments) {
    const name = encodeHeader(a.filename.replace(/"/g, ""));
    parts.push(
      [
        `Content-Type: ${a.mimeType}; name="${name}"`,
        `Content-Disposition: attachment; filename="${name}"`,
        "Content-Transfer-Encoding: base64",
        "",
        wrap76(a.data.toString("base64")),
      ].join("\r\n"),
    );
  }
  return [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    ...parts.map((p) => `--${boundary}\r\n${p}`),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

export const toBase64Url = (s: string) => Buffer.from(s, "utf8").toString("base64url");

export function newRfcMessageId(key: string, domain = "atlas.local") {
  return `<atlas.${key}@${domain}>`;
}
