import { describe, it, expect, beforeAll } from "vitest";
import { initParser } from "../src/java.js";
import { analyzeRepo } from "../src/analyze.js";
import { renderText } from "../src/render.js";
import { makeRepo, java } from "./helpers.js";

beforeAll(async () => {
  await initParser();
});

describe("renderText", () => {
  it("prints a header, chains as trees, unresolved calls, loose, deleted, outside and other files", async () => {
    const dir = makeRepo(
      {
        "Svc.java": java(["class Svc {", "  Port port;", "  void old() {", "  }", "}"]),
        "Port.java": java(["interface Port { void send(int x); }"]),
        "A.java": java(["class A implements Port {", "  public void send(int x) {", "  }", "}"]),
        "B.java": java(["class B implements Port {", "  public void send(int x) {", "  }", "}"]),
        "notes.txt": "a\n",
      },
      {
        "Svc.java": java([
          "class Svc {",
          "  Port port;",
          "  int limit = 3;",
          "  void top() {",
          "    if (limit > 0) helper();",
          "    port.send(1);",
          "  }",
          "  void helper() {",
          "  }",
          "  void lonely() {",
          "  }",
          "}",
        ]),
        "A.java": java(["class A implements Port {", "  public void send(int x) {", "    x++;", "  }", "}"]),
        "B.java": java(["class B implements Port {", "  public void send(int x) {", "    x--;", "  }", "}"]),
        "notes.txt": "b\n",
      },
    );
    const r = await analyzeRepo(dir, "main..feature");
    const text = renderText(r, { color: false });
    const lines = text.split("\n");

    expect(lines[0]).toBe("main..feature — 4 files (3 Java), 5 changed methods → 1 chain, 3 loose, 1 deleted");
    expect(text).toContain("Chain 1");
    expect(text).toMatch(/\n {2}Svc\.top\(\)\s+\+\d+ new\s+Svc\.java:4\n/);
    expect(text).toMatch(/\n {2}├─ Svc\.helper\(\)\s+\+\d+ new\s+Svc\.java:8\n/);
    expect(text).toMatch(/\n {2}└─ \? port\.send\(\) — not resolved: 2 implementations \(A\.send, B\.send\)\s+line 6\n/);
    expect(text).toContain("Loose (no calls to or from other changed methods)");
    expect(text).toMatch(/\n {2}A\.send\(\)\s+\+1\s+A\.java:2/);
    expect(text).toContain("Deleted");
    expect(text).toMatch(/\n {2}Svc\.old\(\)\s+Svc\.java:3/);
    expect(text).toContain("Outside methods");
    expect(text).toMatch(/Svc\.java:3\s+field limit\s+→ Svc\.top\(\)/);
    expect(text).toContain("Other files");
    expect(text).toMatch(/\n {2}M notes\.txt/);
  });

  it("shows repeats as references to where they are shown in full", async () => {
    const dir = makeRepo(
      { "X.java": java(["class X {", "}"]) },
      {
        "X.java": java([
          "class X {",
          "  void a() {",
          "    shared();",
          "    a2();",
          "  }",
          "  void a2() {",
          "  }",
          "  void b() {",
          "    shared();",
          "  }",
          "  void shared() {",
          "  }",
          "}",
        ]),
      },
    );
    const r = await analyzeRepo(dir, "main..feature");
    const text = renderText(r, { color: false });
    expect(text).toMatch(/X\.shared\(\)\s+→ shown in chain 1/);
  });
});

describe("renderText outside imports", () => {
  it("groups import changes per file on one line", async () => {
    const dir = makeRepo(
      { "I.java": java(["import java.util.Queue;", "import java.util.Set;", "class I {", "  void a() {", "  }", "}"]) },
      { "I.java": java(["import java.util.List;", "import java.util.Map;", "class I {", "  void a() {", "    List x = null;", "  }", "}"]) },
    );
    const r = await analyzeRepo(dir, "main..feature");
    const text = renderText(r, { color: false });
    expect(text).toMatch(/\n {2}I\.java {2}imports \+List \+Map −Queue −Set\n?/);
    expect(text).not.toMatch(/import List/);
  });
});
