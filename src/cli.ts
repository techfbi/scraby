#!/usr/bin/env node
import { runCli } from "./cli-core.js";

const controller = new AbortController();
let interrupted = false;
const isUi = process.argv[2] === "ui";

// First Ctrl+C finishes the pages in flight and writes what was saved; a second one quits at once
process.on("SIGINT", () => {
  if (interrupted) process.exit(130);
  interrupted = true;
  process.stderr.write(
    isUi ? "\nStopping the web interface.\n" : "\nStopping after the pages in flight. Press Ctrl+C again to quit now.\n",
  );
  controller.abort();
});

const code = await runCli(process.argv.slice(2), {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  env: process.env,
  signal: controller.signal,
});
process.exitCode = code;
