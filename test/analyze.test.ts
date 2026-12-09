import { describe, it, expect, beforeAll } from "vitest";
import { initParser } from "../src/java.js";
import { analyzeRepo } from "../src/analyze.js";
import type { ChainNode, FlowResult } from "../src/model.js";
import { makeRepo, java } from "./helpers.js";

beforeAll(async () => {
  await initParser();
});

const P = "src/main/java/com/ex/refund/";
const T = "src/test/java/com/ex/refund/";

const BASE = {
  [P + "RefundController.java"]: java([
    "package com.ex.refund;",
    "public class RefundController {",
    "  private RefundService service;",
    "  public void refund(String id) {",
    "    service.refund(id);",
    "  }",
    "}",
  ]),
  [P + "RefundService.java"]: java([
    "package com.ex.refund;",
    "public class RefundService {",
    "  private PaymentGateway gateway;",
    "  public void refund(String id) {",
    "    gateway.submit(id);",
    "  }",
    "  public void legacy() {",
    "    System.out.println(1);",
    "  }",
    "}",
  ]),
  [P + "RefundRepository.java"]: java([
    "package com.ex.refund;",
    "public class RefundRepository {",
    "  public static void save(String id) {}",
    "}",
  ]),
  [P + "PaymentGateway.java"]: java(["package com.ex.refund;", "public interface PaymentGateway {", "  void submit(String id);", "}"]),
  [P + "StripeGateway.java"]: java([
    "package com.ex.refund;",
    "public class StripeGateway implements PaymentGateway {",
    "  public void submit(String id) {",
    "  }",
    "}",
  ]),
  [P + "AdyenGateway.java"]: java([
    "package com.ex.refund;",
    "public class AdyenGateway implements PaymentGateway {",
    "  public void submit(String id) {",
    "  }",
    "}",
  ]),
  [P + "RefundDto.java"]: java(["package com.ex.refund;", "public class RefundDto {", "  public String toString() { return \"a\"; }", "}"]),
  "README.md": "hello\n",
};

const HEAD = {
  [P + "RefundController.java"]: java([
    "package com.ex.refund;",
    "public class RefundController {",
    "  private RefundService service;",
    "  public void refund(String id) {",
    "    service.refund(id);",
    "  }",
    "  public void retry(String id) {",
    "    service.retryRefund(id, 1);",
    "  }",
    "}",
  ]),
  [P + "RefundService.java"]: java([
    "package com.ex.refund;",
    "import java.time.Duration;",
    "public class RefundService {",
    "  private static final int MAX_RETRIES = 3;",
    "  private PaymentGateway gateway;",
    "  private RetryPolicy policy;",
    "  public void refund(String id) {",
    "    gateway.submit(id);",
    "  }",
    "  public void retryRefund(String id, int attempt) {",
    "    if (attempt > MAX_RETRIES) return;",
    "    Duration d = policy.nextDelay(attempt);",
    "    RefundRepository.markRetrying(id);",
    "    gateway.submit(id);",
    "  }",
    "}",
  ]),
  [P + "RetryPolicy.java"]: java([
    "package com.ex.refund;",
    "import java.time.Duration;",
    "public class RetryPolicy {",
    "  public Duration nextDelay(int attempt) {",
    "    return Duration.ofSeconds(attempt * 2);",
    "  }",
    "}",
  ]),
  [P + "RefundRepository.java"]: java([
    "package com.ex.refund;",
    "public class RefundRepository {",
    "  public static void save(String id) {}",
    "  public static void markRetrying(String id) {",
    "    save(id);",
    "  }",
    "}",
  ]),
  [P + "StripeGateway.java"]: java([
    "package com.ex.refund;",
    "public class StripeGateway implements PaymentGateway {",
    "  public void submit(String id) {",
    "    log(id);",
    "  }",
    "  void log(String id) {}",
    "}",
  ]),
  [P + "AdyenGateway.java"]: java([
    "package com.ex.refund;",
    "public class AdyenGateway implements PaymentGateway {",
    "  public void submit(String id) {",
    "    System.out.println(id);",
    "  }",
    "}",
  ]),
  [P + "RefundRetryJob.java"]: java([
    "package com.ex.refund;",
    "public class RefundRetryJob {",
    "  private RefundService service;",
    "  public void run() {",
    "    service.retryRefund(\"x\", 2);",
    "  }",
    "}",
  ]),
  [T + "RefundServiceTest.java"]: java([
    "package com.ex.refund;",
    "public class RefundServiceTest {",
    "  void retriesOnce() {",
    "    new RefundService().retryRefund(\"x\", 1);",
    "    RefundService s = new RefundService();",
    "    s.retryRefund(\"y\", 1);",
    "  }",
    "}",
  ]),
  [P + "RefundDto.java"]: java(["package com.ex.refund;", "public class RefundDto {", "  public String toString() { return \"b\"; }", "}"]),
  "README.md": "hello world\n",
};

