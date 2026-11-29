---
name: add-a-capability
description: Learn how one contract and its handler become a browser RPC and an MCP tool.
plain: "Define one contract, bind one handler, register it once, and every surface projects the same action."
diagram: |-
  1 defineContract
      input, output, failure
  2 implement
      one handler
  3 register
      capabilities tuple
  4 project
      RPC MCP
  5 test the handler
---

# Add a capability

A capability is one named action with a contract and a server-side handler. The contract defines its name, input, output, failure, and metadata. The handler implements the action.

Define the shared contract once. Implement its handler where the data and infrastructure live. Do not write separate business logic for each interface.

Effect describes work with typed failures and required dependencies. Schema defines accepted values and their runtime checks. A service is a named interface for one job. A Layer builds services and supplies their construction dependencies.

## 1. Define the contract

Put cross-process contracts in `packages/core/src/contracts.ts` and import `defineContract` from `@rat-stack/capability/contract`.

1. Define the input, output, and [expected failure](/lore/error-model) schemas.
2. Give the contract a stable name and short description.
3. Use `Schema.Struct` for the input.
4. Set honest annotations such as `readOnly`, `idempotent`, `destructive`, and `openWorld`.
5. Set `needsApproval: true` when the action needs approval. `implement` adds the `Approval` requirement and `ApprovalDenied` failure; the handler itself declares only the contract's failures.

```ts
export const doThingContract = defineContract("doThing", {
  annotations: { idempotent: true, readOnly: true },
  description: "Do one concrete thing",
  failure: ThingError,
  input: Schema.Struct({ id: Schema.String }),
  output: ThingResult,
});
```

Schemas must encode and decode without services. Keep server dependencies out of the contract module.

## 2. Implement it

Import `implement` from `@rat-stack/capability/implement`. Put the handler next to its service or server-side data. Keep it small; put real work in a service or lifecycle machine.

```ts
export const inspectFile = implement(inspectFileContract, ({ path }) =>
  runInspectMachine(path)
);
```

The handler input comes from the contract. Its Effect requirements and expected failures stay typed. `implement` supplies the approval gate when the contract requires it.

If the action needs a service, declare its port in core as a `Context.Service` class, as `packages/core/src/job-store.ts` does for `JobStore`. Build the live implementation in the adapter package, as `makeJobStore` and `jobStoreLayer` in `packages/job-store/src/store.ts` do.

## 3. Register it

Add the implementation to the `capabilities` tuple in `packages/core/src/capabilities.ts`, which `/rpc` serves. If agents should call it too, also add it to `freeAgentCapabilities` or `proAgentCapabilities` there, which `/mcp` serves.

The order is public. The tuple feeds the projections. A projection builds a callable interface from capabilities.

## 4. Project the implementation

The RPC and MCP projections take implemented capabilities. They read names, schemas, annotations, and approval settings from `capability.contract`.

- RPC (`toRpc`) serves `doThing` to the browser over `/rpc`.
- MCP (Model Context Protocol, `toToolkit`) adds a `doThing` tool with the same schemas and flags, when the capability is in an agent tuple.

RPC means remote procedure call: a client calls a named server operation. Browser clients import contracts from `@rat-stack/core/contracts` and `toRpcGroup` from `@rat-stack/capability/rpc-group`; they do not import a handler or the server-side `toRpc` projection.

## 5. Test it

Use `@effect/vitest` and run Effects with `it.effect` or `it.layer`. Do not call `Effect.run*` or `ManagedRuntime.make` in tests.

1. Test the handler's output, expected failures, annotations, and approval behavior.
2. Add projection tests when the projection changes. Check that client RPC groups can be built from contracts alone.
3. Add an MCP test in `apps/api/test/mcp.test.ts` when the capability is served to agents.

Use `Schema.encodeEffect` to check encoded results and `Effect.flip` to inspect expected errors.

## 6. Finish

```sh
pnpm turbo run check test build
```

Fix failures. Do not loosen the checks, hooks, or pinned versions. These checks and hooks form the fence that rejects prohibited code and shortcuts.
