/**
 * The "flow JSON": everything a front end (terminal, viewer) needs to show a
 * diff in call order. Plain data, serializable as-is.
 */

export interface ChangedMethod {
  id: string;
  file: string;
  className: string;
  name: string;
  arity: number;
  paramTypes: string[];
  startLine: number;
  endLine: number;
  status: "added" | "modified";
  /** Added lines inside the method (head side). */
  added: number;
  /** Removed lines attributed to the method (base side). */
  removed: number;
  isTest: boolean;
  isAbstract: boolean;
}

export interface DeletedMethod {
  id: string;
  file: string;
  className: string;
  name: string;
  arity: number;
  startLine: number;
  endLine: number;
}

export interface Edge {
  from: string;
  to: string;
  /** Line of the call in `from` (head side). */
  line: number;
  /** Set when the edge goes through a supertype, e.g. "interface Port". */
  via?: string;
}

export type UnresolvedReason = "overload" | "multiple-implementations" | "unknown-receiver" | "not-in-scope";

export interface Unresolved {
  from: string;
  /** Call as written, e.g. "gateway.submit". */
  call: string;
  line: number;
  candidates: string[];
  reason: UnresolvedReason;
}

export interface ChainNode {
  id: string;
  /** True when this method is shown in full elsewhere (earlier chain or earlier in this one). */
  ref: boolean;
  /** Index of the chain where the method is shown in full, when ref. */
  refChain?: number;
  /** Line in the parent where the call happens. */
  callLine?: number;
  via?: string;
  children: ChainNode[];
}

export interface Chain {
  root: ChainNode;
  /** Changed lines of the methods shown in full in this chain. */
  changedLines: number;
  isTest: boolean;
}

export interface OutsideChange {
  file: string;
  kind: "import" | "field" | "other";
  side: "added" | "removed" | "modified";
  /** Import simple name, field name, or "" for other. */
  name: string;
  startLine: number;
  endLine: number;
  /** First line of the change, trimmed. */
  text: string;
  attachedTo?: string;
}

export interface OtherFile {
  path: string;
  status: "added" | "deleted" | "modified" | "renamed";
}

export interface FlowResult {
  baseLabel: string;
  headLabel: string;
  methods: Record<string, ChangedMethod>;
  edges: Edge[];
  unresolved: Unresolved[];
  chains: Chain[];
  /** Changed methods with no call relation to other changed methods. */
  loose: string[];
  deleted: DeletedMethod[];
  outside: OutsideChange[];
  otherFiles: OtherFile[];
  stats: { files: number; javaFiles: number; changedMethods: number };
}