function label(r: FlowResult, id: string): string {
  const m = r.methods[id];
  return `${m.className}.${m.name}`;
}

function render(r: FlowResult, n: ChainNode, depth = 0): string[] {
  const own = `${"  ".repeat(depth)}${label(r, n.id)}${n.ref ? " (ref)" : ""}${n.via ? ` [${n.via}]` : ""}`;
  return [own, ...n.children.flatMap((c) => render(r, c, depth + 1))];
}

describe("analyzeRepo (commit range)", () => {
  let r: FlowResult;
  beforeAll(async () => {
    const dir = makeRepo(BASE, HEAD);
    r = await analyzeRepo(dir, "main..feature");
  });

  it("orders chains largest first, production before tests, repeats as refs", () => {
    const chains = r.chains.map((c) => render(r, c.root).join("\n"));
    expect(chains).toEqual([
      [
        "RefundController.retry",
        "  RefundService.retryRefund",
        "    RetryPolicy.nextDelay",
        "    RefundRepository.markRetrying",
      ].join("\n"),
      ["RefundRetryJob.run", "  RefundService.retryRefund (ref)"].join("\n"),
      ["StripeGateway.submit", "  StripeGateway.log"].join("\n"),
      ["RefundServiceTest.retriesOnce", "  RefundService.retryRefund (ref)"].join("\n"),
    ]);
    expect(r.chains.map((c) => c.isTest)).toEqual([false, false, false, true]);
  });

  it("marks calls it cannot resolve instead of guessing", () => {
    const retry = Object.values(r.methods).find((m) => m.name === "retryRefund")!;
    const u = r.unresolved.filter((x) => x.from === retry.id);
    expect(u).toHaveLength(1);
    expect(u[0]).toMatchObject({ call: "gateway.submit", line: 14, reason: "multiple-implementations" });
    expect(u[0].candidates.map((id) => label(r, id)).sort()).toEqual(["AdyenGateway.submit", "StripeGateway.submit"]);
  });

  it("lists unconnected changed methods as loose, never drops them", () => {
    expect(r.loose.map((id) => label(r, id)).sort()).toEqual(["AdyenGateway.submit", "RefundDto.toString"]);
  });

  it("reports deleted methods separately", () => {
    expect(r.deleted.map((d) => `${d.className}.${d.name}`)).toEqual(["RefundService.legacy"]);
  });

  it("attaches changed fields and imports to the method that uses them", () => {
    const retry = Object.values(r.methods).find((m) => m.name === "retryRefund")!;
    const kinds = r.outside.filter((o) => o.attachedTo === retry.id).map((o) => `${o.kind}:${o.name}`);
    expect(kinds.sort()).toEqual(["field:MAX_RETRIES", "field:policy", "import:Duration"].sort());
  });

  it("lists non-Java files", () => {
    expect(r.otherFiles).toEqual([{ path: "README.md", status: "modified" }]);
  });

  it("counts changed lines per method", () => {
    const retry = Object.values(r.methods).find((m) => m.name === "retryRefund")!;
    expect(retry.status).toBe("added");
    expect(retry.added).toBeGreaterThanOrEqual(5);
    const submit = Object.values(r.methods).find((m) => m.className === "AdyenGateway")!;
    expect(submit.status).toBe("modified");
    expect(submit.added).toBe(1);
  });
});

