# @argszero/dsh-message-shape-guard

Stops one half-formed message from making a dsh session permanently unusable.

A plugin that calls `agent.followup({ content, source })` — the shape the
`packages/core/agent` README shows — appends a message with no `role` and no
`id`. The durable write path accepts it. The restore path does not. From then on
every turn fails with

```
422 INVALID_REQUEST: Failed to deserialize the JSON body into the target type:
messages[635]: missing field `role`
```

at the same index, and after a restart the session will not open at all. Neither
error names the plugin. This one closes the gap at the write boundary.

## Install

```sh
dsh plugin add github:argszero/dsh-message-shape-guard#v0.1.0
```

The git channel is the only one: the package is not on npm, so a registry
install finds the name and gets nothing useful. `lib/` is committed and the
package runs no install hook, which is what makes that form installable through
pnpm.

## The defect it answers

Measured on `@deepseek-ai/dsh-session@0.2.3-alpha.4` by calling the two
validators the two paths actually run:

| payload | write path (`validateSessionEventData`) | read path (`adoptSessionEvent`) |
|---|---|---|
| `user/message` with no `id`, no `role` | accept | **reject** — "lacks an identified message" |
| `user/message` with `role: 'assistant'` | accept | **reject** — must have role "user" |
| `assistant/message` whose `data.message` has no `id` | accept | **reject** — lacks an identified message |
| `tool/result` with no message at all | accept | **reject** — lacks an identified message |
| `tool/call` (not a message) | accept | accept |

The write side asks what a replay needs — developer/tool-change consistency,
`headerSeq` presence, request-header shape — and never asks whether the message
has an identity. The read side requires a non-empty string `id`, a `role` equal
to the one the event type implies, a `source` with a non-empty `kind`, and an
array `content`.

That is why the failure is not loud where it is cheap: the append succeeds, and
the rejection arrives later at the provider, or at the next cold load.

## What it does

It shadows `Session.append` on every live session — the single acceptance
boundary of the durable log, whatever produced the row — and judges each
message-carrying payload against the rule restore already enforces. The
acceptance predicate is the read predicate, so a repaired row is by construction
one the read path accepts.

The inbox splice is judged too: `agent.followup()` queues the message through
`agent/inbox/spliced`, and that queued object is what becomes the `user/message`
row a turn later, so the guard looks at it there rather than waiting for the row
to exist.

### What it fills, and what it refuses

The line is **fill an absence, never overwrite an assertion.**

| situation | what the guard does | why |
|---|---|---|
| `id` absent or empty | fills a fresh UUID | the event cannot determine it, but every reader requires it |
| `role` absent | fills the role the event type declares | the type already states the role; the field is redundant |
| `role` present and different | refuses | the producer stated something; overwriting it would hide a real bug |
| `source` missing or without `kind` | refuses | inventing an attribution makes the log lie about who spoke |
| `content` not an array | refuses | the guard never invents a block |

So the README example is exactly the case it repairs, and a producer that is
wrong in a way the guard cannot infer still gets a refusal at its own call site
instead of a dead session three turns later.

### Why replacing the prototype method is not available

`Session` is a type-only export of `@deepseek-ai/dsh-session`; the value lives in
`@deepseek-ai/dsh-session-store`. `append` is a prototype method, so an own
property in front of it intercepts every call made through the instance,
including the agent loop's. The install is confirmed by reading the property
back: an assignment to a frozen object in sloppy mode does nothing and returns,
so a guard that believed it had installed would report success while rewriting
nothing. A session that refuses the shadow is counted, never claimed.

The wrapper calls the `append` it found rather than the prototype method, so two
plugins shadowing the same method compose in either order; a guard that captured
`Session.prototype.append` would silently disable whichever installed first.

## Configuration

```yaml
- name: '@argszero/dsh-message-shape-guard'
  config:
    mode: repair      # repair | reject | observe
    report: true      # one log line per payload the guard acted on
```

| mode | behaviour | when |
|---|---|---|
| `repair` (default) | fills an omitted identity, refuses what it cannot infer | keeps the conversation alive; the harm being prevented is a dead session |
| `reject` | refuses the append | you want the mistake at the producer's own call site, in development |
| `observe` | changes nothing, counts everything | measuring which plugin is producing bad messages before enforcing |

Unknown values are ignored with a log line and the default is used. The package
exports no `Config` key on purpose: a loader reads `Config` as a standard-schema,
and a package that ships one as a plain defaults object dies before `apply` runs.
A guard that refuses to mount leaves the hole it exists to close.

## Diagnostics

The plugin provides a service under `Symbol.for('@argszero/dsh-message-shape-guard')`
with `snapshot()`:

```json
{
  "mode": "repair",
  "sessionsShadowed": 3,
  "installRefused": 0,
  "filled": 1,
  "refused": 0,
  "observed": 0,
  "byDefect": { "id": 1 },
  "lastIncidents": [{ "type": "agent/inbox/spliced", "defect": "id", "action": "filled", "defects": 2 }],
  "blindSpots": ["..."]
}
```

`lastIncidents` is a ring of the last 20, and `blindSpots` states in the artifact
itself what the guard cannot reach.

## What it cannot do

- **A session already poisoned.** The bad row is durable and opening the log is
  where the read path throws, so the guard has nothing to intercept. Repair of
  an existing log is a different job.
- **A session created and appended to inside the same synchronous step as the
  mount.** Sessions announced after the mount are covered, and the store's
  existing sessions are swept at mount, but that one window is outside both.
- **A payload that never passes through `Session.append`.** That is the only
  boundary it guards, and it is the one every durable row crosses.
- **Inventing content or attribution.** Those are refusals, not repairs.

## Tests

```sh
npm test          # builds, then runs test/message-shape.spec.mjs
```

13 arms: the pure decisions, each mode end to end through a shadowed session,
the array overload, the inbox splice, composition with a wrapper another plugin
installed first, a frozen session, disposal, and the sweep of sessions that
predate the mount. Two of them are decisive rather than descriptive — the arm
that feeds the reported shape through the restore path and requires the repaired
row to be accepted by it, and the arm that requires the guard to count a session
it could not cover.

Against a build with the decision neutralised (`inspectPayload` always `ok`,
`shadowAppend` claimed without installing), 1 arm passes and 12 fail, each on an
assertion that names the behaviour it lost.

## Compatibility

Peer: `@deepseek-ai/dsh-session` on the `0.2.x` lines. The guard uses no cordis
type import — it takes a narrow structural context — and reads no service it
does not require.

Verified against `@deepseek-ai/dsh-session@0.2.3-alpha.4`, which is also the
version the asymmetry table above was measured on.

## Version history

### 0.1.0

First release. Shadows `Session.append`, judges every message-carrying event and
the inbox splice, fills an omitted `id`/`role`, refuses what it cannot infer,
and carries three modes plus a snapshot service.
