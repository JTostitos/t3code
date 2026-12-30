import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { EnvironmentStatusResponse } from "@t3tools/contracts/environment";
import { truncate } from "@t3tools/shared/String";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as ClientCapabilities from "../platform/capabilities.ts";
import { readBounded } from "../readBounded.ts";
import type { SupervisorConnectionState } from "./model.ts";
import * as EnvironmentRegistry from "./registry.ts";
import * as ConnectionWakeups from "./wakeups.ts";

const ASK_TIMEOUT = "5 seconds";
const MAX_RESPONSE_BYTES = 16 * 1024;
const MAX_REASON_LENGTH = 200;
// Asks 15 s, 45 s, 1.5, 3 and 5 minutes after the environment became unreachable, then on.
const EARLY_ASK_DELAYS = [
  "15 seconds",
  "30 seconds",
  "45 seconds",
  "90 seconds",
  "2 minutes",
] as const;
const LATER_ASK_DELAY = "5 minutes";

const decodeStatus = Schema.decodeUnknownOption(Schema.fromJsonString(EnvironmentStatusResponse));

/** Every failure means "not retired", so the environment stays until its status URL says so. */
const askStatusUrl = Effect.fn("connection.askStatusUrl")(function* (
  environmentId: EnvironmentId,
  statusUrl: string,
) {
  const { fetch } = yield* ClientCapabilities.RetiredEnvironments;
  const request = fetch ?? (yield* FetchHttpClient.Fetch);
  const body = yield* Effect.tryPromise({
    try: async (signal) => {
      const response = await request(statusUrl, {
        signal,
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
      });
      if (response.ok && !response.redirected) return readBounded(response, MAX_RESPONSE_BYTES);
      await response.body?.cancel().catch(() => {});
      return null;
    },
    catch: () => "unanswered" as const,
  }).pipe(
    Effect.timeout(ASK_TIMEOUT),
    Effect.orElseSucceed(() => null),
  );
  if (body === null) return Option.none<EnvironmentRegistry.Retirement>();
  return decodeStatus(new TextDecoder().decode(body)).pipe(
    Option.filter((status) => status.retired && status.environmentId === environmentId),
    Option.map((status) => ({
      reason: truncate(status.reason ?? "", MAX_REASON_LENGTH) || undefined,
    })),
  );
});

interface FailureRun {
  readonly id: number;
  readonly attempt: number;
  readonly retrying: boolean;
}

/**
 * Numbers each run of failed attempts, `null` outside one. A retry ladder that starts over, as it
 * does when the user retries or returns to the app, starts a new run; one that climbs stays in the
 * same run.
 */
function nextFailureRun(
  run: FailureRun | null,
  [state, unreachable]: readonly [SupervisorConnectionState, boolean],
): FailureRun | null {
  if (state.phase === "connecting") return run && { ...run, retrying: true };
  if (!unreachable) return null;
  const { attempt } = state;
  if (run === null) return { id: 0, attempt, retrying: false };
  const startsOver = run.retrying && attempt <= run.attempt;
  return { id: startsOver ? run.id + 1 : run.id, attempt, retrying: false };
}

const watchEnvironment = Effect.fn("connection.watchRetirement")(function* (
  environmentId: EnvironmentId,
  statusUrl: string,
) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const wakeups = yield* ConnectionWakeups.ConnectionWakeups;
  const ask = Effect.gen(function* () {
    if (wakeups.appState?.current() === "background") return;
    const retirement = yield* askStatusUrl(environmentId, statusUrl);
    if (Option.isNone(retirement)) return;
    yield* registry.forgetRetired(environmentId, statusUrl, retirement.value);
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not forget a retired environment.", { environmentId, error }),
    ),
  );
  const askRepeatedly = Effect.gen(function* () {
    for (const delay of EARLY_ASK_DELAYS) {
      yield* Effect.sleep(delay);
      yield* ask;
    }
    return yield* Effect.sleep(LATER_ASK_DELAY).pipe(Effect.andThen(ask), Effect.forever);
  });
  yield* registry.stateChanges(environmentId).pipe(
    Stream.mapEffect((state) =>
      SubscriptionRef.get(registry.entries).pipe(
        Effect.map((entries) => {
          const entry = entries.get(environmentId);
          return [
            state,
            entry !== undefined && EnvironmentRegistry.isUnreachable(entry, state),
          ] as const;
        }),
      ),
    ),
    Stream.scan((): FailureRun | null => null, nextFailureRun),
    Stream.map((run) => run?.id ?? null),
    Stream.changes,
    Stream.switchMap((run) =>
      run === null ? Stream.empty : Stream.fromEffectDrain(askRepeatedly),
    ),
    Stream.runDrain,
  );
});

const watchEnvironments = Effect.fn("connection.watchRetirements")(function* () {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const watchers = yield* FiberMap.make<EnvironmentId>();
  const watched = new Map<EnvironmentId, string>();
  yield* SubscriptionRef.changes(registry.statusUrls).pipe(
    Stream.runForEach((statusUrls) =>
      Effect.gen(function* () {
        for (const environmentId of watched.keys()) {
          if (statusUrls.has(environmentId)) continue;
          watched.delete(environmentId);
          yield* FiberMap.remove(watchers, environmentId);
        }
        for (const [environmentId, statusUrl] of statusUrls) {
          if (watched.get(environmentId) === statusUrl) continue;
          watched.set(environmentId, statusUrl);
          yield* FiberMap.run(watchers, environmentId, watchEnvironment(environmentId, statusUrl));
        }
      }),
    ),
  );
}, Effect.scoped);

/**
 * While the client setting is on, asks the status URL of each unreachable environment whether it is
 * retired, and forgets those that are. Runs outside the supervisor because forgetting an
 * environment closes its supervisor.
 */
export const forgetRetiredEnvironments = Effect.fn("connection.forgetRetiredEnvironments")(
  function* () {
    const setting = yield* ClientCapabilities.RetiredEnvironments;
    yield* Stream.callback<boolean>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          Queue.offerUnsafe(queue, setting.enabled());
          return setting.onEnabledChange(() => Queue.offerUnsafe(queue, setting.enabled()));
        }),
        (stop) => Effect.sync(stop),
      ),
    ).pipe(
      Stream.changes,
      Stream.switchMap((enabled) =>
        enabled ? Stream.fromEffectDrain(watchEnvironments()) : Stream.empty,
      ),
      Stream.runDrain,
    );
  },
);
