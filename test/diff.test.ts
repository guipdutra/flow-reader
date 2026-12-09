import { describe, it, expect } from "vitest";
import { parseUnifiedDiff } from "../src/diff.js";

const DIFF = `diff --git a/src/A.java b/src/A.java
index 111..222 100644
--- a/src/A.java
+++ b/src/A.java
@@ -10,0 +11,2 @@ class A {
+  int x;
+  int y;
@@ -20,3 +22,1 @@ class A {
-  a();
-  b();
-  c();
+  d();
@@ -40,2 +40,0 @@ class A {
-  gone();
-  gone2();
diff --git a/src/New.java b/src/New.java
new file mode 100644
index 000..333
--- /dev/null
+++ b/src/New.java
@@ -0,0 +1,3 @@
+class New {
+  void f() {}
+}
diff --git a/src/Old.java b/src/Old.java
deleted file mode 100644
index 444..000
--- a/src/Old.java
+++ /dev/null
@@ -1,2 +0,0 @@
-class Old {
-}
diff --git a/src/Before.java b/src/After.java
similarity 90%
rename from src/Before.java
rename to src/After.java
index 555..666 100644
--- a/src/Before.java
+++ b/src/After.java
@@ -1 +1 @@
-class Before {}
+class After {}
diff --git a/logo.png b/logo.png
new file mode 100644
index 000..777
Binary files /dev/null and b/logo.png differ
`;

describe("parseUnifiedDiff", () => {
  const files = parseUnifiedDiff(DIFF);

  it("lists every changed file with its status", () => {
    expect(files.map((f) => [f.status, f.oldPath, f.newPath])).toEqual([
      ["modified", "src/A.java", "src/A.java"],
      ["added", null, "src/New.java"],
      ["deleted", "src/Old.java", null],
      ["renamed", "src/Before.java", "src/After.java"],
      ["added", null, "logo.png"],
    ]);
  });

  it("parses hunks with new-side ranges and removed counts", () => {
    expect(files[0].hunks).toEqual([
      { oldStart: 10, oldCount: 0, newStart: 11, newCount: 2 },
      { oldStart: 20, oldCount: 3, newStart: 22, newCount: 1 },
      { oldStart: 40, oldCount: 2, newStart: 40, newCount: 0 },
    ]);
    expect(files[3].hunks).toEqual([{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 }]);
  });

  it("marks binary files", () => {
    expect(files[4].binary).toBe(true);
    expect(files[0].binary).toBe(false);
  });

  it("handles quoted paths with spaces", () => {
    const d = `diff --git "a/my dir/X.java" "b/my dir/X.java"
--- "a/my dir/X.java"
+++ "b/my dir/X.java"
@@ -1 +1 @@
-a
+b
`;
    expect(parseUnifiedDiff(d)[0].newPath).toBe("my dir/X.java");
  });
});
