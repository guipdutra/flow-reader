import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parseUnifiedDiff, type FileDiff } from "./diff.js";

export interface Snapshot {
  baseLabel: string;
  headLabel: string;
  diff: FileDiff[];
  readBase(path: string): string | null;
  readHead(path: string): string | null;
}

function git(cwd: string, args: string[], allowFail = false): string {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    if (allowFail) return "";
    const err = e as { stderr?: string };
    throw new Error(`git ${args.join(" ")} failed: ${err.stderr?.trim() ?? String(e)}`);
  }
}

function revExists(cwd: string, rev: string): boolean {
  return git(cwd, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`], true).trim() !== "";
}

export function defaultBase(cwd: string): string {
  for (const cand of ["main", "master", "origin/main", "origin/master"]) {
    if (revExists(cwd, cand)) return cand;
  }
  throw new Error("could not find a base branch (main/master); pass one, e.g. `flow develop`");
}

function showFile(cwd: string, rev: string, path: string): string | null {
  try {
    execFileSync("git", ["cat-file", "-e", `${rev}:${path}`], { cwd, stdio: "ignore" });
  } catch {
    return null;
  }
  return git(cwd, ["show", `${rev}:${path}`]);
}

const DIFF_ARGS = ["diff", "-U0", "--no-color", "--no-ext-diff", "-M"];

/**
 * `spec` forms:
 *  - undefined     → working tree (incl. uncommitted and untracked) vs merge-base with main/master
 *  - "X"           → working tree vs merge-base with X
 *  - "A..B"/"A...B" → commits: B vs merge-base(A, B), like a GitHub PR
 */
export function snapshot(cwd: string, spec: string | undefined): Snapshot {
  const root = git(cwd, ["rev-parse", "--show-toplevel"]).trim();
  const range = spec?.match(/^(.+?)\.\.\.?(.+)$/);

  if (range) {
    const [, a, b] = range;
    const mb = git(root, ["merge-base", a, b]).trim();
    const diff = parseUnifiedDiff(git(root, [...DIFF_ARGS, mb, b]));
    return {
      baseLabel: a,
      headLabel: b,
      diff,
      readBase: (p) => showFile(root, mb, p),
      readHead: (p) => showFile(root, b, p),
    };
  }

  const baseRef = spec ?? defaultBase(root);
  const mb = git(root, ["merge-base", baseRef, "HEAD"]).trim();
  const diff = parseUnifiedDiff(git(root, [...DIFF_ARGS, mb]));
  const untracked = git(root, ["ls-files", "--others", "--exclude-standard", "-z"])
    .split("\0")
    .filter(Boolean);
  for (const path of untracked) {
    const content = readFileSync(join(root, path), "utf8");
    const lines = content.length === 0 ? 0 : content.replace(/\n$/, "").split("\n").length;
    diff.push({
      oldPath: null,
      newPath: path,
      status: "added",
      binary: content.includes("\0"),
      hunks: lines ? [{ oldStart: 0, oldCount: 0, newStart: 1, newCount: lines }] : [],
    });
  }
  return {
    baseLabel: baseRef,
    headLabel: "working tree",
    diff,
    readBase: (p) => showFile(root, mb, p),
    readHead: (p) => {
      const full = join(root, p);
      return existsSync(full) ? readFileSync(full, "utf8") : null;
    },
  };
}
