import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { Command, InvalidArgumentError, Option } from "commander";
import { crawl, CrawlConfigError, type CrawlIssue, type RenderMode } from "./crawler.js";
import { createWriter, OutputPathError, type OutputFormat } from "./output.js";
import { NoHealthyProxyError, parseProxyList } from "./proxies.js";
import { RenderUnavailableError } from "./render.js";
import { startUiServer, type UiServer } from "./ui/server.js";
import { DEFAULT_USER_AGENT, VERSION } from "./version.js";

export interface CliIo {
  out: (line: string) => void;
  err: (line: string) => void;
  env: NodeJS.ProcessEnv;
  /** Lets the caller stop the crawl, wired to Ctrl+C by the real CLI */
  signal?: AbortSignal;
  /** Opens a URL in the browser; defaults to the system browser */
  openUrl?: (url: string) => void;
}

export const DEFAULT_UI_PORT = 7357;

/** Opens a URL in the default browser. Failures are ignored; the URL is printed anyway. */
export const openInBrowser = (url: string): void => {
  // Only ever called with the local interface address, never with outside input
  if (!/^http:\/\/127\.0\.0\.1:\d+\/$/.test(url)) return;
  const [command, args, verbatim] =
    process.platform === "win32"
      ? (["cmd", ["/c", "start", '""', url], true] as const)
      : process.platform === "darwin"
        ? (["open", [url], false] as const)
        : (["xdg-open", [url], false] as const);
  try {
    const child = spawn(command, [...args], { detached: true, stdio: "ignore", windowsVerbatimArguments: verbatim });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // No browser opener available, the printed URL is enough
  }
};

// Exit codes: 0 done, 1 the crawl failed, 2 bad input
export const EXIT = { ok: 0, failed: 1, usage: 2 } as const;

const MAX_PROXY_FILE_BYTES = 1024 * 1024;

const wholeNumber =
  (name: string, min: number, max: number) =>
  (value: string): number => {
    if (!/^\d+$/.test(value.trim())) throw new InvalidArgumentError(`${name} must be a whole number`);
    const n = Number(value);
    if (n < min || n > max) throw new InvalidArgumentError(`${name} must be from ${min} to ${max}`);
    return n;
  };

const collect = (value: string, previous: string[] = []): string[] => [...previous, value];

const loadProxies = async (file: string | undefined, env: NodeJS.ProcessEnv): Promise<{ proxies: string[]; errors: string[] }> => {
  const lists: string[] = [];
  if (file) {
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) return { proxies: [], errors: [`Proxy file not found: ${file}`] };
    if (info.size > MAX_PROXY_FILE_BYTES) return { proxies: [], errors: ["Proxy file is larger than 1 MB"] };
    lists.push(await readFile(file, "utf8"));
  }
  if (env.SCRABY_PROXIES) lists.push(env.SCRABY_PROXIES.split(",").join("\n"));
  return parseProxyList(lists.join("\n"));
};

