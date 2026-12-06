import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync
} from "node:fs";
import path from "node:path";

const maxFileSize = 10 * 1024 * 1024;
const backupCount = 3;

function sanitizeString(value: string) {
  if (
    /\b(?:session_id|identity|patreon_device_id|__cf_bm|patreon_locale_code|patreon_location_country_code)\s*=/i.test(
      value
    )
  ) {
    return "[cookie-bearing content redacted]";
  }
  return value
    .replace(/https?:\/\/[^\s<>"']+/gi, (candidate) => {
      const trailingPunctuation = candidate.match(/[),.;!?]+$/)?.[0] || "";
      const urlText = trailingPunctuation ?
        candidate.slice(0, -trailingPunctuation.length)
      : candidate;
      try {
        const url = new URL(urlText);
        return `${url.origin}${url.pathname}${trailingPunctuation}`;
      } catch {
        return "[URL redacted]";
      }
    })
    .replace(/\b(cookie|set-cookie|authorization)\s*[:=]\s*[^,\r\n]*/gi, "$1=[redacted]")
    .replace(/\bbearer\s+\S+/gi, "Bearer [redacted]")
    .replace(
      /\b(session_id|identity|patreon_device_id|__cf_bm|access_token|refresh_token|auth_token)\s*=\s*[^;\s,]+/gi,
      "$1=[redacted]"
    )
    .slice(0, 4000);
}

function sanitize(value: unknown, key?: string): unknown {
  if (key && /(cookie|authorization|password|token|secret|body|headers)/i.test(key)) {
    return "[redacted]";
  }
  if (typeof value === "string") {
    return sanitizeString(value);
  }
  if (value instanceof Error) {
    return {
      name: sanitizeString(value.name),
      message: sanitizeString(value.message)
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitize(item));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, entryValue]) => [
        entryKey,
        sanitize(entryValue, entryKey)
      ])
    );
  }
  return value;
}

export default class DiagnosticFileLogger {
  constructor(
    private readonly filePath: string,
    private readonly enabled: boolean
  ) {}

  initialize() {
    if (!this.enabled) {
      return;
    }

    mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    for (let index = 0; index <= backupCount; index += 1) {
      const file = index === 0 ? this.filePath : `${this.filePath}.${index}`;
      if (existsSync(file)) {
        chmodSync(file, 0o600);
      }
    }
    this.log("diagnostics.started", { maxFileSize, backupCount });
  }

  log(event: string, details: Record<string, unknown> = {}) {
    if (!this.enabled) {
      return;
    }

    const line = `${JSON.stringify({
      timestamp: new Date().toISOString(),
      event,
      details: sanitize(details)
    })}\n`;
    this.rotateIfNeeded(Buffer.byteLength(line));
    appendFileSync(this.filePath, line, { encoding: "utf8", mode: 0o600 });
  }

  private rotateIfNeeded(nextLineSize: number) {
    if (
      !existsSync(this.filePath) ||
      statSync(this.filePath).size + nextLineSize <= maxFileSize
    ) {
      return;
    }

    rmSync(`${this.filePath}.${backupCount}`, { force: true });
    for (let index = backupCount - 1; index >= 1; index -= 1) {
      const source = `${this.filePath}.${index}`;
      if (existsSync(source)) {
        renameSync(source, `${this.filePath}.${index + 1}`);
      }
    }
    renameSync(this.filePath, `${this.filePath}.1`);
  }
}
