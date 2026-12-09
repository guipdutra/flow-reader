import { initParser, parseJava, type JavaFile, type MethodInfo, type CallSite } from "./java.js";
import { snapshot, type Snapshot } from "./git.js";
import type { FileDiff } from "./diff.js";
import type {
  Chain,
  ChainNode,
  ChangedMethod,
  DeletedMethod,
  Edge,
  FlowResult,
  OtherFile,
  OutsideChange,
  Unresolved,
} from "./model.js";

const TEST_PATH = /(^|\/)src\/test\/|(^|\/)test\/|Tests?\.java$|IT\.java$/;

export async function analyzeRepo(cwd: string, spec: string | undefined): Promise<FlowResult> {
  await initParser();
  return analyze(snapshot(cwd, spec));
}

interface FileCtx {
  diff: FileDiff;
  head: JavaFile | null;
  base: JavaFile | null;
  headSrc: string | null;
  added: Set<number>;
}

const lastSeg = (name: string) => name.split(".").pop()!;

function rangeLines(start: number, count: number): number[] {
  return Array.from({ length: count }, (_, i) => start + i);
}

function within(line: number, m: { startLine: number; endLine: number }): boolean {
  return line >= m.startLine && line <= m.endLine;
}

/** Like within(), but counts the method's javadoc as part of it. */
function withinSpan(line: number, m: MethodInfo): boolean {
  return line >= m.spanStart && line <= m.endLine;
}

export function analyze(snap: Snapshot): FlowResult {
  const otherFiles: OtherFile[] = [];
  const files: FileCtx[] = [];

  for (const d of snap.diff) {
    const path = d.newPath ?? d.oldPath ?? "?";
    if (!path.endsWith(".java") || d.binary) {
      otherFiles.push({ path, status: d.status });
      continue;
    }
    const headSrc = d.newPath ? snap.readHead(d.newPath) : null;
    const baseSrc = d.oldPath ? snap.readBase(d.oldPath) : null;
    const added = new Set<number>();
    for (const h of d.hunks) for (const l of rangeLines(h.newStart, h.newCount)) added.add(l);
    files.push({
      diff: d,
      head: headSrc !== null ? parseJava(d.newPath!, headSrc) : null,
      base: baseSrc !== null ? parseJava(d.oldPath!, baseSrc) : null,
      headSrc,
      added,
    });
  }

  const methods: Record<string, ChangedMethod> = {};
  const infos = new Map<string, { info: MethodInfo; file: JavaFile }>();
  const deleted: DeletedMethod[] = [];
  const outside: OutsideChange[] = [];

  for (const f of files) {
    const headMethods = f.head?.methods ?? [];
    const baseMethods = f.base?.methods ?? [];
    const removedBy = new Map<string, number>(); // head method id -> removed lines
    const deletedHere = new Map<string, DeletedMethod>();

    // Removed (base-side) lines: attribute to the matching head method, a deleted method, or "outside".
    const removedOutside: number[] = [];
    for (const h of f.diff.hunks) {
      for (const ol of rangeLines(h.oldStart, h.oldCount)) {
        const bm = baseMethods.find((m) => withinSpan(ol, m));
        if (!bm) {
          removedOutside.push(ol);
          continue;
        }
        const hm =
          headMethods.find((m) => m.id === bm.id) ??
          headMethods.find((m) => m.className === bm.className && m.name === bm.name);
        if (hm) {
          removedBy.set(hm.id, (removedBy.get(hm.id) ?? 0) + 1);
        } else if (!deletedHere.has(bm.id)) {
          deletedHere.set(bm.id, {
            id: bm.id,
            file: f.diff.oldPath!,
            className: bm.className,
            name: bm.name,
            arity: bm.arity,
            startLine: bm.startLine,
            endLine: bm.endLine,
          });
        }
      }
    }
    deleted.push(...deletedHere.values());

    for (const hm of headMethods) {
      let addedCount = 0;
      for (const l of f.added) if (withinSpan(l, hm)) addedCount++;
      const removed = removedBy.get(hm.id) ?? 0;
      if (addedCount === 0 && removed === 0) continue;
      const existed = baseMethods.some((b) => b.id === hm.id || (b.className === hm.className && b.name === hm.name));
      methods[hm.id] = {
        id: hm.id,
        file: hm.file,
        className: hm.className,
        name: hm.name,
        arity: hm.arity,
        paramTypes: hm.paramTypes,
        startLine: hm.startLine,
        endLine: hm.endLine,
        status: existed ? "modified" : "added",
        added: addedCount,
        removed,
        isTest: TEST_PATH.test(hm.file),
        isAbstract: hm.isAbstract,
      };
      infos.set(hm.id, { info: hm, file: f.head! });
    }

    outside.push(...outsideChanges(f, removedOutside));
  }

  attachOutside(outside, infos);

  const { edges, unresolved } = resolveCalls(files, methods, infos);
  const { chains, loose } = buildChains(methods, edges);

  outside.sort((a, b) => a.file.localeCompare(b.file) || a.startLine - b.startLine);
  deleted.sort((a, b) => a.file.localeCompare(b.file) || a.startLine - b.startLine);

  return {
    baseLabel: snap.baseLabel,
    headLabel: snap.headLabel,
    methods,
    edges,
    unresolved,
    chains,
    loose,
    deleted,
    outside,
    otherFiles,
    stats: {
      files: snap.diff.length,
      javaFiles: files.length,
      changedMethods: Object.keys(methods).length,
    },
  };
}

