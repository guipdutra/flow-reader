import type { Expr, JavaFile, MethodInfo } from "./java.js";
import type { ChangedMethod, Edge, Unresolved } from "./model.js";

/**
 * Links calls inside changed methods to other changed methods.
 *
 * Types are tracked as fully qualified names where they can be worked out from the
 * file's package, enclosing classes and imports. A type that isn't one of the classes
 * in the diff gets an "ext:" prefix: calls on it never link to anything. When a call
 * can't be pinned to exactly one changed method, it is reported as unresolved,
 * never guessed.
 */

interface ClassEntry {
  file: JavaFile;
  name: string;
  kind: string;
  supertypes: string[]; // qualified
}

interface Ctx {
  file: JavaFile;
  className: string;
}

const lastSeg = (name: string) => name.split(".").pop()!;
const qualify = (pkg: string, name: string) => (pkg ? `${pkg}.${name}` : name);
const EXT = "ext:";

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
const PRIMITIVES = new Set([...Object.keys(BOXES), "void"]);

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

export function resolveCalls(
  headFiles: JavaFile[],
  methods: Record<string, ChangedMethod>,
  infos: Map<string, { info: MethodInfo; file: JavaFile }>,
): { edges: Edge[]; unresolved: Unresolved[] } {
  // ---- class index
  const classes = new Map<string, ClassEntry>();
  for (const f of headFiles) {
    for (const c of f.classes) classes.set(qualify(f.packageName, c.name), { file: f, name: c.name, kind: c.kind, supertypes: [] });
  }

  const fqOf = (typeName: string, ctx: Ctx): string => {
    if (PRIMITIVES.has(typeName) || typeName === "null") return typeName;
    if (/^[a-z_$]/.test(typeName) && typeName.includes(".")) {
      return classes.has(typeName) ? typeName : EXT + typeName; // already fully qualified
    }
    const [head, ...rest] = typeName.split(".");
    const suffix = rest.length ? `.${rest.join(".")}` : "";
    const pkg = ctx.file.packageName;
    const withSuffix = (fq: string) => {
      const full = fq + suffix;
      return classes.has(full) ? full : EXT + full;
    };
    // Enclosing classes, innermost first; i = 0 is a top-level class of the same package.
    const parts = ctx.className.split(".");
    for (let i = parts.length; i >= 0; i--) {
      const fq = qualify(pkg, [...parts.slice(0, i), head].join("."));
      if (classes.has(fq)) return withSuffix(fq);
    }
    // Member types inherited from the supertypes of enclosing classes.
    for (let i = parts.length; i > 0; i--) {
      const seen = new Set<string>();
      const stack = [...(classes.get(qualify(pkg, parts.slice(0, i).join(".")))?.supertypes ?? [])];
      while (stack.length) {
        const sup = stack.pop()!;
        if (seen.has(sup) || sup.startsWith(EXT)) continue;
        seen.add(sup);
        if (classes.has(`${sup}.${head}`)) return withSuffix(`${sup}.${head}`);
        stack.push(...(classes.get(sup)?.supertypes ?? []));
      }
    }
    const imp = ctx.file.imports.find((x) => x.simpleName === head);
    if (imp) return withSuffix(imp.text);
    for (const w of ctx.file.imports.filter((x) => x.simpleName === "*")) {
      const fq = `${w.text.slice(0, -2)}.${head}`;
      if (classes.has(fq)) return withSuffix(fq);
    }
    return EXT + typeName;
  };

  // Twice: the second pass can see member types inherited through supertypes found in the first.
  for (let pass = 0; pass < 2; pass++) {
    for (const [fq, entry] of classes) {
      const c = entry.file.classes.find((x) => qualify(entry.file.packageName, x.name) === fq)!;
      entry.supertypes = c.supertypes.map((s) => fqOf(s, { file: entry.file, className: c.name }));
    }
  }

  const classOf = (id: string) => {
    const x = infos.get(id)!;
    return qualify(x.file.packageName, x.info.className);
  };
  const changed = Object.values(methods);

  const typeOf = (e: Expr, ctx: Ctx, m: MethodInfo, depth = 0): string | null => {
    if (!e || depth > 8) return null;
    switch (e.kind) {
      case "type":
        return fqOf(e.name, ctx);
      case "this":
        return qualify(ctx.file.packageName, ctx.className);
      case "name": {
        const field =
          ctx.file.fields.find((f) => f.name === e.name && f.className === ctx.className) ??
          ctx.file.fields.find((f) => f.name === e.name);
        if (field) return fqOf(field.typeName, ctx);
        if (/^[A-Z]/.test(e.name)) return fqOf(e.name, ctx); // Type.staticMethod()
        return null;
      }
      case "call": {
        const on = typeOf(e.on, ctx, m, depth + 1);
        if (!on || on.startsWith(EXT)) return null;
        const returns = new Set<string>();
        for (const x of changed) {
          if (x.name !== e.name || x.arity !== e.arity || classOf(x.id) !== on) continue;
          const callee = infos.get(x.id)!;
          returns.add(fqOf(callee.info.returnType, { file: callee.file, className: callee.info.className }));
        }
        return returns.size === 1 ? [...returns][0] : null;
      }
    }
  };

  const simpleName = (t: string | null) => (t === null ? null : lastSeg(t.startsWith(EXT) ? t.slice(EXT.length) : t));
  const supertypesBySimple = new Map<string, string[]>();
  for (const [fq, entry] of classes) supertypesBySimple.set(lastSeg(fq), entry.supertypes.map((s) => simpleName(s)!));

  const pick = (cands: ChangedMethod[], args: (string | null)[]) => {
    if (cands.length < 2) return cands;
    const supers = (c: string) => supertypesBySimple.get(c) ?? null;
    const ok = cands.filter((x) =>
      x.paramTypes.every((p, i) => {
        const arg = args[i] ?? null;
        // A JDK class can't extend or implement a type from this codebase.
        if (arg?.startsWith(`${EXT}java.`) || arg?.startsWith(`${EXT}javax.`)) {
          if (supertypesBySimple.has(p)) return false;
        }
        return compatible(simpleName(arg), p, supers);
      }),
    );
    return ok.length ? ok : cands;
  };

  // ---- edges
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
    const ctx: Ctx = { file, className: m.className };
    const callerIsTest = methods[m.id].isTest;
    const callerFq = qualify(file.packageName, m.className);

    for (const c of m.calls) {
      const isNew = c.receiver === "new";
      const name = isNew ? "<init>" : c.name;
      const candidates = changed.filter(
        (x) => x.name === name && x.arity === c.arity && x.id !== m.id && (callerIsTest || !x.isTest),
      );
      if (!candidates.length) continue;

      const args = c.args.map((a) => typeOf(a, ctx, m));
      const callText = isNew
        ? `new ${c.name}`
        : c.name === "<init>"
          ? (c.receiver ?? "this")
          : c.receiver
            ? `${c.receiver}.${c.name}`
            : c.name;
      const fail = (reason: Unresolved["reason"], cands: ChangedMethod[]) =>
        unresolved.push({ from: m.id, call: callText, line: c.line, candidates: cands.map((x) => x.id), reason });
      const link = (cands: ChangedMethod[], via?: string) => {
        const picked = pick(cands, args);
        if (picked.length === 1) addEdge({ from: m.id, to: picked[0].id, line: c.line, ...(via ? { via } : {}) });
        else if (picked.length > 1) fail("overload", picked);
        return picked.length > 0;
      };

      if (isNew) {
        const type = fqOf(c.newType ?? c.name, ctx);
        link(candidates.filter((x) => classOf(x.id) === type));
        continue;
      }

      // Bare call, this.x(), super.x(): the caller's own class, enclosing classes, supertypes, static imports.
      if (c.receiver === null || c.receiver === "this" || c.receiver === "super") {
        const family = new Set<string>();
        if (c.name === "<init>") {
          // this(...) / super(...): only the class itself, or only its supertypes.
          if (c.receiver === "this") family.add(callerFq);
          else for (const s of classes.get(callerFq)?.supertypes ?? []) family.add(s);
          link(candidates.filter((x) => family.has(classOf(x.id))));
          continue;
        }
        if (c.receiver !== "super") {
          const parts = m.className.split(".");
          for (let i = parts.length; i > 0; i--) family.add(qualify(file.packageName, parts.slice(0, i).join(".")));
        }
        for (const s of classes.get(callerFq)?.supertypes ?? []) family.add(s);
        for (const imp of file.imports) {
          if (imp.simpleName === c.name) family.add(imp.text.slice(0, imp.text.lastIndexOf(".")));
        }
        link(candidates.filter((x) => family.has(classOf(x.id))));
        continue;
      }

      const type = typeOf(c.recv, ctx, m);
      if (type === null) {
        fail("unknown-receiver", candidates);
        continue;
      }
      // A type outside the diff can still be an unchanged interface that changed classes implement.
      if (!type.startsWith(EXT) && link(candidates.filter((x) => classOf(x.id) === type))) continue;

      const impls = candidates.filter((x) => classes.get(classOf(x.id))?.supertypes.includes(type));
      if (impls.length === 1) {
        const kind = classes.get(type)?.kind;
        const via = kind === "class" ? `extends ${simpleName(type)}` : `interface ${simpleName(type)}`;
        link(impls, via);
      } else if (impls.length > 1) {
        fail("multiple-implementations", impls);
      }
    }
  }

  // A changed abstract method leads to its changed implementations.
  for (const a of changed.filter((x) => x.isAbstract)) {
    const owner = classOf(a.id);
    for (const impl of changed) {
      if (impl.isAbstract || impl.name !== a.name || impl.arity !== a.arity) continue;
      if (classes.get(classOf(impl.id))?.supertypes.includes(owner)) {
        addEdge({ from: a.id, to: impl.id, line: a.startLine, via: "implementation" });
      }
    }
  }

  edges.sort((a, b) => a.from.localeCompare(b.from) || a.line - b.line);
  return { edges, unresolved };
}

