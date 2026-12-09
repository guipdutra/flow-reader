# flow-reader

Read a large Java diff in **call order** instead of file order.

`flow` finds the methods a diff changes and the calls between them. It prints them as chains: each entry point first, then the changed methods it calls, in the order they run. Unchanged code is a black box. Nothing is dropped: methods with no calls to or from other changed methods are listed as **loose**, and the output also lists deleted methods, changes outside methods (fields, imports, class headers) and non-Java files.

It runs locally on your checkout. No network, no LLM, no token.

```
main..feature — 9 files (8 Java), 8 changed methods → 3 chains, 2 loose, 0 deleted

Chain 1 · 14 changed lines
  RefundController.retry()               +3 new  RefundController.java:4
  └─ RefundService.retryRefund()         +6 new  RefundService.java:7
     ├─ RetryPolicy.nextDelay()          +3 new  RetryPolicy.java:4
     ├─ RefundRepository.markRetrying()  +2 new  RefundRepository.java:3
     └─ ? gateway.submit() — not resolved: 2 implementations (AdyenGateway.submit, StripeGateway.submit)  line 11

Chain 2 · 3 changed lines
  RefundRetryJob.run()                   +3 new  RefundRetryJob.java:4
  └─ RefundService.retryRefund()         → shown in chain 1

Tests

Chain 3 · 3 changed lines
  RefundServiceTest.retriesOnce()        +3 new  RefundServiceTest.java:3
  └─ RefundService.retryRefund()         → shown in chain 1

Loose (no calls to or from other changed methods)
  AdyenGateway.submit()                  +1      AdyenGateway.java:3
  StripeGateway.submit()                 +1      StripeGateway.java:3

Outside methods
  RefundService.java  imports +Duration
  RefundService.java:4  field MAX_RETRIES  → RefundService.retryRefund()
```

## Install

Needs Node 20+ and git.

```sh
npm install -g github:guipdutra/flow-reader
```

Or from a clone: `npm install && npm link`.

## Usage

```sh
flow                      # working tree (uncommitted and untracked included) vs main/master
flow develop              # working tree vs another base branch
flow main..feature        # commits on feature since it branched from main (like a PR)
flow main..feature --json # the same, as JSON
```

To review someone else's GitHub pull request:

```sh
git fetch origin pull/123/head:pr-123
flow main..pr-123
```

## How to read the output

- **Chains** start at an entry point: a changed method that no other changed production method calls. Children are the changed methods it calls, in evaluation order. Chains with the most changed lines come first, and chains that start in tests come last.
- **`→ shown in chain N`** means the method was already shown in full there. Each method is shown in full once.
- **`[via interface X]`** means the call goes through an interface (or superclass), and exactly one changed class implements it. **`[via implementation]`** goes from a changed interface method to a changed implementation.
- **`? … not resolved`** means the call matches more than one changed method and `flow` can't tell which: overloads it can't separate by argument types, several implementations of an interface, or a receiver whose type it can't work out. It never guesses.
- **Loose** methods have no calls to or from other changed methods.

## How it works

1. Runs `git diff` and parses the changed `.java` files on both sides with tree-sitter (WebAssembly, in-process).
2. Maps the changed lines to methods (a method's javadoc counts as part of it).
3. Resolves each call inside a changed method against the other changed methods. It uses name, arity and argument types, and types the receiver from locals, fields, imports, nesting and the return types of changed methods. Types that aren't in the diff are treated as external.
4. Entry points are the changed methods with no incoming calls from changed production code. `flow` follows calls forward from each one, like CG-Diff (Gyawali, Hayatpur and Polikarpova, *CG-Diff: Organizing Code Changes Around Call Graphs*, 2026).

## Limits

- **Static, name-based analysis, not a compiler.** Dependency injection, reflection, lambdas passed around and calls through unchanged interfaces with several implementations can be missing or show as unresolved.
- **Java only.**

## Development

```sh
npm install
npm test
npm run flow -- main..feature   # run from source
```

## License

MIT. See [LICENSE](LICENSE).