// ---------------------------------------------------------------- outside methods

const TRIVIAL = /^\s*([{}();,]\s*)*$/;

function outsideChanges(f: FileCtx, removedOutside: number[]): OutsideChange[] {
  const out: OutsideChange[] = [];
  const head = f.head;
  const headLines = f.headSrc?.split("\n") ?? [];

  if (head) {
    const inMethod = (l: number) => head.methods.some((m) => withinSpan(l, m));
    const others: number[] = [];
    for (const l of [...f.added].sort((a, b) => a - b)) {
      if (inMethod(l)) continue;
      const imp = head.imports.find((i) => i.line === l);
      if (imp && f.diff.status === "added") continue; // a new file's imports are scaffolding
      if (imp) {
        out.push({ file: head.path, kind: "import", side: "added", name: imp.simpleName, startLine: l, endLine: l, text: `import ${imp.text}` });
        continue;
      }
      const fields = head.fields.filter((x) => within(l, x));
      if (fields.length) {
        for (const fd of fields) {
          if (!out.some((o) => o.kind === "field" && o.name === fd.name && o.file === head.path)) {
            out.push({
              file: head.path,
              kind: "field",
              side: "added",
              name: fd.name,
              startLine: fd.startLine,
              endLine: fd.endLine,
              text: (headLines[fd.startLine - 1] ?? "").trim(),
            });
          }
        }
        continue;
      }
      // Lines of a brand-new file outside methods are just its scaffolding.
      if (f.diff.status === "added") continue;
      const text = headLines[l - 1] ?? "";
      if (TRIVIAL.test(text)) continue;
      others.push(l);
    }
    for (const [start, end] of runs(others)) {
      out.push({ file: head.path, kind: "other", side: "added", name: "", startLine: start, endLine: end, text: describeRun(headLines, start, end) });
    }
  }

  const base = f.base;
  if (base && f.diff.status !== "deleted") {
    const others: number[] = [];
    for (const l of removedOutside) {
      const imp = base.imports.find((i) => i.line === l);
      if (imp) {
        out.push({ file: base.path, kind: "import", side: "removed", name: imp.simpleName, startLine: l, endLine: l, text: `import ${imp.text}` });
        continue;
      }
      const fd = base.fields.find((x) => within(l, x));
      if (fd) {
        if (!out.some((o) => o.kind === "field" && o.side === "removed" && o.name === fd.name)) {
          out.push({ file: base.path, kind: "field", side: "removed", name: fd.name, startLine: fd.startLine, endLine: fd.endLine, text: fd.name });
        }
        continue;
      }
      others.push(l);
    }
    for (const [start, end] of runs(others)) {
      out.push({ file: base.path, kind: "other", side: "removed", name: "", startLine: start, endLine: end, text: `${end - start + 1} line(s) removed` });
    }
  }
  return mergeModified(out, f);
}

