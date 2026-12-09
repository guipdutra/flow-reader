import { describe, it, expect, beforeAll } from "vitest";
import { parseJava, initParser } from "../src/java.js";

beforeAll(async () => {
  await initParser();
});

const SRC = `package com.example.refund;

import java.util.List;
import com.example.gateway.PaymentGateway;

public class RefundService {
  private static final int MAX_RETRIES = 3;
  private final PaymentGateway gateway;
  private RetryPolicy policy;

  public RefundService(PaymentGateway gateway) {
    this.gateway = gateway;
  }

  public void retryRefund(String id, int attempt) {
    long delay = policy.nextDelay(attempt);
    validate(id);
    this.audit(id);
    gateway.submit(id);
    Refund r = new Refund(id);
    RefundRepository.markRetrying(id);
  }

  private void validate(String id) {
    if (id == null) throw new IllegalArgumentException();
  }

  void audit(String id) {}

  static class Inner {
    int size(List<String> xs) { return xs.size(); }
  }
}
`;

describe("parseJava", () => {
  it("finds package, imports and fields", () => {
    const f = parseJava("RefundService.java", SRC);
    expect(f.packageName).toBe("com.example.refund");
    expect(f.imports.map((i) => i.simpleName)).toEqual(["List", "PaymentGateway"]);
    expect(f.imports[0].line).toBe(3);
    expect(f.fields.map((x) => x.name)).toEqual(["MAX_RETRIES", "gateway", "policy"]);
    expect(f.fields.find((x) => x.name === "gateway")!.typeName).toBe("PaymentGateway");
  });

  it("finds methods and constructors with 1-based line ranges", () => {
    const f = parseJava("RefundService.java", SRC);
    const names = f.methods.map((m) => `${m.className}.${m.name}/${m.arity}`);
    expect(names).toEqual([
      "RefundService.<init>/1",
      "RefundService.retryRefund/2",
      "RefundService.validate/1",
      "RefundService.audit/1",
      "RefundService.Inner.size/1",
    ]);
    const retry = f.methods[1];
    expect(retry.startLine).toBe(15);
    expect(retry.endLine).toBe(22);
    expect(retry.id).toBe("com.example.refund.RefundService#retryRefund(String,int)");
  });

  it("collects call sites with receiver and arity", () => {
    const f = parseJava("RefundService.java", SRC);
    const retry = f.methods.find((m) => m.name === "retryRefund")!;
    const calls = retry.calls.map((c) => `${c.receiver ?? "-"}.${c.name}/${c.arity}@${c.line}`);
    expect(calls).toEqual([
      "policy.nextDelay/1@16",
      "-.validate/1@17",
      "this.audit/1@18",
      "gateway.submit/1@19",
      "new.Refund/1@20",
      "RefundRepository.markRetrying/1@21",
    ]);
  });

  it("knows the declared types of locals and parameters", () => {
    const f = parseJava("RefundService.java", SRC);
    const retry = f.methods.find((m) => m.name === "retryRefund")!;
    expect(retry.localTypes).toMatchObject({ id: "String", attempt: "int", delay: "long", r: "Refund" });
  });

  it("records class supertypes", () => {
    const f = parseJava(
      "X.java",
      "class StripeGateway extends Base implements PaymentGateway, Closeable { void submit(String id) {} }",
    );
    expect(f.classes[0]).toMatchObject({ name: "StripeGateway", supertypes: ["Base", "PaymentGateway", "Closeable"] });
  });

  it("treats interface method declarations without body as methods", () => {
    const f = parseJava("G.java", "interface PaymentGateway { void submit(String id); }");
    expect(f.methods[0]).toMatchObject({ name: "submit", className: "PaymentGateway", isAbstract: true });
  });
});
