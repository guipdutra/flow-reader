export interface Hunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
}

export interface FileDiff {
  oldPath: string | null;
  newPath: string | null;
  status: "added" | "deleted" | "modified" | "renamed";
  binary: boolean;
  hunks: Hunk[];
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function unquote(p: string): string {
  let s = p.trim();
  if (s.startsWith('"') && s.endsWith('"')) {
    s = s.slice(1, -1).replace(/\\(["\\])/g, "$1");
  }
  return s;
}

function stripPrefix(p: string): string | null {
  const s = unquote(p);
  if (s === "/dev/null") return null;
  return s.replace(/^[ab]\//, "");
}

/** Parses `git diff` output (any context size; -U0 recommended). */
export function parseUnifiedDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let cur: FileDiff | null = null;

  for (const raw of text.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      const m = raw.match(/^diff --git ("(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*"|\S+)$/);
      const oldP = m ? stripPrefix(m[1]) : null;
      const newP = m ? stripPrefix(m[2]) : null;
      cur = { oldPath: oldP, newPath: newP, status: "modified", binary: false, hunks: [] };
      files.push(cur);
      continue;
    }
    if (!cur) continue;
    if (raw.startsWith("new file mode")) {
      cur.status = "added";
      cur.oldPath = null;
    } else if (raw.startsWith("deleted file mode")) {
      cur.status = "deleted";
      cur.newPath = null;
    } else if (raw.startsWith("rename from ")) {
      cur.status = "renamed";
      cur.oldPath = unquote(raw.slice("rename from ".length));
    } else if (raw.startsWith("rename to ")) {
      cur.status = "renamed";
      cur.newPath = unquote(raw.slice("rename to ".length));
    } else if (raw.startsWith("Binary files ")) {
      cur.binary = true;
    } else if (raw.startsWith("--- ")) {
      if (cur.hunks.length === 0) {
        const p = stripPrefix(raw.slice(4));
        if (p === null) cur.oldPath = null;
        else if (cur.status !== "renamed") cur.oldPath = p;
      }
    } else if (raw.startsWith("+++ ")) {
      if (cur.hunks.length === 0) {
        const p = stripPrefix(raw.slice(4));
        if (p === null) cur.newPath = null;
        else if (cur.status !== "renamed") cur.newPath = p;
      }
    } else {
      const h = raw.match(HUNK_RE);
      if (h) {
        cur.hunks.push({
          oldStart: Number(h[1]),
          oldCount: h[2] === undefined ? 1 : Number(h[2]),
          newStart: Number(h[3]),
          newCount: h[4] === undefined ? 1 : Number(h[4]),
        });
      }
    }
  }
  return files;
}
