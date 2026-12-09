import type { ChainNode, ChangedMethod, FlowResult, Unresolved } from "./model.js";

export interface RenderOptions {
  color: boolean;
}

const ANSI = { dim: "\x1b[2m", bold: "\x1b[1m", yellow: "\x1b[33m", green: "\x1b[32m", cyan: "\x1b[36m", reset: "\x1b[0m" };

const basename = (p: string) => p.split("/").pop()!;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function renderText(r: FlowResult, opts: RenderOptions): string {
  const c = (code: keyof typeof ANSI, s: string) => (opts.color ? `${ANSI[code]}${s}${ANSI.reset}` : s);

  // Show parameter types only where a class has two changed methods with the same name.
  const nameCount = new Map<string, number>();
  for (const m of Object.values(r.methods)) {
    const k = `${m.className}.${m.name}`;
    nameCount.set(k, (nameCount.get(k) ?? 0) + 1);
  }
  const labelOf = (m: { className: string; name: string; paramTypes?: string[] }) => {
    const ambiguous = (nameCount.get(`${m.className}.${m.name}`) ?? 0) > 1;
    const params = ambiguous && m.paramTypes ? m.paramTypes.join(", ") : "";
    return m.name === "<init>" ? `new ${m.className}(${params})` : `${m.className}.${m.name}(${params})`;
  };
  const shortLabel = (id: string) => {
    const m = r.methods[id];
    return m ? (m.name === "<init>" ? `new ${m.className}` : `${m.className}.${m.name}`) : id;
  };
  const sizeOf = (m: ChangedMethod) => `+${m.added}${m.removed ? ` −${m.removed}` : ""}${m.status === "added" ? " new" : ""}`;
  const where = (m: { file: string; startLine: number }) => `${basename(m.file)}:${m.startLine}`;

  // Rows are [left, size, location]; aligned at the end.
  type Row = { left: string; size: string; loc: string } | { raw: string };
  const rows: Row[] = [];
  const raw = (s: string) => rows.push({ raw: s });

  const chainCount = r.chains.length;
  raw(
    `${r.baseLabel}..${r.headLabel} — ${plural(r.stats.files, "file")} (${r.stats.javaFiles} Java), ` +
      `${plural(r.stats.changedMethods, "changed method")} → ${plural(chainCount, "chain")}, ` +
      `${r.loose.length} loose, ${r.deleted.length} deleted`,
  );

  const unresolvedBy = new Map<string, Unresolved[]>();
  for (const u of r.unresolved) {
    if (!unresolvedBy.has(u.from)) unresolvedBy.set(u.from, []);
    unresolvedBy.get(u.from)!.push(u);
  }

  const unresolvedText = (u: Unresolved) => {
    const names = u.candidates.map(shortLabel).join(", ");
    const why =
      u.reason === "multiple-implementations"
        ? `${u.candidates.length} implementations (${names})`
        : u.reason === "overload"
          ? `overloads (${names})`
          : `receiver type unknown; maybe ${names}`;
    return `? ${u.call}() — not resolved: ${why}`;
  };

  const walk = (n: ChainNode, prefix: string, connector: string) => {
    const m = r.methods[n.id];
    const via = n.via ? c("dim", ` [via ${n.via}]`) : "";
    if (n.ref) {
      const target = n.refChain !== undefined ? `chain ${n.refChain + 1}` : "loose";
      rows.push({ left: `${prefix}${connector}${labelOf(m)}${via}`, size: c("dim", `→ shown in ${target}`), loc: "" });
      return;
    }
    rows.push({ left: `${prefix}${connector}${c("bold", labelOf(m))}${via}`, size: sizeOf(m), loc: c("dim", where(m)) });
    type Item = { line: number; node?: ChainNode; u?: Unresolved };
    const items: Item[] = [
      ...n.children.map((ch) => ({ line: ch.callLine ?? 0, node: ch })),
      ...(unresolvedBy.get(n.id) ?? []).map((u) => ({ line: u.line, u })),
    ].sort((a, b) => a.line - b.line);
    const childPrefix = prefix + (connector === "├─ " ? "│  " : connector === "└─ " ? "   " : "");
    items.forEach((it, i) => {
      const conn = i === items.length - 1 ? "└─ " : "├─ ";
      if (it.node) walk(it.node, childPrefix, conn);
      else rows.push({ left: `${childPrefix}${conn}${c("yellow", unresolvedText(it.u!))}`, size: "", loc: c("dim", `line ${it.u!.line}`) });
    });
  };

  let testHeaderShown = false;
  r.chains.forEach((ch, i) => {
    raw("");
    if (ch.isTest && !testHeaderShown) {
      raw(c("cyan", "Tests"));
      raw("");
      testHeaderShown = true;
    }
    raw(c("cyan", `Chain ${i + 1}`) + c("dim", ` · ${plural(ch.changedLines, "changed line")}`));
    walk(ch.root, "  ", "");
  });

  if (r.loose.length) {
    raw("");
    raw(c("cyan", "Loose (no calls to or from other changed methods)"));
    for (const id of r.loose) {
      const m = r.methods[id];
      rows.push({ left: `  ${labelOf(m)}`, size: sizeOf(m), loc: c("dim", where(m)) });
      for (const u of unresolvedBy.get(id) ?? []) {
        rows.push({ left: `  └─ ${c("yellow", unresolvedText(u))}`, size: "", loc: c("dim", `line ${u.line}`) });
      }
    }
  }

  if (r.deleted.length) {
    raw("");
    raw(c("cyan", "Deleted"));
    for (const d of r.deleted) rows.push({ left: `  ${labelOf(d)}`, size: "", loc: c("dim", where(d)) });
  }

  if (r.outside.length) {
    raw("");
    raw(c("cyan", "Outside methods"));
    const importsByFile = new Map<string, string[]>();
    for (const o of r.outside) {
      if (o.kind !== "import") continue;
      const sign = o.side === "removed" ? "−" : o.side === "modified" ? "~" : "+";
      if (!importsByFile.has(o.file)) importsByFile.set(o.file, []);
      importsByFile.get(o.file)!.push(`${sign}${o.name}`);
    }
    const order = (x: string) => (x[0] === "+" ? 0 : x[0] === "~" ? 1 : 2);
    for (const [file, names] of importsByFile) {
      names.sort((a, b) => order(a) - order(b) || a.localeCompare(b));
      raw(`  ${c("dim", basename(file))}  imports ${names.join(" ")}`);
    }
    for (const o of r.outside) {
      if (o.kind === "import") continue;
      const sideWord = o.side === "added" ? "" : `${o.side} `;
      const what = o.kind === "other" ? `${o.side === "modified" ? "changed: " : ""}${o.text}` : `${sideWord}${o.kind} ${o.name}`;
      const to = o.attachedTo ? `  → ${labelOf(r.methods[o.attachedTo])}` : "";
      const range = o.endLine > o.startLine ? `${o.startLine}-${o.endLine}` : `${o.startLine}`;
      raw(`  ${c("dim", `${basename(o.file)}:${range}`)}  ${what}${to}`);
    }
  }

  if (r.otherFiles.length) {
    raw("");
    raw(c("cyan", "Other files"));
    const letter = { added: "A", deleted: "D", modified: "M", renamed: "R" } as const;
    for (const f of r.otherFiles) raw(`  ${letter[f.status]} ${f.path}`);
  }

  // Align the size and location columns (ignoring ANSI codes). Only method rows set the width.
  const visible = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").length;
  const methodRows = rows.filter((x): x is { left: string; size: string; loc: string } => "left" in x && x.size !== "");
  const leftW = Math.min(70, Math.max(0, ...methodRows.map((x) => visible(x.left))));
  const sizeW = Math.max(0, ...methodRows.filter((x) => !x.size.includes("→")).map((x) => visible(x.size)));
  const padTo = (s: string, w: number) => s + " ".repeat(Math.max(2, w - visible(s) + 2));
  return rows
    .map((x) => {
      if ("raw" in x) return x.raw;
      if (x.size === "") return `${x.left}  ${x.loc}`.trimEnd();
      return (padTo(x.left, leftW) + padTo(x.size, sizeW) + x.loc).trimEnd();
    })
    .join("\n");
}
