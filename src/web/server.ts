import express, { type Response } from "express";
import path from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import PatreonDownloader, {
  getDefaultDownloaderOptions,
  DateTime,
  WebServer,
  type DownloaderOptions
} from "patreon-dl";
import DiagnosticFileLogger from "../main/DiagnosticFileLogger";
import DownloaderConsoleLogger from "../main/DownloaderConsoleLogger";
import PatreonPageAnalyzer from "../main/PatreonPageAnalyzer";
import { PATREON_URL } from "../common/PatreonConstants";

const port = Number(process.env.PORT || 3000);
const contentPort = Number(process.env.CONTENT_PORT || 8080);
const dataPath = process.env.DATA_PATH || "/data";
const configPath = path.join(dataPath, "downloader-options.json");
const diagnosticLogger = new DiagnosticFileLogger(
  path.join(dataPath, "logs", "patreon-dl-debug.log"),
  process.env.DEBUG_LOGGING === "true"
);
const authMode = process.env.AUTH_MODE || "password";
const webPassword = process.env.WEB_PASSWORD;
const secureCookies = process.env.COOKIE_SECURE === "true";
const sessionCookieName = "patreon_dl_session";
const sessionLifetimeMs = 12 * 60 * 60 * 1000;
const defaultUserAgent =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36 Edg/119.0.0.0";
const publicDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");

if (authMode !== "password" && authMode !== "none") {
  throw new Error('AUTH_MODE must be either "password" or "none".');
}
if (authMode === "password" && !webPassword) {
  throw new Error("WEB_PASSWORD must be set when AUTH_MODE=password.");
}
if (authMode === "password" && webPassword!.length < 12) {
  throw new Error("WEB_PASSWORD must be at least 12 characters long.");
}
if (
  !Number.isInteger(contentPort) ||
  contentPort < 1024 ||
  contentPort > 65535 ||
  contentPort === port
) {
  throw new Error("CONTENT_PORT must be a valid port from 1024 to 65535, different from PORT.");
}

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(publicDirectory));

const sessions = new Map<string, number>();
const loginFailures = new Map<string, { count: number; resetAt: number }>();
const eventClients = new Map<Response, string>();

