# flow-reader

Read a large Java diff in **call order** instead of file order.

`flow-reader` finds the changed methods in a diff and builds the call graph between them. It then walks you through them from each entry point: caller first, then the methods it calls. Unchanged code is treated as a black box.

It runs locally on your checkout. No network, no LLM, no token.

> Status: early. Nothing runs yet.

## Planned usage

```sh
flow main..feature-branch          # a commit range
flow                               # the working tree (uncommitted changes included) vs main
flow main..feature-branch --open   # step through it in a local browser view
```

## Approach

1. Parse the changed files with tree-sitter-java and map the changed lines to methods.
2. Match the calls between changed methods by name and arity. Calls that can't be resolved are marked "unresolved", never guessed.
3. Entry points are changed methods that no other changed method calls. From each one, follow the calls forward.

The approach is inspired by *CG-Diff: Organizing Code Changes Around Call Graphs* (Gyawali, Hayatpur, Polikarpova, 2026).

## License

MIT. See [LICENSE](LICENSE).
