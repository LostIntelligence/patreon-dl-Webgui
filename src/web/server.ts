import express, { type Response } from "express";
import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import PatreonDownloader, { WebServer } from "patreon-dl";
import DownloaderConsoleLogger from "../main/DownloaderConsoleLogger";
import PatreonPageAnalyzer from "../main/PatreonPageAnalyzer";
import { PATREON_URL } from "../common/PatreonConstants";

const port = Number(process.env.PORT || 3000);
const contentPort = Number(process.env.CONTENT_PORT || 8080);
const dataPath = process.env.DATA_PATH || "/data";
const webToken = process.env.WEB_TOKEN;
const defaultUserAgent =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36 Edg/119.0.0.0";
const publicDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");

if (!webToken) {
  throw new Error("WEB_TOKEN must be set before starting the web server.");
}
if (webToken.length < 24) {
  throw new Error("WEB_TOKEN must be at least 24 characters long.");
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

app.use("/api", (request, response, next) => {
  if (request.headers.authorization !== `Bearer ${webToken}`) {
    response.status(401).json({ error: "Invalid access token" });
    return;
  }
  next();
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
const eventClients = new Set<Response>();

function publish(type: string, payload: unknown) {
  const message = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of eventClients) {
    client.write(message);
  }
}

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
    const result = await fetch(currentURL, {
      headers: {
        accept: "text/html,application/xhtml+xml",
        cookie,
        "user-agent": defaultUserAgent
      },
      redirect: "manual"
    });
    if (result.status >= 300 && result.status < 400) {
      const location = result.headers.get("location");
      if (!location) {
        throw new Error(`Patreon returned redirect status ${result.status} without a location.`);
      }
      currentURL = new URL(location, currentURL).toString();
      continue;
    }
    if (!result.ok) {
      throw new Error(`Patreon returned HTTP ${result.status}. Check the URL and session cookie.`);
    }
    const contentType = result.headers.get("content-type") || "";
    if (!contentType.includes("text/html")) {
      throw new Error("The requested Patreon page did not return HTML.");
    }
    return { html: await result.text(), finalURL: currentURL };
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

app.post("/api/analyze", async (request, response) => {
  try {
    const url = new URL(String(request.body?.url || PATREON_URL));
    if (!isPatreonHost(url.hostname)) {
      response.status(400).json({ error: "Only Patreon URLs are allowed." });
      return;
    }
    const cookie = String(request.body?.cookie || "").trim();
    if (cookie.length > 16_384 || /[\r\n]/.test(cookie)) {
      response.status(400).json({ error: "Cookie header is invalid or too large." });
      return;
    }
    const { html, finalURL } = await fetchPatreonHTML(url.toString(), cookie);
    const analysis = await PatreonPageAnalyzer.analyze(html, new AbortController().signal, {
      proxy: null,
      userAgent: defaultUserAgent,
      cookie
    });
    if (analysis.status !== "complete") {
      response.status(422).json({ error: "Patreon did not return analyzable page data. Check the URL and cookie, then retry." });
      return;
    }
    const targetURL = analysis.normalizedURL || finalURL;
    const description = analysis.target?.description || "Patreon page";
    const bootstrapData = getBootstrapData(analysis, targetURL);
    currentAnalysis = { targetURL, cookie, userAgent: defaultUserAgent, description, bootstrapData };
    response.json({
      targetURL,
      description,
      tiers: analysis.tiers || [],
      cookieFound: cookie.length > 0
    });
  } catch (error) {
    response.status(422).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.get("/api/events", (request, response) => {
  response.setHeader("Content-Type", "text/event-stream");
  response.setHeader("Cache-Control", "no-cache");
  response.setHeader("Connection", "keep-alive");
  response.flushHeaders();
  eventClients.add(response);
  response.write(`event: status\ndata: ${JSON.stringify({ downloading: !!activeAbortController })}\n\n`);
  request.on("close", () => eventClients.delete(response));
});

app.post("/api/download", async (_request, response) => {
  if (activeAbortController) {
    response.status(409).json({ error: "A download is already running." });
    return;
  }
  if (!currentAnalysis) {
    response.status(400).json({ error: "Analyze a Patreon page before starting a download." });
    return;
  }
  const abortController = new AbortController();
  activeAbortController = abortController;
  const logger = new DownloaderConsoleLogger();
  logger.on("message", (message) => publish("log", message));
  publish("status", { downloading: true });
  response.status(202).json({ accepted: true });

  try {
    const downloader = await PatreonDownloader.getInstance(currentAnalysis.bootstrapData as never, {
      cookie: currentAnalysis.cookie,
      outDir: path.join(dataPath, "downloads"),
      request: { userAgent: currentAnalysis.userAgent },
      logger
    });
    await downloader.start({ signal: abortController.signal });
    publish("complete", { aborted: abortController.signal.aborted, error: null });
  } catch (error) {
    publish("complete", {
      aborted: abortController.signal.aborted,
      error: error instanceof Error ? error.message : String(error)
    });
  } finally {
    logger.removeAllListeners();
    activeAbortController = null;
    publish("status", { downloading: false });
  }
});

app.post("/api/abort", (_request, response) => {
  activeAbortController?.abort();
  response.json({ accepted: true });
});

async function start() {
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

  const server = app.listen(port, "0.0.0.0", () => {
    console.log(`Web app listening on port ${port}`);
  });
  const shutdown = async () => {
    activeAbortController?.abort();
    eventClients.forEach((client) => client.end());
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