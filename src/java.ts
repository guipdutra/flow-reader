import { createRequire } from "node:module";
import { Parser, Language, type Node } from "web-tree-sitter";

export interface ImportInfo {
  text: string;
  simpleName: string;
  line: number;
}

export interface FieldInfo {
  name: string;
  typeName: string;
  className: string;
  startLine: number;
  endLine: number;
}

export interface ClassInfo {
  name: string; // nested names joined with "."
  kind: "class" | "interface" | "enum" | "record";
  supertypes: string[];
  startLine: number;
  endLine: number;
}

export interface CallSite {
  /** Method name, or the class name for `new X(...)`. */
  name: string;
  /** Receiver source text, "new" for constructor calls, null for bare calls. */
  receiver: string | null;
  /** The receiver as an expression to type later; null for bare calls and `new`. */
  recv: Expr;
  /** Constructor type as written, for `new X(...)` (generics stripped, dots kept). */
  newType?: string;
  arity: number;
  args: Expr[];
  line: number;
}

/**
 * Just enough of an expression to work out its static type later.
 *  - type:      a known type as written (literals, `new X()`, casts)
 *  - name:      an identifier that is not a local (a field, or a type for static calls)
 *  - this:      `this`
 *  - call:      a method call, typed by the declared return type of a changed method
 */
export type Expr =
  | { kind: "type"; name: string }
  | { kind: "name"; name: string }
  | { kind: "this" }
  | { kind: "call"; on: Expr; name: string; arity: number }
  | null;

export interface MethodInfo {
  id: string;
  file: string;
  className: string;
  /** "<init>" for constructors. */
  name: string;
  arity: number;
  paramTypes: string[];
  /** Declared return type as written (dots kept); the class name for constructors. */
  returnType: string;
  startLine: number;
  endLine: number;
  /** First line of the javadoc/comments directly above the method (or startLine). */
  spanStart: number;
  isAbstract: boolean;
  calls: CallSite[];
  /** Declared simple type of each parameter and local variable. */
  localTypes: Record<string, string>;
  /** Identifiers used in the body (for attaching fields and imports). */
  identifiers: Set<string>;
}

export interface JavaFile {
  path: string;
  packageName: string;
  imports: ImportInfo[];
  classes: ClassInfo[];
  fields: FieldInfo[];
  methods: MethodInfo[];
}

let parser: Parser | null = null;

export async function initParser(): Promise<void> {
  if (parser) return;
  await Parser.init();
  const require = createRequire(import.meta.url);
  const lang = await Language.load(require.resolve("tree-sitter-java/tree-sitter-java.wasm"));
  parser = new Parser();
  parser.setLanguage(lang);
}

const TYPE_DECLS: Record<string, ClassInfo["kind"]> = {
  class_declaration: "class",
  interface_declaration: "interface",
  enum_declaration: "enum",
  record_declaration: "record",
};

const line = (n: Node) => n.startPosition.row + 1;
const endLine = (n: Node) => n.endPosition.row + 1;

/** Type as written without generics, arrays or varargs; dots (qualifiers) kept. */
export function typeText(text: string): string {
  let t = text.replace(/\s+/g, "");
  let prev = "";
  while (prev !== t) {
    prev = t;
    t = t.replace(/<[^<>]*>/g, "");
  }
  // annotations on types, e.g. "@Nullable String"
  t = t.replace(/@[\w.]+(\([^)]*\))?/g, "");
  return t.replace(/\[\]/g, "").replace(/\.\.\.$/, "");
}

/** Simple type name: drops generics, package qualifiers and array brackets. */
export function simpleType(text: string): string {
  let t = text.replace(/\s+/g, "");
  // strip generic arguments (nested)
  let prev = "";
  while (prev !== t) {
    prev = t;
    t = t.replace(/<[^<>]*>/g, "");
  }
  t = t.replace(/\[\]/g, "").replace(/\.\.\.$/, "");
  const parts = t.split(".");
  return parts[parts.length - 1];
}

export function parseJava(path: string, source: string): JavaFile {
  if (!parser) throw new Error("initParser() must be awaited first");
  const tree = parser.parse(source);
  if (!tree) throw new Error(`failed to parse ${path}`);
  const root = tree.rootNode;

  const file: JavaFile = { path, packageName: "", imports: [], classes: [], fields: [], methods: [] };

  for (const child of root.namedChildren) {
    if (!child) continue;
    if (child.type === "package_declaration") {
      const id = child.namedChildren.find((c) => c && /identifier/.test(c.type));
      file.packageName = id?.text ?? "";
    } else if (child.type === "import_declaration") {
      const text = child.text.replace(/^import\s+/, "").replace(/;\s*$/, "").replace(/^static\s+/, "").trim();
      const parts = text.split(".");
      file.imports.push({ text, simpleName: parts[parts.length - 1], line: line(child) });
    } else if (child.type in TYPE_DECLS) {
      walkType(child, "", file);
    }
  }

  // Disambiguate identical ids (e.g. same signature in two top-level types of one file).
  const seen = new Map<string, number>();
  for (const m of file.methods) {
    const n = seen.get(m.id) ?? 0;
    seen.set(m.id, n + 1);
    if (n > 0) m.id = `${m.id}~${m.startLine}`;
  }
  return file;
}

