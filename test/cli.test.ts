import { describe, it, expect } from "vitest";
import { run } from "../src/cli.js";
import { makeRepo, java } from "./helpers.js";

function capture() {
  let out = "";
  let err = "";
  return {
    io: { out: (s: string) => void (out += s), err: (s: string) => void (err += s), isTTY: false },
    get out() {
      return out;
    },
    get err() {
      return err;
    },
  };
}

const BASE = { "A.java": java(["class A {", "}"]) };
const HEAD = { "A.java": java(["class A {", "  void a() {", "    b();", "  }", "  void b() {", "  }", "}"]) };

describe("cli", () => {
  it("prints chains for a commit range", async () => {
    const dir = makeRepo(BASE, HEAD);
    const c = capture();
    const code = await run(["main..feature"], dir, c.io);
    expect(code).toBe(0);
    expect(c.out).toContain("A.a()");
    expect(c.out).toContain("└─ A.b()");
  });

  it("defaults to the working tree against main", async () => {
    const dir = makeRepo(BASE, HEAD, { commitHead: false });
    const c = capture();
    expect(await run([], dir, c.io)).toBe(0);
    expect(c.out.split("\n")[0]).toMatch(/^main\.\.working tree — /);
  });

  it("emits the flow JSON with --json", async () => {
    const dir = makeRepo(BASE, HEAD);
    const c = capture();
    expect(await run(["main..feature", "--json"], dir, c.io)).toBe(0);
    const json = JSON.parse(c.out);
    expect(json.chains).toHaveLength(1);
    expect(json.stats.changedMethods).toBe(2);
  });

  it("prints help", async () => {
    const c = capture();
    expect(await run(["--help"], process.cwd(), c.io)).toBe(0);
    expect(c.out).toContain("Usage: flow");
  });

  it("fails clearly outside a git repo or with a bad ref", async () => {
    const dir = makeRepo(BASE, HEAD);
    const c = capture();
    expect(await run(["nope..feature"], dir, c.io)).toBe(1);
    expect(c.err).toMatch(/flow: /);
  });

  it("rejects unknown options", async () => {
    const c = capture();
    expect(await run(["--wat"], process.cwd(), c.io)).toBe(2);
    expect(c.err).toContain("unknown option --wat");
  });
});