function readSessionId(request: express.Request) {
  const cookieHeader = request.headers.cookie || "";
  const cookie = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${sessionCookieName}=`));
  return cookie?.slice(sessionCookieName.length + 1) || "";
}

function isAuthenticated(request: express.Request) {
  const sessionId = readSessionId(request);
  const expiresAt = sessions.get(sessionId);
  if (!expiresAt) return false;
  if (expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    return false;
  }
  return true;
}

function setSessionCookie(response: Response, sessionId: string, maxAgeSeconds: number) {
  const secureAttribute = secureCookies ? "; Secure" : "";
  response.setHeader(
    "Set-Cookie",
    `${sessionCookieName}=${sessionId}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secureAttribute}`
  );
}

app.get("/api/auth/session", (request, response) => {
  response.json({
    authenticated: authMode === "none" || isAuthenticated(request),
    authRequired: authMode === "password"
  });
});

app.post("/api/auth/login", (request, response) => {
  if (authMode === "none") {
    response.status(409).json({ error: "Password login is disabled." });
    return;
  }
  const clientAddress = request.ip || request.socket.remoteAddress || "unknown";
  const now = Date.now();
  const failure = loginFailures.get(clientAddress);
  if (failure && failure.resetAt > now && failure.count >= 8) {
    response.status(429).json({ error: "Too many login attempts. Try again in 15 minutes." });
    return;
  }
  const suppliedPassword = String(request.body?.password || "");
  const expectedHash = createHash("sha256").update(webPassword!).digest();
  const suppliedHash = createHash("sha256").update(suppliedPassword).digest();
  if (!timingSafeEqual(expectedHash, suppliedHash)) {
    const currentFailure = failure && failure.resetAt > now ? failure : { count: 0, resetAt: now + 15 * 60 * 1000 };
    currentFailure.count += 1;
    loginFailures.set(clientAddress, currentFailure);
    response.status(401).json({ error: "Incorrect password." });
    return;
  }
  loginFailures.delete(clientAddress);
  const sessionId = randomBytes(32).toString("hex");
  sessions.set(sessionId, now + sessionLifetimeMs);
  setSessionCookie(response, sessionId, sessionLifetimeMs / 1000);
  response.json({ authenticated: true });
});

app.post("/api/auth/logout", (request, response) => {
  if (authMode === "none") {
    response.json({ authenticated: true });
    return;
  }
  const sessionId = readSessionId(request);
  sessions.delete(sessionId);
  for (const [client, clientSessionId] of eventClients) {
    if (clientSessionId === sessionId) {
      client.write(`event: authExpired\ndata: {}\n\n`);
      client.end();
      eventClients.delete(client);
    }
  }
  setSessionCookie(response, "", 0);
  response.json({ authenticated: false });
});

app.use("/api", (request, response, next) => {
  if (authMode === "none" || isAuthenticated(request)) {
    next();
    return;
  }
  response.status(401).json({ error: "Sign in to continue." });
});

let currentAnalysis: {
  targetURL: string;
  cookie: string;
  userAgent: string;
  description: string;
  bootstrapData: Record<string, unknown>;
} | null = null;
let activeAbortController: AbortController | null = null;
let contentServer: WebServer | null = null;

type SavedDownloaderOptions = Omit<DownloaderOptions, "cookie" | "logger">;

async function loadDownloaderOptions(): Promise<SavedDownloaderOptions> {
  try {
    const stored = JSON.parse(await readFile(configPath, "utf8")) as DownloaderOptions;
    const { cookie: _cookie, logger: _logger, ...options } = {
      ...getDefaultDownloaderOptions(),
      ...stored,
      outDir: path.join(dataPath, "downloads")
    };
    return options;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
    const { cookie: _cookie, logger: _logger, ...options } =
      getDefaultDownloaderOptions();
    options.outDir = path.join(dataPath, "downloads");
    return options;
  }
}

function publish(type: string, payload: unknown) {
  const message = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of eventClients.keys()) {
    client.write(message);
  }
}

const sessionExpiryTimer =
  authMode === "password" ?
    setInterval(() => {
      const now = Date.now();
      for (const [client, sessionId] of eventClients) {
        const expiresAt = sessions.get(sessionId);
        if (!expiresAt || expiresAt <= now) {
          client.write(`event: authExpired\ndata: {}\n\n`);
          client.end();
          eventClients.delete(client);
          sessions.delete(sessionId);
        }
      }
    }, 60_000)
  : null;
sessionExpiryTimer?.unref();

function isPatreonHost(hostname: string) {
  const host = hostname.toLowerCase();
  const customHosts = (process.env.ALLOWED_PATREON_HOSTS || "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  return (
    host === "patreon.com" ||
    host.endsWith(".patreon.com") ||
    customHosts.includes(host)
  );
}

function getSafeURLDetails(url: string) {
  const parsedURL = new URL(url);
  return {
    host: parsedURL.hostname,
    path: parsedURL.pathname
  };
}

async function fetchPatreonHTML(url: string, cookie: string) {
  let currentURL = url;
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    const parsedURL = new URL(currentURL);
    if (
      !["http:", "https:"].includes(parsedURL.protocol) ||
      !isPatreonHost(parsedURL.hostname)
    ) {
      throw new Error("Only Patreon URLs are allowed.");
    }
    const requestStartedAt = Date.now();
    diagnosticLogger.log("patreon.request.started", {
      ...getSafeURLDetails(currentURL),
      redirectCount: redirects
    });
    const result = await fetch(currentURL, {
      headers: {
        accept: "text/html,application/xhtml+xml",
        cookie,
        "user-agent": defaultUserAgent
      },
      redirect: "manual"
    });
    const contentType = result.headers.get("content-type") || "";
    diagnosticLogger.log("patreon.response.received", {
      ...getSafeURLDetails(currentURL),
      status: result.status,
      contentType,
      cfMitigated: result.headers.get("cf-mitigated"),
      cfRay: result.headers.get("cf-ray"),
      durationMs: Date.now() - requestStartedAt
    });
    if (result.status >= 300 && result.status < 400) {
      const location = result.headers.get("location");
      if (!location) {
        throw new Error(`Patreon returned redirect status ${result.status} without a location.`);
      }
      const redirectedURL = new URL(location, currentURL).toString();
      diagnosticLogger.log("patreon.redirect.following", {
        from: getSafeURLDetails(currentURL),
        to: getSafeURLDetails(redirectedURL),
        status: result.status
      });
      currentURL = redirectedURL;
      continue;
    }
    if (!result.ok) {
      if (result.headers.get("cf-mitigated")?.toLowerCase() === "challenge") {
        const cfRay = result.headers.get("cf-ray");
        const rayMessage = cfRay ? ` Cloudflare Ray ID: ${cfRay}.` : "";
        throw new Error(
          `Patreon returned HTTP ${result.status} with a Cloudflare challenge. ` +
            `This is separate from membership access; the server request was blocked before page analysis.${rayMessage}`
        );
      }
      throw new Error(`Patreon returned HTTP ${result.status}. Check the URL and session cookie.`);
    }
    if (!contentType.includes("text/html")) {
      throw new Error("The requested Patreon page did not return HTML.");
    }
    const html = await result.text();
    diagnosticLogger.log("patreon.response.body_read", {
      ...getSafeURLDetails(currentURL),
      byteLength: Buffer.byteLength(html)
    });
    return { html, finalURL: currentURL };
  }
  throw new Error("Patreon redirected too many times.");
}

function getBootstrapData(
  analysis: Exclude<Awaited<ReturnType<typeof PatreonPageAnalyzer.analyze>>, { status: "bootstrapNotFound" }>,
  targetURL: string
) {
  const target = analysis.target;
  if (!target) {
    throw new Error("No supported download target was found on this page.");
  }

  switch (target.type) {
    case "post":
      return {
        type: "post",
        targetURL,
        postFetch: { type: "single", postId: target.postId }
      };
    case "postsByUser":
      return {
        type: "post",
        targetURL,
        postFetch: {
          type: "byUser",
          vanity: target.vanity,
          campaignId: analysis.campaignId || undefined
        }
      };
    case "postsByUserId":
      return {
        type: "post",
        targetURL,
        postFetch: {
          type: "byUserId",
          userId: target.userId,
          campaignId: analysis.campaignId || undefined
        }
      };
    case "postsByCollection":
      return {
        type: "post",
        targetURL,
        postFetch: {
          type: "byCollection",
          collectionId: target.collectionId,
          campaignId: analysis.campaignId || undefined,
          filters: { collection_id: target.collectionId }
        }
      };
    case "product":
      return {
        type: "product",
        targetURL,
        productFetch: { type: "single", productId: target.productId }
      };
    case "shop":
      return {
        type: "product",
        targetURL,
        productFetch: {
          type: "byShop",
          vanity: target.vanity,
          campaignId: analysis.campaignId || undefined
        }
      };
    default:
      throw new Error("This Patreon page type is not supported for downloading.");
  }
}

app.get("/api/session", (_request, response) => {
  response.json({
    contentPort,
    hasAnalysis: !!currentAnalysis,
    analysisDescription: currentAnalysis?.description || null,
    analysisTargetURL: currentAnalysis?.targetURL || null,
    cookieFound: !!currentAnalysis?.cookie,
    downloading: !!activeAbortController
  });
});

app.get("/api/config", async (_request, response) => {
  try {
    const options = await loadDownloaderOptions();
    response.json({ options });
  } catch (error) {
    response.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.put("/api/config", async (request, response) => {
  try {
    const submitted = request.body?.options;
    if (!submitted || typeof submitted !== "object" || Array.isArray(submitted)) {
      response.status(400).json({ error: "Options must be a JSON object." });
      return;
    }
    const { cookie: _cookie, logger: _logger, ...options } = {
      ...getDefaultDownloaderOptions(),
      ...submitted,
      outDir: path.join(dataPath, "downloads")
    } as DownloaderOptions;
    if (
      options.request &&
      (typeof options.request !== "object" || Array.isArray(options.request))
    ) {
      response.status(400).json({ error: 'The "request" setting must be an object.' });
      return;
    }
    if (
      options.include &&
      (typeof options.include !== "object" || Array.isArray(options.include))
    ) {
      response.status(400).json({ error: 'The "include" setting must be an object.' });
      return;
    }
    await writeFile(configPath, `${JSON.stringify(options, null, 2)}\n`, "utf8");
    response.json({ success: true });
  } catch (error) {
    response.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/analyze", async (request, response) => {
  let stage = "parse_url";
  let safeRequestURL: ReturnType<typeof getSafeURLDetails> | null = null;
  try {
    const url = new URL(String(request.body?.url || PATREON_URL));
    const requestURLDetails = getSafeURLDetails(url.toString());
    safeRequestURL = requestURLDetails;
    if (!isPatreonHost(url.hostname)) {
      diagnosticLogger.log("analysis.rejected", {
        reason: "unsupported_host",
        host: url.hostname
      });
      response.status(400).json({ error: "Only Patreon URLs are allowed." });
      return;
    }
    const cookie = String(request.body?.cookie || "").trim();
    if (cookie.length > 16_384 || /[\r\n]/.test(cookie)) {
      diagnosticLogger.log("analysis.rejected", {
        reason: "invalid_cookie_header",
        invalidHeaderLength: cookie.length
      });
      response.status(400).json({ error: "Cookie header is invalid or too large." });
      return;
    }
    diagnosticLogger.log("analysis.request.received", {
      ...requestURLDetails,
      patreonSessionProvided: cookie.length > 0
    });
    stage = "fetch_patreon_page";
    const { html, finalURL } = await fetchPatreonHTML(url.toString(), cookie);
    stage = "analyze_patreon_page";
    const analysis = await PatreonPageAnalyzer.analyze(html, new AbortController().signal, {
      proxy: null,
      userAgent: defaultUserAgent,
      cookie,
      currentURL: finalURL,
      diagnosticLog: (event, details) =>
        diagnosticLogger.log(`analyzer.${event}`, details)
    });
    if (analysis.status !== "complete") {
      diagnosticLogger.log("analysis.target_not_identified", {
        ...getSafeURLDetails(finalURL),
        status: analysis.status
      });
      response.status(422).json({ error: "Patreon did not return analyzable page data. Check the URL and cookie, then retry." });
      return;
    }
    stage = "prepare_download_target";
    const targetURL = analysis.normalizedURL || finalURL;
    const description = analysis.target?.description || "Patreon page";
    const bootstrapData = getBootstrapData(analysis, targetURL);
    diagnosticLogger.log("analysis.completed", {
      ...getSafeURLDetails(targetURL),
      targetType: analysis.target?.type || null
    });
    currentAnalysis = { targetURL, cookie, userAgent: defaultUserAgent, description, bootstrapData };
    response.json({
      targetURL,
      description,
      tiers: analysis.tiers || [],
      cookieFound: cookie.length > 0
    });
  } catch (error) {
    diagnosticLogger.log("analysis.failed", {
      stage,
      request: safeRequestURL,
      error
    });
    response.status(422).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.get("/api/events", (request, response) => {
  response.setHeader("Content-Type", "text/event-stream");
  response.setHeader("Cache-Control", "no-cache");
  response.setHeader("Connection", "keep-alive");
  response.flushHeaders();
  eventClients.set(response, readSessionId(request));
  response.write(`event: status\ndata: ${JSON.stringify({ downloading: !!activeAbortController })}\n\n`);
  request.on("close", () => eventClients.delete(response));
});

app.post("/api/download", async (_request, response) => {
  if (activeAbortController) {
    diagnosticLogger.log("download.rejected", { reason: "already_running" });
    response.status(409).json({ error: "A download is already running." });
    return;
  }
  if (!currentAnalysis) {
    diagnosticLogger.log("download.rejected", { reason: "no_analyzed_target" });
    response.status(400).json({ error: "Analyze a Patreon page before starting a download." });
    return;
  }
  const downloadStartedAt = Date.now();
  diagnosticLogger.log("download.started", {
    ...getSafeURLDetails(currentAnalysis.targetURL)
  });
  const abortController = new AbortController();
  activeAbortController = abortController;
  const logger = new DownloaderConsoleLogger();
  logger.on("message", (message) => {
    diagnosticLogger.log("download.log_message", {
      level: message.level,
      text: message.text
    });
    publish("log", message);
  });
  publish("status", { downloading: true });
  response.status(202).json({ accepted: true });

  try {
    const savedOptions = await loadDownloaderOptions();
    const downloaderOptions = {
      ...savedOptions,
      cookie: currentAnalysis.cookie,
      outDir: path.join(dataPath, "downloads"),
      request: { ...savedOptions.request, userAgent: currentAnalysis.userAgent },
      logger
    };
    for (const dateRange of [
      downloaderOptions.include?.postsPublished,
      downloaderOptions.include?.productsPublished
    ]) {
      if (typeof dateRange?.after === "string") {
        dateRange.after = DateTime.from(dateRange.after);
      }
      if (typeof dateRange?.before === "string") {
        dateRange.before = DateTime.from(dateRange.before);
      }
    }
    const downloader = await PatreonDownloader.getInstance(
      currentAnalysis.bootstrapData as never,
      downloaderOptions
    );
    await downloader.start({ signal: abortController.signal });
    diagnosticLogger.log("download.succeeded", {
      aborted: abortController.signal.aborted
    });
    publish("complete", { aborted: abortController.signal.aborted, error: null });
  } catch (error) {
    diagnosticLogger.log("download.failed", { error });
    publish("complete", {
      aborted: abortController.signal.aborted,
      error: error instanceof Error ? error.message : String(error)
    });
  } finally {
    logger.removeAllListeners();
    activeAbortController = null;
    publish("status", { downloading: false });
    diagnosticLogger.log("download.finished", {
      aborted: abortController.signal.aborted,
      durationMs: Date.now() - downloadStartedAt
    });
  }
});

app.post("/api/abort", (_request, response) => {
  diagnosticLogger.log("download.abort_requested", {
    active: !!activeAbortController
  });
  activeAbortController?.abort();
  response.json({ accepted: true });
});

async function start() {
  diagnosticLogger.initialize();
  diagnosticLogger.log("application.started", {
    port,
    contentPort,
    authMode,
    debugLoggingEnabled: process.env.DEBUG_LOGGING === "true"
  });
  const downloadsPath = path.join(dataPath, "downloads");
  const databaseDirectory = path.join(downloadsPath, ".patreon-dl");
  const databasePath = path.join(databaseDirectory, "db.sqlite");
  await mkdir(databaseDirectory, { recursive: true });
  try {
    await writeFile(databasePath, "", { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
  }

  contentServer = new WebServer({
    dataDir: downloadsPath,
    port: contentPort
  });
  await contentServer.start();
  console.log(`Content server listening on port ${contentPort}`);
  if (authMode === "none") {
    console.warn("WARNING: AUTH_MODE=none; anyone who can reach the web port can control downloads and settings.");
  }

  const server = app.listen(port, "0.0.0.0", () => {
    console.log(`Web app listening on port ${port}`);
  });
  const shutdown = async () => {
    activeAbortController?.abort();
    for (const client of eventClients.keys()) client.end();
    eventClients.clear();
    await contentServer?.stop();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

void start().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});