describe("interface resolution", () => {
  it("follows a call through an interface when exactly one changed class implements it", async () => {
    const dir = makeRepo(
      {
        "A.java": java(["interface Port { void send(int x); }"]),
        "B.java": java(["class Impl implements Port {", "  public void send(int x) {", "  }", "}"]),
        "C.java": java(["class User {", "  Port port;", "  void go() {", "  }", "}"]),
      },
      {
        "B.java": java(["class Impl implements Port {", "  public void send(int x) {", "    x++;", "  }", "}"]),
        "C.java": java(["class User {", "  Port port;", "  void go() {", "    port.send(1);", "  }", "}"]),
      },
    );
    const r = await analyzeRepo(dir, "main..feature");
    expect(r.chains).toHaveLength(1);
    expect(render(r, r.chains[0].root)).toEqual(["User.go", "  Impl.send [interface Port]"]);
  });

  it("resolves bare calls and this-calls to the same class, and constructors", async () => {
    const dir = makeRepo(
      { "A.java": java(["class A {", "}"]) },
      {
        "A.java": java([
          "class A {",
          "  A(int x) {",
          "  }",
          "  void top() {",
          "    helper();",
          "    this.other();",
          "    new A(1);",
          "  }",
          "  void helper() {",
          "  }",
          "  void other() {",
          "  }",
          "}",
        ]),
      },
    );
    const r = await analyzeRepo(dir, "main..feature");
    expect(render(r, r.chains[0].root)).toEqual(["A.top", "  A.helper", "  A.other", "  A.<init>"]);
  });

  it("does not guess between overloads with the same arity", async () => {
    const dir = makeRepo(
      { "A.java": java(["class A {", "}"]) },
      {
        "A.java": java([
          "class A {",
          "  void top(Object o) {",
          "    put(o);",
          "  }",
          "  void put(String s) {",
          "  }",
          "  void put(Integer i) {",
          "  }",
          "}",
        ]),
      },
    );
    const r = await analyzeRepo(dir, "main..feature");
    expect(r.unresolved.map((u) => u.reason)).toEqual(["overload"]);
    expect(r.chains).toHaveLength(0);
    expect(r.loose).toHaveLength(3);
  });
});

describe("working tree mode", () => {
  it("includes uncommitted and untracked changes against main", async () => {
    const dir = makeRepo(
      { "A.java": java(["class A {", "  void a() {", "  }", "}"]) },
      {
        "A.java": java(["class A {", "  void a() {", "    new B().b();", "  }", "}"]),
        "B.java": java(["class B {", "  void b() {", "  }", "}"]),
      },
      { commitHead: false },
    );
    const r = await analyzeRepo(dir, undefined);
    expect(render(r, r.chains[0].root)).toEqual(["A.a", "  B.b"]);
    expect(r.headLabel).toBe("working tree");
  });
});

describe("outside-method changes", () => {
  it("reports a changed class header or field as one modified item, not added + removed", async () => {
    const dir = makeRepo(
      { "S.java": java(["public class S {", "  private int count;", "  void a() {", "  }", "}"]) },
      { "S.java": java(["public final class S {", "  private long count;", "  void a() {", "  }", "}"]) },
    );
    const r = await analyzeRepo(dir, "main..feature");
    expect(r.outside.map((o) => `${o.side}:${o.kind}:${o.kind === "other" ? o.text : o.name}`)).toEqual([
      "modified:other:public final class S {",
      "modified:field:count",
    ]);
  });
});

