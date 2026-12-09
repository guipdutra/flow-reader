import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

export type Files = Record<string, string | null>;

const created: string[] = [];

export function cleanupRepos(): void {
  for (const d of created.splice(0)) rmSync(d, { recursive: true, force: true });
}

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
  });
}

export function writeFiles(dir: string, files: Files): void {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    if (content === null) {
      rmSync(full, { force: true });
    } else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
}

/**
 * Creates a repo with `base` committed on main, then a `feature` branch with
 * `head` applied and committed. Returns the repo dir (checked out on feature).
 */
export function makeRepo(base: Files, head: Files, opts: { commitHead?: boolean } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "flow-reader-test-"));
  created.push(dir);
  git(dir, "init", "-q", "-b", "main");
  writeFiles(dir, base);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "base");
  git(dir, "checkout", "-q", "-b", "feature");
  writeFiles(dir, head);
  if (opts.commitHead !== false) {
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "--allow-empty", "-m", "head");
  }
  return dir;
}

export function java(lines: string[]): string {
  return lines.join("\n") + "\n";
}