function walkType(node: Node, outer: string, file: JavaFile): void {
  const nameNode = node.childForFieldName("name");
  const name = outer ? `${outer}.${nameNode?.text}` : (nameNode?.text ?? "?");
  const supertypes: string[] = [];
  for (const c of node.namedChildren) {
    if (!c) continue;
    if (c.type === "superclass" || c.type === "super_interfaces" || c.type === "extends_interfaces") {
      collectTypes(c, supertypes);
    }
  }
  file.classes.push({ name, kind: TYPE_DECLS[node.type], supertypes, startLine: line(node), endLine: endLine(node) });

  const body = node.childForFieldName("body");
  if (!body) return;
  walkBody(body, name, file);
}

function walkBody(body: Node, className: string, file: JavaFile): void {
  for (const member of body.namedChildren) {
    if (!member) continue;
    switch (member.type) {
      case "method_declaration":
      case "constructor_declaration":
      case "compact_constructor_declaration":
        file.methods.push(readMethod(member, className, file));
        break;
      case "field_declaration":
      case "constant_declaration":
        readFields(member, className, file);
        break;
      case "enum_body_declarations":
        walkBody(member, className, file);
        break;
      default:
        if (member.type in TYPE_DECLS) walkType(member, className, file);
    }
  }
}

function collectTypes(node: Node, out: string[]): void {
  for (const c of node.namedChildren) {
    if (!c) continue;
    if (c.type === "type_list") collectTypes(c, out);
    else out.push(typeText(c.text));
  }
}

function readFields(node: Node, className: string, file: JavaFile): void {
  const typeName = typeText(node.childForFieldName("type")?.text ?? "");
  for (const d of node.childrenForFieldName("declarator")) {
    if (!d) continue;
    file.fields.push({
      name: d.childForFieldName("name")?.text ?? "?",
      typeName,
      className,
      startLine: line(node),
      endLine: endLine(node),
    });
  }
}

function readMethod(node: Node, className: string, file: JavaFile): MethodInfo {
  const isCtor = node.type !== "method_declaration";
  const name = isCtor ? "<init>" : (node.childForFieldName("name")?.text ?? "?");
  const localTypes: Record<string, string> = {};
  const paramTypes: string[] = [];
  const params = node.childForFieldName("parameters");
  if (params) {
    for (const p of params.namedChildren) {
      if (!p) continue;
      if (p.type === "formal_parameter" || p.type === "spread_parameter") {
        const typeNode = p.childForFieldName("type") ?? p.namedChildren.find((c) => c && /type/.test(c.type));
        const full = typeText(typeNode?.text ?? "?");
        const t = full.split(".").pop()!;
        paramTypes.push(t);
        const nameNode =
          p.childForFieldName("name") ??
          p.namedChildren.find((c) => c?.type === "variable_declarator")?.childForFieldName("name");
        if (nameNode) localTypes[nameNode.text] = full;
      }
    }
  }
  const body = node.childForFieldName("body");
  const calls: CallSite[] = [];
  const identifiers = new Set<string>();
  if (body) collectBody(body, calls, localTypes, identifiers);
  // Types in the signature count as uses too (for attaching imports).
  for (const sig of [params, node.childForFieldName("type")]) {
    if (sig) collectBody(sig, [], {}, identifiers);
  }

  // Comments directly above the method (javadoc) belong to it.
  let spanStart = line(node);
  for (let prev = node.previousNamedSibling; prev; prev = prev.previousNamedSibling) {
    if (!/comment/.test(prev.type) || endLine(prev) < spanStart - 1) break;
    spanStart = line(prev);
  }

  const pkg = file.packageName ? `${file.packageName}.` : "";
  const returnType = isCtor ? className : typeText(node.childForFieldName("type")?.text ?? "void");
  return {
    id: `${pkg}${className}#${name}(${paramTypes.join(",")})`,
    file: file.path,
    className,
    name,
    arity: paramTypes.length,
    paramTypes,
    returnType,
    startLine: line(node),
    endLine: endLine(node),
    spanStart,
    isAbstract: !body,
    calls,
    localTypes,
    identifiers,
  };
}

function argCount(node: Node | null): number {
  if (!node) return 0;
  return node.namedChildren.filter((c) => c && c.type !== "comment" && c.type !== "line_comment" && c.type !== "block_comment").length;
}

const LITERAL_TYPES: Record<string, string> = {
  string_literal: "String",
  text_block: "String",
  character_literal: "char",
  true: "boolean",
  false: "boolean",
  class_literal: "Class",
  null_literal: "null",
};

const QUALIFIED_TYPE = /^([a-z_$][\w$]*\.)+[A-Z][\w$]*$/;