/** An outside change removed and re-added in the same place is one "modified" item. */
function mergeModified(items: OutsideChange[], f: FileCtx): OutsideChange[] {
  const drop = new Set<OutsideChange>();
  for (const rem of items) {
    if (rem.side !== "removed" || drop.has(rem)) continue;
    let match: OutsideChange | undefined;
    if (rem.kind === "field" || rem.kind === "import") {
      match = items.find((a) => a.side === "added" && a.kind === rem.kind && a.name === rem.name && !drop.has(a));
    } else {
      const hunk = f.diff.hunks.find((h) => rem.startLine >= h.oldStart && rem.startLine < h.oldStart + h.oldCount);
      if (hunk) {
        match = items.find(
          (a) =>
            a.side === "added" &&
            a.kind === "other" &&
            !drop.has(a) &&
            a.startLine >= hunk.newStart &&
            a.startLine < hunk.newStart + hunk.newCount,
        );
      }
    }
    if (match) {
      match.side = "modified";
      drop.add(rem);
    }
  }
  return items.filter((x) => !drop.has(x));
}

const NOT_A_DECLARATION = /^\s*(\/\/|\/\*|\*|@)/;

/** The first line of a run that says what it is: skips comments and annotations. */
function describeRun(lines: string[], start: number, end: number): string {
  for (let l = start; l <= end; l++) {
    const t = (lines[l - 1] ?? "").trim();
    if (t && !NOT_A_DECLARATION.test(t)) return t;
  }
  return (lines[start - 1] ?? "").trim();
}

function runs(lines: number[]): Array<[number, number]> {
  const sorted = [...new Set(lines)].sort((a, b) => a - b);
  const out: Array<[number, number]> = [];
  for (const l of sorted) {
    const last = out[out.length - 1];
    if (last && l === last[1] + 1) last[1] = l;
    else out.push([l, l]);
  }
  return out;
}

function attachOutside(outside: OutsideChange[], infos: Map<string, { info: MethodInfo; file: JavaFile }>): void {
  for (const o of outside) {
    if (o.side === "removed" || o.kind === "other" || !o.name || o.name === "*") continue;
    const sameFile = [...infos.values()]
      .filter((x) => x.file.path === o.file && x.info.identifiers.has(o.name))
      .sort((a, b) => a.info.startLine - b.info.startLine);
    if (sameFile.length) o.attachedTo = sameFile[0].info.id;
  }
}

// ---------------------------------------------------------------- call resolution