const buildProgram = (): Command =>
  new Command()
    .name("scraby")
    .description("Polite web crawler that turns pages into clean Markdown and JSON chunks for LLM and RAG pipelines.")
    .version(VERSION)
    .argument("<urls...>", "one or more start URLs (http or https)")
    .addOption(new Option("-d, --depth <n>", "link hops from the start URLs").default(2).argParser(wholeNumber("depth", 0, 50)))
    .addOption(new Option("-m, --max-pages <n>", "most pages to save").default(100).argParser(wholeNumber("max-pages", 1, 1_000_000)))
    .addOption(new Option("-c, --concurrency <n>", "requests in flight at once").default(4).argParser(wholeNumber("concurrency", 1, 64)))
    .addOption(
      new Option("--delay <ms>", "least time between requests to one host; a larger robots.txt Crawl-delay wins")
        .default(1000)
        .argParser(wholeNumber("delay", 0, 600_000)),
    )
    .option("-o, --out <dir>", "output folder", "scraby-output")
    .addOption(new Option("-f, --format <format>", "output format").choices(["md", "json", "jsonl"]).default("md"))
    .option("--include <glob>", "only crawl paths matching this glob (repeatable)", collect)
    .option("--exclude <glob>", "skip paths matching this glob (repeatable)", collect)
    .option("--subdomains", "also crawl subdomains of the start hosts", false)
    .option("--host <host>", "another host the crawl may visit (repeatable)", collect)
    .addOption(new Option("--render <mode>", "use a headless browser").choices(["never", "auto", "always"]).default("never"))
    .option("--browser <channel>", "installed browser for rendering, for example chrome or msedge")
    .option("--proxies <file>", "file with one proxy per line; SCRABY_PROXIES env var also works")
    .option("--no-proxy-check", "skip testing proxies before the crawl")
    .option("--user-agent <ua>", "User-Agent header", DEFAULT_USER_AGENT)
    .addOption(new Option("--timeout <ms>", "per request time limit").default(15_000).argParser(wholeNumber("timeout", 1000, 300_000)))
    .addOption(
      new Option("--max-bytes <n>", "largest page accepted, in bytes")
        .default(5 * 1024 * 1024)
        .argParser(wholeNumber("max-bytes", 1024, 100 * 1024 * 1024)),
    )
    .addOption(new Option("--retries <n>", "extra attempts on timeouts, 429 and 5xx").default(2).argParser(wholeNumber("retries", 0, 10)))
    .addOption(new Option("--chunk-size <chars>", "chunk size for RAG").default(2000).argParser(wholeNumber("chunk-size", 200, 100_000)))
    .addOption(new Option("--chunk-overlap <chars>", "overlap between chunks").default(200).argParser(wholeNumber("chunk-overlap", 0, 10_000)))
    .option("--no-chunks", "do not split pages into chunks")
    .option("--allow-private-network", "allow localhost and private networks (only for your own sites)", false)
    .option("-v, --verbose", "print every skipped page and why", false)
    .option("-q, --quiet", "print only the summary", false)
    .addHelpText("after", "\nWeb interface:\n  scraby ui    open a page in your browser to crawl sites and read the results (scraby ui --help)");

const buildUiProgram = (): Command =>
  new Command()
    .name("scraby ui")
    .description("Open the scraby web interface: paste a link, watch the crawl, read every page in a clean reader.")
    .addOption(
      new Option("-p, --port <n>", "port to listen on, on 127.0.0.1 only").default(DEFAULT_UI_PORT).argParser(wholeNumber("port", 0, 65535)),
    )
    .option("--no-open", "do not open the browser")
    .option("--browser <channel>", "installed browser for JavaScript rendering, for example chrome or msedge")
    .option("--proxies <file>", "file with one proxy per line; SCRABY_PROXIES env var also works")
    .option("--user-agent <ua>", "User-Agent header", DEFAULT_USER_AGENT)
    .option("--allow-private-network", "allow localhost and private networks (only for your own sites)", false);

const untilAborted = (signal: AbortSignal | undefined): Promise<void> =>
  new Promise((resolve) => {
    if (!signal) return;
    if (signal.aborted) return resolve();
    signal.addEventListener("abort", () => resolve(), { once: true });
  });

const runUi = async (args: string[], io: CliIo): Promise<number> => {
  const program = buildUiProgram();
  program.exitOverride();
  program.configureOutput({ writeOut: (s) => io.out(s.trimEnd()), writeErr: (s) => io.err(s.trimEnd()) });
  try {
    program.parse(args, { from: "user" });
  } catch (err) {
    return (err as { code?: string }).code === "commander.helpDisplayed" ? EXIT.ok : EXIT.usage;
  }
  const o = program.opts();

  const { proxies, errors } = await loadProxies(o.proxies as string | undefined, io.env);
  if (errors.length) {
    for (const e of errors) io.err(`proxy list: ${e}`);
    return EXIT.usage;
  }

  const settings = {
    env: io.env,
    allowPrivateNetwork: Boolean(o.allowPrivateNetwork),
    userAgent: o.userAgent as string,
    browserChannel: o.browser as string | undefined,
    proxies,
  };
  const port = o.port as number;
  let server: UiServer;
  try {
    server = await startUiServer({ ...settings, port });
  } catch (err) {
    const inUse = (err as { code?: string }).code === "EADDRINUSE";
    // The default port being taken is not the user's problem; pick a free one
    if (inUse && program.getOptionValueSource("port") === "default") {
      server = await startUiServer({ ...settings, port: 0 });
    } else {
      io.err(inUse ? `error: port ${port} is already in use. Pick another with --port.` : `error: ${(err as Error).message}`);
      return EXIT.failed;
    }
  }

  io.out(`scraby web interface: ${server.url}`);
  io.out("Press Ctrl+C to stop.");
  if (o.open !== false) (io.openUrl ?? openInBrowser)(server.url);
  await untilAborted(io.signal);
  await server.close();
  return EXIT.ok;
};