export function exprOf(n: Node | null, localTypes: Record<string, string>): Expr {
  if (!n) return null;
  if (n.type in LITERAL_TYPES) return { kind: "type", name: LITERAL_TYPES[n.type] };
  switch (n.type) {
    case "decimal_integer_literal":
    case "hex_integer_literal":
    case "octal_integer_literal":
    case "binary_integer_literal":
      return { kind: "type", name: /[lL]$/.test(n.text) ? "long" : "int" };
    case "decimal_floating_point_literal":
      return { kind: "type", name: /[fF]$/.test(n.text) ? "float" : "double" };
    case "object_creation_expression":
    case "cast_expression":
      return { kind: "type", name: typeText(n.childForFieldName("type")?.text ?? "?") };
    case "this":
      return { kind: "this" };
    case "identifier":
      return localTypes[n.text] ? { kind: "type", name: localTypes[n.text] } : { kind: "name", name: n.text };
    case "parenthesized_expression":
      return exprOf(n.namedChildren.find((c) => c && !/comment/.test(c.type)) ?? null, localTypes);
    case "field_access": {
      const obj = n.childForFieldName("object");
      if (obj?.type === "this") return { kind: "name", name: n.childForFieldName("field")?.text ?? "?" };
      const text = n.text.replace(/\s+/g, "");
      if (QUALIFIED_TYPE.test(text)) return { kind: "type", name: text };
      return null;
    }
    case "scoped_identifier": {
      const text = n.text.replace(/\s+/g, "");
      return QUALIFIED_TYPE.test(text) ? { kind: "type", name: text } : null;
    }
    case "method_invocation": {
      const obj = n.childForFieldName("object");
      return {
        kind: "call",
        on: obj ? exprOf(obj, localTypes) : { kind: "this" },
        name: n.childForFieldName("name")?.text ?? "?",
        arity: argCount(n.childForFieldName("arguments")),
      };
    }
    default:
      return null;
  }
}

function argExprs(args: Node | null, localTypes: Record<string, string>): Expr[] {
  if (!args) return [];
  return args.namedChildren.filter((c): c is Node => !!c && !/comment/.test(c.type)).map((a) => exprOf(a, localTypes));
}

function collectBody(node: Node, calls: CallSite[], localTypes: Record<string, string>, ids: Set<string>): void {
  // Iterative walk. Declarations are read on the way down; calls are recorded on the
  // way up (after their receiver and arguments), which is Java's evaluation order.
  const stack: Array<{ n: Node; exit: boolean }> = [{ n: node, exit: false }];
  while (stack.length) {
    const { n, exit } = stack.pop()!;
    const isCall =
      n.type === "method_invocation" || n.type === "object_creation_expression" || n.type === "explicit_constructor_invocation";
    if (!exit && isCall) stack.push({ n, exit: true });
    if (exit) switch (n.type) {
      case "explicit_constructor_invocation": {
        const kind = n.childForFieldName("constructor")?.type === "super" ? "super" : "this";
        calls.push({
          name: "<init>",
          receiver: kind,
          recv: null,
          arity: argCount(n.childForFieldName("arguments")),
          args: argExprs(n.childForFieldName("arguments"), localTypes),
          line: line(n),
        });
        break;
      }
      case "method_invocation": {
        const obj = n.childForFieldName("object");
        calls.push({
          name: n.childForFieldName("name")?.text ?? "?",
          receiver: obj ? obj.text.replace(/\s+/g, "") : null,
          recv: obj ? exprOf(obj, localTypes) : null,
          arity: argCount(n.childForFieldName("arguments")),
          args: argExprs(n.childForFieldName("arguments"), localTypes),
          line: line(n),
        });
        break;
      }
      case "object_creation_expression": {
        calls.push({
          name: simpleType(n.childForFieldName("type")?.text ?? "?"),
          receiver: "new",
          recv: null,
          newType: typeText(n.childForFieldName("type")?.text ?? "?"),
          arity: argCount(n.childForFieldName("arguments")),
          args: argExprs(n.childForFieldName("arguments"), localTypes),
          line: line(n),
        });
        break;
      }
    }
    if (exit) continue;
    switch (n.type) {
      case "local_variable_declaration": {
        const t = typeText(n.childForFieldName("type")?.text ?? "?");
        for (const d of n.childrenForFieldName("declarator")) {
          const nm = d?.childForFieldName("name")?.text;
          if (nm) localTypes[nm] = t;
        }
        break;
      }
      case "enhanced_for_statement":
      case "catch_formal_parameter": {
        const t = n.childForFieldName("type") ?? n.namedChildren.find((c) => c?.type === "catch_type");
        const nm = n.childForFieldName("name");
        if (t && nm) localTypes[nm.text] = typeText(t.text.split("|")[0]);
        break;
      }
      case "identifier":
      case "type_identifier":
        ids.add(n.text);
        break;
    }
    const kids = n.namedChildren;
    for (let i = kids.length - 1; i >= 0; i--) {
      const k = kids[i];
      if (k) stack.push({ n: k, exit: false });
    }
  }
}