function resolveCalls(
  files: FileCtx[],
  methods: Record<string, ChangedMethod>,
  infos: Map<string, { info: MethodInfo; file: JavaFile }>,
): { edges: Edge[]; unresolved: Unresolved[] } {
  const classes = new Map<string, { supertypes: string[]; kind: string }>();
  for (const f of files) {
    for (const c of f.head?.classes ?? []) {
      classes.set(c.name, { supertypes: c.supertypes, kind: c.kind });
      if (!classes.has(lastSeg(c.name))) classes.set(lastSeg(c.name), { supertypes: c.supertypes, kind: c.kind });
    }
  }
  const supertypesOf = (className: string) => classes.get(className)?.supertypes ?? [];
  const changed = Object.values(methods);
  const edges: Edge[] = [];
  const unresolved: Unresolved[] = [];
  const seen = new Set<string>();
  const addEdge = (e: Edge) => {
    const k = `${e.from}->${e.to}`;
    if (e.from === e.to || seen.has(k)) return;
    seen.add(k);
    edges.push(e);
  };

  for (const { info: m, file } of infos.values()) {
    const callerIsTest = methods[m.id].isTest;
    for (const c of m.calls) {
      const args = resolveArgs(c, m, file);
      const pick = (cands: ChangedMethod[]) => (cands.length > 1 ? byArgTypes(cands, args, supertypesOf) : cands);
      const isNew = c.receiver === "new";
      const name = isNew ? "<init>" : c.name;
      const candidates = changed.filter(
        (x) =>
          x.name === name &&
          x.arity === c.arity &&
          x.id !== m.id &&
          (!isNew || lastSeg(x.className) === c.name) &&
          (callerIsTest || !x.isTest),
      );
      if (!candidates.length) continue;

      const callText = isNew ? `new ${c.name}` : c.receiver ? `${c.receiver}.${c.name}` : c.name;
      const fail = (reason: Unresolved["reason"], cands: ChangedMethod[]) =>
        unresolved.push({ from: m.id, call: callText, line: c.line, candidates: cands.map((x) => x.id), reason });

      if (isNew) {
        const picked = pick(candidates);
        if (picked.length === 1) addEdge({ from: m.id, to: picked[0].id, line: c.line });
        else fail("overload", picked);
        continue;
      }
      // Bare call, this.x(), super.x(): the method's own class family.
      if (c.receiver === null || c.receiver === "this" || c.receiver === "super") {
        const family = new Set<string>();
        if (c.receiver !== "super") {
          const parts = m.className.split(".");
          for (let i = parts.length; i > 0; i--) family.add(parts.slice(0, i).join("."));
        }
        for (const s of supertypesOf(m.className)) family.add(s);
        for (const imp of file.imports) {
          if (imp.simpleName === c.name) {
            const segs = imp.text.split(".");
            if (segs.length >= 2) family.add(segs[segs.length - 2]);
          }
        }
        const inFamily = pick(candidates.filter((x) => family.has(x.className) || family.has(lastSeg(x.className))));
        if (inFamily.length === 1) addEdge({ from: m.id, to: inFamily[0].id, line: c.line });
        else if (inFamily.length > 1) fail("overload", inFamily);
        // Not in family: a method of an unchanged supertype or another class; not shown.
        continue;
      }

      const type = receiverType(c, m, file);
      if (!type) {
        fail("unknown-receiver", candidates);
        continue;
      }
      const byName = pick(candidates.filter((x) => lastSeg(x.className) === type));
      if (byName.length === 1) {
        addEdge({ from: m.id, to: byName[0].id, line: c.line });
        continue;
      }
      if (byName.length > 1) {
        fail("overload", byName);
        continue;
      }
      const impls = candidates.filter((x) => supertypesOf(x.className).includes(type));
      if (impls.length === 1) {
        const kind = classes.get(type)?.kind;
        const via = kind === "interface" || kind === undefined ? `interface ${type}` : `extends ${type}`;
        addEdge({ from: m.id, to: impls[0].id, line: c.line, via });
      } else if (impls.length > 1) {
        fail("multiple-implementations", impls);
      }
    }
  }

  // A changed abstract method leads to its changed implementations.
  for (const a of changed.filter((x) => x.isAbstract)) {
    for (const impl of changed) {
      if (impl.isAbstract || impl.name !== a.name || impl.arity !== a.arity) continue;
      if (supertypesOf(impl.className).includes(lastSeg(a.className))) {
        addEdge({ from: a.id, to: impl.id, line: a.startLine, via: "implementation" });
      }
    }
  }

  edges.sort((a, b) => a.from.localeCompare(b.from) || a.line - b.line);
  return { edges, unresolved };
}