describe("overloads and scope", () => {
  it("picks the overload whose parameter types match the argument types", async () => {
    const dir = makeRepo(
      { "G.java": java(["class G {", "}"]) },
      {
        "G.java": java([
          "class G {",
          "  void top(Reader r) {",
          "    from(\"json\", Foo.class);",
          "    from(r, Foo.class);",
          "    from(null, 3);",
          "  }",
          "  Object from(String s, Class c) {",
          "    return null;",
          "  }",
          "  Object from(Reader r, Class c) {",
          "    return null;",
          "  }",
          "  Object from(String s, int n) {",
          "    return null;",
          "  }",
          "}",
        ]),
      },
    );
    const r = await analyzeRepo(dir, "main..feature");
    expect(r.unresolved).toEqual([]);
    const kids = r.chains[0].root.children.map((c) => r.methods[c.id].paramTypes.join(","));
    expect(kids).toEqual(["String,Class", "Reader,Class", "String,int"]);
  });

  it("never links production code to methods in test files", async () => {
    const dir = makeRepo(
      { "src/main/java/P.java": java(["class P {", "}"]), "src/test/java/PTest.java": java(["class PTest {", "}"]) },
      {
        "src/main/java/P.java": java(["class P {", "  int run(java.util.List xs) {", "    return xs.stream().count();", "  }", "}"]),
        "src/test/java/PTest.java": java(["class PTest {", "  long count() {", "    return 1;", "  }", "}"]),
      },
    );
    const r = await analyzeRepo(dir, "main..feature");
    expect(r.unresolved).toEqual([]);
  });

  it("counts a method's javadoc and annotations as part of the method", async () => {
    const dir = makeRepo(
      { "D.java": java(["class D {", "  void a() {", "  }", "}"]) },
      { "D.java": java(["class D {", "  /**", "   * Does a.", "   */", "  void a() {", "  }", "}"]) },
    );
    const r = await analyzeRepo(dir, "main..feature");
    expect(r.outside).toEqual([]);
    const a = Object.values(r.methods)[0];
    expect(a.added).toBe(3);
    expect(a.startLine).toBe(5);
  });

  it("labels an outside change by its declaration, not by a leading comment or annotation", async () => {
    const dir = makeRepo(
      { "E.java": java(["class E {", "}"]) },
      { "E.java": java(["class E {", "  @SuppressWarnings(\"x\")", "  static class Inner {}", "}"]) },
    );
    const r = await analyzeRepo(dir, "main..feature");
    expect(r.outside.map((o) => o.text)).toEqual(["static class Inner {}"]);
  });
});

describe("type names and visibility", () => {
  const REGEX = java([
    "package org.ex.helper;",
    "public class Regex {",
    "  public static Regex compile(String s) {",
    "    return new Regex();",
    "  }",
    "  public Matcher matcher(String in) {",
    "    return null;",
    "  }",
    "  public interface Matcher {",
    "    boolean find();",
    "  }",
    "}",
  ]);

  it("ignores static calls on fully qualified external types", async () => {
    const dir = makeRepo(
      { "src/org/ex/helper/Regex.java": java(["package org.ex.helper;", "public class Regex {", "}"]) },
      {
        "src/org/ex/helper/Regex.java": REGEX,
        "src/org/ex/helper/Re2j.java": java([
          "package org.ex.helper;",
          "class Re2j {",
          "  static Object make(String s) {",
          "    return com.google.re2j.Pattern.compile(s);",
          "  }",
          "}",
        ]),
      },
    );
    const r = await analyzeRepo(dir, "main..feature");
    expect(r.unresolved).toEqual([]);
  });

  it("does not confuse an imported external type with a changed class of the same simple name", async () => {
    const dir = makeRepo(
      { "src/org/ex/helper/Regex.java": java(["package org.ex.helper;", "public class Regex {", "}"]) },
      {
        "src/org/ex/helper/Regex.java": REGEX,
        "src/org/ex/helper/Re2jMatcher.java": java([
          "package org.ex.helper;",
          "import com.google.re2j.Matcher;",
          "class Re2jMatcher implements Regex.Matcher {",
          "  private Matcher delegate;",
          "  public boolean find() {",
          "    return delegate.find();",
          "  }",
          "}",
        ]),
      },
    );
    const r = await analyzeRepo(dir, "main..feature");
    const label = (id: string) => `${r.methods[id].className}.${r.methods[id].name}`;
    expect(r.edges.map((e) => `${label(e.from)} -> ${label(e.to)}`)).not.toContain("Re2jMatcher.find -> Regex.Matcher.find");
  });

  it("uses the return type of a changed method for arguments and receivers", async () => {
    const dir = makeRepo(
      { "src/org/ex/helper/Regex.java": java(["package org.ex.helper;", "public class Regex {", "}"]) },
      {
        "src/org/ex/helper/Regex.java": REGEX,
        "src/org/ex/select/Eval.java": java([
          "package org.ex.select;",
          "import org.ex.helper.Regex;",
          "import java.util.regex.Pattern;",
          "class Eval {",
          "  private Regex pattern;",
          "  Eval(Regex r) {",
          "  }",
          "  Eval(Pattern p) {",
          "  }",
          "  static Eval of(String s) {",
          "    return new Eval(Regex.compile(s));",
          "  }",
          "  boolean matches(String s) {",
          "    return pattern.matcher(s).find();",
          "  }",
          "}",
        ]),
      },
    );
    const r = await analyzeRepo(dir, "main..feature");
    expect(r.unresolved).toEqual([]);
    const label = (id: string) => `${r.methods[id].className}.${r.methods[id].name}(${r.methods[id].paramTypes.join(",")})`;
    const edges = r.edges.map((e) => `${label(e.from)} -> ${label(e.to)}`);
    expect(edges).toContain("Eval.of(String) -> Eval.<init>(Regex)");
    expect(edges).toContain("Eval.matches(String) -> Regex.Matcher.find()");
  });
});

