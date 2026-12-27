# Fleet client reference
<!-- page: type=reference status=ready applies-to=sdk -->

Run an agent of an Omega Console or Workspace from TypeScript, Python or a terminal. For a single deployment, use [`connect`](connect-to-a-deployment.md) instead.

## Create a client

| | TypeScript | Python |
| --- | --- | --- |
| Client | `new FleetClient({ url, apiKey })` | `FleetClient(url, api_key=...)`, `AsyncFleetClient(url, api_key=...)` |
| Start a run and wait for it | `invoke(agent, input)` | `invoke(agent, input)` |
| Wait for a run that was started before | `waitForRun(runId, agent)` | `wait_for_run(run_id, agent=...)` |
| Read a run once | `getRun(runId, agent)` | `get_run(run_id, agent=...)` |
| Follow the events of a run | `stream(agent, input)` | `stream(agent, input)` |

In a terminal, [`omega fleet invoke`](../reference/cli.md#omega-fleet) starts a run and waits for it, or follows it with `--stream`. All three behave the same:

<!-- include: examples/docs/deploy/connect-to-a-deployment/fleet.ts#L3-L31 -->
```ts
// Ask an agent of a Console or Workspace. When the wait ends first, wait on for the same run instead of starting it again.
export async function askAgent(fleet: FleetClient, agent: string, question: string) {
  try {
    return await fleet.invoke(agent, question);
  } catch (error) {
    if (
      !(error instanceof FleetClientError) ||
      error.code !== "timeout" ||
      error.runId === undefined
    )
      throw error;
    return fleet.waitForRun(error.runId, agent);
  }
}

// Show the text while the agent writes it, then read the run: it has the answer and the status it ended with.
export async function readAnswer(
  fleet: FleetClient,
  agent: string,
  question: string,
  show: (text: string) => void,
) {
  const events = fleet.stream(agent, question);
  for await (const event of events) {
    if (event.type === "message_delta") show(event.text ?? "");
  }
  const run = await fleet.getRun(events.runId() ?? "", agent);
  return { answer: run.output, status: run.status };
}
```

## The answer

`invoke`, `waitForRun` and `getRun` return the run with its `status`, its `messages` and `output`, the last text the agent wrote. A run also comes back when it failed, was refused, interrupted or stopped, or waits for an approval, so read `status` first.

`omega fleet invoke` prints the answer on a terminal. `--json` prints the run with `output` and `messages`.

## The text of a stream

`message_delta` events bring the text while the agent writes it, one message after the other. A `message_complete` event holds each message once it is whole. A server may send the last words of a message, or all of a short one, only there: `stream` then adds them as one more `message_delta` just before it, and leaves them out when the server sends them live after it.

The `message_delta` events are there to be shown; take the answer from the run. When the agent takes back a text and begins again, they hold both texts. Live text has no event id, so `stream` knows by its words what comes again: when two messages begin with the same words, some of these can in rare cases be missing or come twice. An `omega serve` deployment sends no `message_delta` events: there, the answer comes only with the run.

`omega fleet invoke --stream` prints the same text on a terminal. Through a pipe it prints only what the server sent live. After a lost connection it goes on from the last text it printed, and a piece of the text can come twice. For the whole answer in a script, use `omega fleet invoke --json` without `--stream`.

## The wait

| | Default | Set your own |
| --- | --- | --- |
| `invoke` and `waitForRun` | 10 minutes | `timeoutMs` in TypeScript, `timeout` in seconds in Python, for one call or for the client |
| `omega fleet invoke` | 60 seconds; until the run ends with `--stream`, and on an `omega serve`, which answers a start when the run stops | `--timeout <seconds>` |
| One request | 45 seconds | the client's `timeoutMs` or `timeout` |

When the time is up, the run goes on. The error has the code `timeout` and the id of the run, `runId` or `run_id`; pass it to `waitForRun` or `wait_for_run`. A second `invoke` starts the same work again, unless both calls have the same key.

On an `omega serve` deployment the start itself brings back a run that ends within one request, so the caller only needs the right to start it. A longer wait reads the run, which needs `runs:read`. In Python a wait that ends during that first request has the code `network_error`. A proxy that holds back the head of an answer hides the id of the run, and the wait ends with that request: switch its buffering off, in nginx with `proxy_buffering off`.

## Start the work once

Each start has an `Idempotency-Key`. A server that keeps such keys, such as `omega serve`, answers a repeated start with the run that it already has.

- **Without a key of yours**, the clients and the command make a new random one for each start. When the answer to the start gets lost, they ask again with the same key, up to twice, or as often as `maxRetries` (`max_retries` in Python) says, so the work starts once. A start on an agent route of a Console is not asked for again: such a server keeps the key only as long as it runs.
- **With your own key**, `idempotencyKey` in TypeScript, `idempotency_key` in Python or `--idempotency-key`, a second call, also from another process, gets the run of the first one. Use one key for one piece of work, for example the id of the order that the agent works on.

When no answer comes at all, the error says that the run may have been started. Look with `runs(agent)` or `omega fleet runs <agent>` before you start it again.

## A lost connection

`stream` connects again from the last event id: up to 5 attempts in a row that bring nothing new, the first after 0.25 seconds, and each wait is twice as long as the one before (7.75 seconds in all). `maxReconnects` and `reconnectDelayMs` (`max_reconnects` and `reconnect_delay` in Python) change that; `0` attempts switches it off.

- The server then sends live text again, that of the current message or of the whole run. What you already have is left out.
- A run that waits for an approval is not over: its events go on after the decision.
- When the run is over, the stream ends with its real status, also when the server sends no closing event. A server that does not let you read the run ends the stream where its events end.
- When the run is over and its events cannot be read again, the text you miss comes from the messages of the run, or from its `output` when it has no messages. Other events you missed do not come.
- When the attempts bring nothing new, or text was lost with the connection and nobody can know which, the error carries the id of the run. Read the run with `getRun` or `get_run`.
- When the server ends its events by itself and the run is over, the stream ends too, also when its text fits no message of the run.
- To go on with a stream later, give `runId` and `lastEventId` (`run_id` and `last_event_id` in Python). You get the events after that one. Live text has no event id, so the server may send it again from the beginning of the message, or of the run.

Aborting the `signal`, calling `close()` or cancelling an async call in Python ends a stream or a wait at once. The run goes on.

## Exit codes of the command

Without a flag, `omega fleet invoke` exits 0 once the run was started, and 1 when the server refused it or the connection was lost. A line on standard error says when the run failed, was refused, interrupted or stopped, waits for an approval or still works. With `--stream`, a run that waits for an approval is said at once, and the command goes on when the decision comes while its connection holds.

With `--exit-status`, the exit code tells how the run ended:

| Exit | Meaning |
| --- | --- |
| 0 | The run is done. |
| 1 | The run failed or was refused, interrupted or stopped, or it could not be started. |
| 4 | The run is not known to be over: it still works, is paused or waits for an approval, the server does not say how it stands, or the connection to it was lost. |

## Related

- [Call a deployed agent from code](connect-to-a-deployment.md)
- [Python client reference](python-client-reference.md)
- [Exit codes](../reference/exit-codes.md)