const BOXES: Record<string, string> = {
  int: "Integer",
  long: "Long",
  boolean: "Boolean",
  double: "Double",
  float: "Float",
  char: "Character",
  short: "Short",
  byte: "Byte",
};
const PRIMITIVES = new Set(Object.keys(BOXES));

function resolveArgs(c: CallSite, m: MethodInfo, file: JavaFile): (string | null)[] {
  return c.argTypes.map((t) => {
    if (t === null || !t.startsWith("@")) return t;
    const name = t.slice(1);
    const field =
      file.fields.find((f) => f.name === name && f.className === m.className) ?? file.fields.find((f) => f.name === name);
    return field ? field.typeName : null;
  });
}

// Final JDK types: nothing else can be passed where they are expected, and they
// can only be passed where they (or one of their few supertypes) are expected.
const FINAL_SUPERS: Record<string, string[]> = {
  String: ["CharSequence", "Comparable", "Serializable", "Constable"],
  Class: ["Type", "GenericDeclaration", "AnnotatedElement", "Serializable"],
  Integer: ["Number", "Comparable", "Serializable"],
  Long: ["Number", "Comparable", "Serializable"],
  Double: ["Number", "Comparable", "Serializable"],
  Float: ["Number", "Comparable", "Serializable"],
  Short: ["Number", "Comparable", "Serializable"],
  Byte: ["Number", "Comparable", "Serializable"],
  Boolean: ["Comparable", "Serializable"],
  Character: ["Comparable", "Serializable"],
};

function compatible(arg: string | null, param: string, supertypesOf: (c: string) => string[]): boolean {
  if (arg === null) return true;
  if (arg === param || param === "Object") return true;
  if (/^[A-Z][A-Z0-9]?$/.test(param)) return true; // type variable like T, E, K
  if (arg === "null") return !PRIMITIVES.has(param);
  if (BOXES[arg] === param || BOXES[param] === arg) return true;
  const widen: Record<string, string[]> = { int: ["long", "float", "double"], long: ["float", "double"], float: ["double"], char: ["int", "long"] };
  if (widen[arg]?.includes(param)) return true;
  if (supertypesOf(arg).includes(param)) return true;
  if (PRIMITIVES.has(arg)) {
    const boxed = BOXES[arg];
    return param === "Number" ? arg !== "boolean" && arg !== "char" : FINAL_SUPERS[boxed]?.includes(param) ?? false;
  }
  if (PRIMITIVES.has(param) || param in FINAL_SUPERS) return false;
  if (arg in FINAL_SUPERS) return FINAL_SUPERS[arg].includes(param);
  return true; // relationship between two non-JDK types we can't see: don't rule it out
}

/** Keeps the overloads whose parameters accept the argument types; returns all if none or no info. */
function byArgTypes(cands: ChangedMethod[], args: (string | null)[], supertypesOf: (c: string) => string[]): ChangedMethod[] {
  const ok = cands.filter((x) => x.paramTypes.every((p, i) => compatible(args[i] ?? null, p, supertypesOf)));
  return ok.length ? ok : cands;
}

function receiverType(c: CallSite, m: MethodInfo, file: JavaFile): string | undefined {
  if (c.receiverType) return c.receiverType;
  const r = c.receiver ?? "";
  const name = r.startsWith("this.") ? r.slice(5) : r;
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return undefined;
  if (!r.startsWith("this.") && m.localTypes[name]) return m.localTypes[name];
  const field =
    file.fields.find((f) => f.name === name && f.className === m.className) ?? file.fields.find((f) => f.name === name);
  if (field) return field.typeName;
  if (/^[A-Z]/.test(name)) return name; // static call: Type.method()
  return undefined;
}

// ---------------------------------------------------------------- chains

