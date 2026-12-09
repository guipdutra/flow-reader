#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { analyzeRepo } from "./analyze.js";
import { renderText } from "./render.js";

export interface IO {
  out(s: string): void;
  err(s: string): void;
  isTTY: boolean;
}

const HELP = `Usage: flow [<base> | <base>..<head>] [--json] [--no-color]

Shows the changed Java methods of a diff as call chains, in call order.

  flow                      working tree (uncommitted and untracked included) vs main/master
  flow <base>               working tree vs <base>
  flow <base>..<head>       commits on <head> since it branched from <base> (like a PR)

Options:
  --json        print the flow JSON instead of text
  --no-color    plain text output
  -h, --help    show this help
`;

export async function run(argv: string[], cwd: string, io: IO): Promise<number> {
  let spec: string | undefined;
  let json = false;
  let color = io.isTTY && !process.env.NO_COLOR;

  for (const a of argv) {
    if (a === "-h" || a === "--help") {
      io.out(HELP);
      return 0;
    } else if (a === "--json") json = true;
    else if (a === "--no-color") color = false;
    else if (a.startsWith("-")) {
      io.err(`flow: unknown option ${a}\n${HELP}`);
      return 2;
    } else if (spec === undefined) spec = a;
    else {
      io.err(`flow: unexpected argument ${a}\n`);
      return 2;
    }
  }

  try {
    const result = await analyzeRepo(cwd, spec);
    if (json) io.out(JSON.stringify(result, null, 2) + "\n");
    else io.out(renderText(result, { color }) + "\n");
    return 0;
  } catch (e) {
    io.err(`flow: ${(e as Error).message}\n`);
    return 1;
  }
}

function isMain(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const code = await run(process.argv.slice(2), process.cwd(), {
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
    isTTY: Boolean(process.stdout.isTTY),
  });
  process.exitCode = code;
}