/** Runs the CLI with the given arguments (without "node" and the script path). Returns the exit code. */
export const runCli = async (args: string[], io: CliIo): Promise<number> => {
  if (args[0] === "ui") return runUi(args.slice(1), io);
  const program = buildProgram();
  let exitCode: number = EXIT.ok;
  program.exitOverride();
  program.configureOutput({ writeOut: (s) => io.out(s.trimEnd()), writeErr: (s) => io.err(s.trimEnd()) });

  try {
    program.parse(args, { from: "user" });
  } catch (err) {
    const code = (err as { code?: string }).code ?? "";
    return code === "commander.helpDisplayed" || code === "commander.version" ? EXIT.ok : EXIT.usage;
  }

  const o = program.opts();
  const urls = program.args;

  const { proxies, errors } = await loadProxies(o.proxies as string | undefined, io.env);
  if (errors.length) {
    for (const e of errors) io.err(`proxy list: ${e}`);
    return EXIT.usage;
  }

  let writer;
  try {
    writer = await createWriter(o.out as string, o.format as OutputFormat);
  } catch (err) {
    io.err((err as Error).message);
    return EXIT.usage;
  }

  const issues: CrawlIssue[] = [];
  const quiet = Boolean(o.quiet);
  const verbose = Boolean(o.verbose);

  try {
    const summary = await crawl({
      startUrls: urls,
      maxDepth: o.depth as number,
      maxPages: o.maxPages as number,
      concurrency: o.concurrency as number,
      delayMs: o.delay as number,
      include: o.include as string[] | undefined,
      exclude: o.exclude as string[] | undefined,
      allowSubdomains: Boolean(o.subdomains),
      extraHosts: o.host as string[] | undefined,
      render: o.render as RenderMode,
      browserChannel: o.browser as string | undefined,
      userAgent: o.userAgent as string,
      proxies,
      checkProxies: o.proxyCheck !== false,
      timeoutMs: o.timeout as number,
      maxBytes: o.maxBytes as number,
      retries: o.retries as number,
      allowPrivateNetwork: Boolean(o.allowPrivateNetwork),
      chunk: o.chunks === false ? false : { maxChars: o.chunkSize as number, overlap: o.chunkOverlap as number },
      signal: io.signal,
      onPage: async (page) => {
        await writer.write(page);
        if (!quiet) io.err(`saved  ${page.finalUrl}${page.rendered ? "  (rendered)" : ""}`);
      },
      onIssue: (i) => {
        issues.push(i);
        if (verbose && !quiet) io.err(`skip   ${i.url}  ${i.reason}: ${i.message}`);
      },
      onLog: (m) => {
        if (!quiet) io.err(m);
      },
    });

    const result = await writer.close();
    const byReason = issues.reduce<Record<string, number>>((acc, i) => ({ ...acc, [i.reason]: (acc[i.reason] ?? 0) + 1 }), {});
    const skipped = Object.entries(byReason)
      .map(([reason, n]) => `${n} ${reason}`)
      .join(", ");
    io.out(
      `Saved ${summary.pages} page${summary.pages === 1 ? "" : "s"} to ${result.outDir} in ${(summary.durationMs / 1000).toFixed(1)}s` +
        (skipped ? `. Skipped: ${skipped}.` : ".") +
        (summary.stoppedBecause === "maxPages" ? " Stopped at --max-pages." : "") +
        (summary.stoppedBecause === "aborted" ? " Stopped early." : ""),
    );
    if (summary.pages === 0 && issues.length > 0 && !verbose) io.err("Nothing saved. Run again with --verbose to see why.");
    exitCode = EXIT.ok;
  } catch (err) {
    await writer.close().catch(() => undefined);
    io.err(`error: ${(err as Error).message}`);
    exitCode =
      err instanceof CrawlConfigError || err instanceof OutputPathError || err instanceof RenderUnavailableError ? EXIT.usage : EXIT.failed;
    if (err instanceof NoHealthyProxyError) exitCode = EXIT.failed;
  }
  return exitCode;
};