function compatible(arg: string | null, param: string, supertypesOf: (c: string) => string[] | null): boolean {
  if (arg === null) return true;
  if (arg === param || param === "Object") return true;
  if (/^[A-Z][A-Z0-9]?$/.test(param)) return true; // type variable like T, E, K
  if (arg === "null") return !PRIMITIVES.has(param);
  if (BOXES[arg] === param || BOXES[param] === arg) return true;
  const widen: Record<string, string[]> = { int: ["long", "float", "double"], long: ["float", "double"], float: ["double"], char: ["int", "long"] };
  if (widen[arg]?.includes(param)) return true;
  const known = supertypesOf(arg);
  if (known !== null) {
    // A class in the diff: we see its declared supertypes. Walk them; a supertype we
    // can't see might lead anywhere, so it keeps the door open.
    const seen = new Set<string>();
    const stack = [...known];
    while (stack.length) {
      const s = stack.pop()!;
      if (s === param) return true;
      if (seen.has(s)) continue;
      seen.add(s);
      const next = supertypesOf(s);
      if (next === null) return true;
      stack.push(...next);
    }
    return false;
  }
  if (PRIMITIVES.has(arg)) {
    const boxed = BOXES[arg];
    return param === "Number" ? arg !== "boolean" && arg !== "char" : (FINAL_SUPERS[boxed]?.includes(param) ?? false);
  }
  if (PRIMITIVES.has(param) || param in FINAL_SUPERS) return false;
  if (arg in FINAL_SUPERS) return FINAL_SUPERS[arg].includes(param);
  return true; // two non-JDK types we can't see the relationship of: don't rule it out
}