describe("inherited member types and evaluation order", () => {
  it("resolves a nested type inherited from the superclass of an enclosing class", async () => {
    const dir = makeRepo(
      { "src/p/Regex.java": java(["package p;", "public class Regex {", "}"]) },
      {
        "src/p/Regex.java": java([
          "package p;",
          "public class Regex {",
          "  public interface Matcher {",
          "    boolean find();",
          "  }",
          "}",
        ]),
        "src/p/Re2j.java": java([
          "package p;",
          "final class Re2j extends Regex {",
          "  private static final class M implements Matcher {",
          "    public boolean find() {",
          "      return true;",
          "    }",
          "  }",
          "}",
        ]),
      },
    );
    const r = await analyzeRepo(dir, "main..feature");
    const label = (id: string) => `${r.methods[id].className}.${r.methods[id].name}`;
    expect(r.edges.map((e) => `${label(e.from)} -> ${label(e.to)}`)).toContain("Regex.Matcher.find -> Re2j.M.find");
  });

  it("lists calls in evaluation order: receiver and arguments before the call itself", async () => {
    const dir = makeRepo(
      { "O.java": java(["class O {", "}"]) },
      {
        "O.java": java([
          "class O {",
          "  O make() {",
          "    return this;",
          "  }",
          "  O arg() {",
          "    return this;",
          "  }",
          "  void use(O o) {",
          "  }",
          "  void top() {",
          "    make().use(arg());",
          "  }",
          "}",
        ]),
      },
    );
    const r = await analyzeRepo(dir, "main..feature");
    const top = Object.values(r.methods).find((m) => m.name === "top")!;
    const order = r.edges.filter((e) => e.from === top.id).map((e) => r.methods[e.to].name);
    expect(order).toEqual(["make", "arg", "use"]);
  });
});

describe("JDK argument types", () => {
  it("never passes a JDK type where a class from the diff is expected", async () => {
    const dir = makeRepo(
      { "src/p/Rx.java": java(["package p;", "public class Rx {", "}"]) },
      {
        "src/p/Rx.java": java(["package p;", "public class Rx {", "  Rx() {", "  }", "}"]),
        "src/p/Ev.java": java([
          "package p;",
          "import java.util.regex.Pattern;",
          "class Ev {",
          "  Ev(String k, Pattern p) {",
          "  }",
          "  Ev(String k, Rx r) {",
          "  }",
          "  static Ev of(String k, Pattern p) {",
          "    return new Ev(k, p);",
          "  }",
          "}",
        ]),
      },
    );
    const r = await analyzeRepo(dir, "main..feature");
    expect(r.unresolved).toEqual([]);
  });
});

describe("explicit constructor calls", () => {
  it("links super(...) and this(...) to the matching constructors", async () => {
    const dir = makeRepo(
      { "src/p/Base.java": java(["package p;", "class Base {", "}"]) },
      {
        "src/p/Base.java": java(["package p;", "class Base {", "  Base(int x) {", "  }", "}"]),
        "src/p/Sub.java": java([
          "package p;",
          "class Sub extends Base {",
          "  Sub() {",
          "    this(1);",
          "  }",
          "  Sub(int x) {",
          "    super(x);",
          "  }",
          "}",
        ]),
      },
    );
    const r = await analyzeRepo(dir, "main..feature");
    const label = (id: string) => `${r.methods[id].className}(${r.methods[id].paramTypes.join(",")})`;
    expect(r.edges.map((e) => `${label(e.from)} -> ${label(e.to)}`).sort()).toEqual(["Sub() -> Sub(int)", "Sub(int) -> Base(int)"]);
  });
});