function buildChains(methods: Record<string, ChangedMethod>, edges: Edge[]): { chains: Chain[]; loose: string[] } {
  const out = new Map<string, Edge[]>();
  const prodIn = new Map<string, number>();
  const hasEdge = new Set<string>();
  for (const e of edges) {
    if (!out.has(e.from)) out.set(e.from, []);
    out.get(e.from)!.push(e);
    hasEdge.add(e.from);
    hasEdge.add(e.to);
    if (!methods[e.from].isTest) prodIn.set(e.to, (prodIn.get(e.to) ?? 0) + 1);
  }
  for (const list of out.values()) list.sort((a, b) => a.line - b.line);

  const size = (id: string) => methods[id].added + methods[id].removed;
  const reach = (id: string) => {
    const seen = new Set<string>([id]);
    const stack = [id];
    let total = 0;
    while (stack.length) {
      const n = stack.pop()!;
      total += size(n);
      for (const e of out.get(n) ?? []) if (!seen.has(e.to)) (seen.add(e.to), stack.push(e.to));
    }
    return total;
  };

  const loose = Object.keys(methods)
    .filter((id) => !hasEdge.has(id))
    .sort((a, b) => methods[a].file.localeCompare(methods[b].file) || methods[a].startLine - methods[b].startLine);

  // Where each method is shown in full: chain index, or -1 for the loose list.
  const shownIn = new Map<string, number>();
  for (const id of loose) shownIn.set(id, -1);

  // Production methods called only by tests and calling nothing are loose too.
  for (const id of Object.keys(methods)) {
    if (!methods[id].isTest && hasEdge.has(id) && !prodIn.has(id) && !(out.get(id)?.length)) {
      loose.push(id);
      shownIn.set(id, -1);
    }
  }

  loose.sort((a, b) => methods[a].file.localeCompare(methods[b].file) || methods[a].startLine - methods[b].startLine);

  const chains: Chain[] = [];
  const build = (id: string, chainIdx: number, via?: Edge): ChainNode => {
    const base: ChainNode = { id, ref: false, children: [] };
    if (via) {
      base.callLine = via.line;
      if (via.via) base.via = via.via;
    }
    if (shownIn.has(id)) {
      base.ref = true;
      const at = shownIn.get(id)!;
      if (at >= 0) base.refChain = at;
      return base;
    }
    shownIn.set(id, chainIdx);
    base.children = (out.get(id) ?? []).map((e) => build(e.to, chainIdx, e));
    return base;
  };

  const order = (ids: string[]) =>
    ids
      .map((id) => ({ id, r: reach(id) }))
      .sort((a, b) => b.r - a.r || a.id.localeCompare(b.id))
      .map((x) => x.id);

  const graphNodes = [...hasEdge].filter((id) => !shownIn.has(id));
  const entries = graphNodes.filter((id) => !prodIn.has(id));
  const prodEntries = order(entries.filter((id) => !methods[id].isTest));
  const testEntries = order(entries.filter((id) => methods[id].isTest));

  const addChain = (id: string) => {
    if (shownIn.has(id)) return;
    const idx = chains.length;
    const root = build(id, idx);
    chains.push({ root, changedLines: 0, isTest: methods[id].isTest });
  };

  for (const id of prodEntries) addChain(id);
  // Cycles with no entry point: start from the biggest unshown production method.
  for (;;) {
    const rest = order(graphNodes.filter((id) => !shownIn.has(id) && !methods[id].isTest));
    if (!rest.length) break;
    addChain(rest[0]);
  }
  for (const id of testEntries) addChain(id);
  for (;;) {
    const rest = order(graphNodes.filter((id) => !shownIn.has(id)));
    if (!rest.length) break;
    addChain(rest[0]);
  }

  const sumShown = (n: ChainNode): number => (n.ref ? 0 : size(n.id)) + n.children.reduce((s, c) => s + sumShown(c), 0);
  for (const c of chains) c.changedLines = sumShown(c.root);

  return { chains, loose };
}
