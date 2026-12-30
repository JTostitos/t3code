import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ClientCapabilities from "../src/platform/capabilities.ts";
import * as Persistence from "../src/platform/persistence.ts";
import * as Story from "../testkit/story/Story.ts";

const { Auth, Connection, Onboarding } = Story;

const STATUS_URL = "https://status.example.test/env-sandbox";

const defineSandbox = () =>
  Story.Host.define("env-sandbox", {
    label: "Sandbox 12",
    httpBaseUrl: "https://sandbox.example.test",
  });
type Sandbox = ReturnType<typeof defineSandbox>;

/** The client setting, the notices it shows, and the service behind the status URL. */
function makeRetirement(options?: { readonly enabled?: boolean }) {
  let enabled = options?.enabled ?? true;
  let answer: (signal: AbortSignal | null | undefined) => Response | Promise<Response> = () =>
    Response.json({ environmentId: "env-sandbox", retired: false });
  const listeners = new Set<() => void>();
  const requests: Array<{ readonly url: string; readonly init: RequestInit | undefined }> = [];
  const forgotten: Array<{ readonly label: string; readonly reason: string | undefined }> = [];
  return {
    requests,
    forgotten,
    answers: (next: typeof answer) => {
      answer = next;
    },
    retires: (reason?: string) => {
      answer = () => Response.json({ environmentId: "env-sandbox", retired: true, reason });
    },
    setEnabled: (next: boolean) => {
      enabled = next;
      for (const listener of listeners) listener();
    },
    layer: Layer.succeed(ClientCapabilities.RetiredEnvironments, {
      enabled: () => enabled,
      onEnabledChange: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      onForgotten: (environment) => forgotten.push(environment),
      fetch: async (input, init) => {
        requests.push({ url: String(input), init });
        return answer(init?.signal);
      },
    }),
  };
}
type Retirement = ReturnType<typeof makeRetirement>;

const publishStatusUrl = (host: Sandbox, statusUrl: string | undefined = STATUS_URL) =>
  Story.Host.configure(host, `publishes ${statusUrl}`, (fake) => {
    fake.descriptor = { ...fake.descriptor, statusUrl };
    fake.serverConfig = { ...fake.serverConfig, environment: fake.descriptor };
  });

const connect = (host: Sandbox) => [
  Story.Client.registerBearer(host),
  Story.Client.awaitConnected(host, { minGeneration: 1 }),
  Story.settle(20),
];

const pass = (seconds: number) =>
  Array.from({ length: seconds }, () => [Story.advance("1 second"), Story.settle(20)]).flat();

// Losing a live session is not a failure yet. The retry about a second later is the first one.
const goDown = (host: Sandbox) => [
  Connection.setEndpoint(host, { failSocketOpen: true }),
  Story.Host.dropSockets(host, { code: 1006 }),
  Story.Client.awaitPhase(host, "backoff"),
  ...pass(2),
];

const expectKept = (host: Sandbox, retirement: Retirement, asked: number | "some") =>
  Story.do(`environment is kept after ${asked} requests`, (state) =>
    Effect.gen(function* () {
      const entries = yield* SubscriptionRef.get(state.registry().entries);
      expect(entries.has(host.environmentId)).toBe(true);
      expect(retirement.forgotten).toEqual([]);
      if (asked === "some") expect(retirement.requests.length).toBeGreaterThan(0);
      else expect(retirement.requests).toHaveLength(asked);
    }),
  );

const expectForgotten = (host: Sandbox, retirement: Retirement, reason?: string) =>
  Story.do("environment is forgotten once", (state) =>
    Effect.gen(function* () {
      const entries = yield* SubscriptionRef.get(state.registry().entries);
      expect(entries.has(host.environmentId)).toBe(false);
      expect(state.storage.targetsByEnv.has(host.environmentId)).toBe(false);
      expect(state.storage.statusUrls.size).toBe(0);
      expect(state.storage.credentials.size).toBe(0);
      expect(state.storage.ownedDataCleared).toEqual([host.environmentId]);
      expect(retirement.forgotten).toEqual([{ label: "Sandbox 12", reason }]);
    }),
  );

describe("Spec: Forgetting retired environments", () => {
  it.effect("asks nothing and saves nothing for a server without a status URL", () => {
    const host = defineSandbox();
    const retirement = makeRetirement();
    retirement.retires();
    return Story.make({ name: "no-status-url", hosts: [host], extraLayer: retirement.layer })(
      ...connect(host),
      Story.do("nothing is saved", (state) => {
        expect(state.storage.statusUrls.size).toBe(0);
      }),
      ...goDown(host),
      ...pass(90),
      expectKept(host, retirement, 0),
    );
  });

  it.effect("only saves the URL while the setting is off, and acts once it is turned on", () => {
    const host = defineSandbox();
    const retirement = makeRetirement({ enabled: false });
    retirement.retires("Task finished");
    return Story.make({ name: "setting-off-then-on", hosts: [host], extraLayer: retirement.layer })(
      publishStatusUrl(host),
      ...connect(host),
      Story.do("the URL is saved", (state) => {
        expect(state.storage.statusUrls.get(host.environmentId)).toBe(STATUS_URL);
      }),
      ...goDown(host),
      ...pass(90),
      expectKept(host, retirement, 0),
      Story.do("turn the setting on", () => retirement.setEnabled(true)),
      ...pass(16),
      expectForgotten(host, retirement, "Task finished"),
      Story.do("the request carries no credentials and follows no redirect", () => {
        expect(retirement.requests).toHaveLength(1);
        expect(retirement.requests[0]).toMatchObject({
          url: STATUS_URL,
          init: { credentials: "omit", redirect: "error", cache: "no-store" },
        });
      }),
    );
  });

  it.effect("asks again on a slowing schedule, so a later retirement still counts", () => {
    const host = defineSandbox();
    const retirement = makeRetirement();
    return Story.make({ name: "late-retirement", hosts: [host], extraLayer: retirement.layer })(
      publishStatusUrl(host),
      ...connect(host),
      ...goDown(host),
      ...pass(10),
      expectKept(host, retirement, 0),
      ...pass(5),
      expectKept(host, retirement, 1),
      ...pass(30),
      expectKept(host, retirement, 2),
      ...pass(45),
      expectKept(host, retirement, 3),
      ...pass(90),
      expectKept(host, retirement, 4),
      ...pass(120),
      expectKept(host, retirement, 5),
      ...pass(200),
      expectKept(host, retirement, 5),
      Story.do("retire it", () => retirement.retires()),
      ...pass(101),
      expectForgotten(host, retirement),
    );
  });

  it.effect("starts the schedule over when the user retries", () => {
    const host = defineSandbox();
    const retirement = makeRetirement();
    return Story.make({ name: "manual-retry", hosts: [host], extraLayer: retirement.layer })(
      publishStatusUrl(host),
      ...connect(host),
      ...goDown(host),
      ...pass(50),
      expectKept(host, retirement, 2),
      Story.do("retire it", () => retirement.retires()),
      Story.Client.retryNow(host),
      ...pass(17),
      expectForgotten(host, retirement),
    );
  });

  it.effect("forgets an environment whose host was already gone when the app started", () => {
    const host = defineSandbox();
    const retirement = makeRetirement();
    return Story.make({ name: "gone-at-startup", hosts: [host], extraLayer: retirement.layer })(
      publishStatusUrl(host),
      ...connect(host),
      Connection.setEndpoint(host, { failSocketOpen: true }),
      Story.do("retire it", () => retirement.retires()),
      Story.Client.restart(),
      ...pass(20),
      expectForgotten(host, retirement),
    );
  });

  it.effect("forgets a retired environment whose address refuses this device", () => {
    const host = defineSandbox();
    const retirement = makeRetirement();
    retirement.retires();
    return Story.make({ name: "credential-refused", hosts: [host], extraLayer: retirement.layer })(
      publishStatusUrl(host),
      ...connect(host),
      Auth.setHostFault(host, {
        wsTicket: { status: 401, credentialFailureReason: "session_revoked", traceId: "t" },
      }),
      Story.Host.dropSockets(host, { code: 1006 }),
      ...pass(20),
      expectForgotten(host, retirement),
    );
  });

  it.effect("forgets a retired SSH environment without contacting its host", () => {
    const host = Story.Host.define("env-sandbox", {
      label: "Sandbox 12",
      httpBaseUrl: "http://127.0.0.1:4101",
      acceptedBearerTokens: ["ssh-token"],
    });
    const retirement = makeRetirement();
    retirement.retires();
    const disconnects: Array<unknown> = [];
    return Story.make({ name: "ssh-retired", hosts: [host], extraLayer: retirement.layer })(
      publishStatusUrl(host),
      Onboarding.configureSsh(host, {
        provision: { label: "Sandbox 12", bearerToken: "ssh-token" },
        prepare: { firstAttemptBearerToken: "ssh-token" },
      }),
      Story.do("closing the tunnel never finishes", (state) => {
        state.platform.ssh.setDisconnectHandler((_target, options) => {
          disconnects.push(options);
          return Effect.never;
        });
      }),
      Onboarding.registerSsh(),
      Story.Client.awaitConnected(host, { minGeneration: 1 }),
      Story.settle(20),
      ...goDown(host),
      ...pass(20),
      expectForgotten(host, retirement),
      Story.do("only the local tunnel is closed", () => {
        expect(disconnects).toEqual([{ tunnelOnly: true }]);
      }),
      Connection.setEndpoint(host, { failSocketOpen: false }),
      Story.Client.registerBearer(host, { bearerToken: "ssh-token" }),
      Story.Client.awaitConnected(host, { minGeneration: 1 }),
    );
  });

  it.effect("trusts only the saved URL when another server answers at the address", () => {
    const host = defineSandbox();
    const retirement = makeRetirement();
    return Story.make({ name: "recycled-address", hosts: [host], extraLayer: retirement.layer })(
      publishStatusUrl(host),
      ...connect(host),
      publishStatusUrl(host, "https://impostor.example.test/status"),
      Auth.setIdentity(host, "env-other"),
      Story.Host.dropSockets(host, { code: 1006 }),
      ...pass(20),
      expectKept(host, retirement, "some"),
      Story.do("the saved URL is unchanged", (state) => {
        expect(state.storage.statusUrls.get(host.environmentId)).toBe(STATUS_URL);
        expect(new Set(retirement.requests.map((request) => request.url))).toEqual(
          new Set([STATUS_URL]),
        );
        retirement.retires();
      }),
      ...pass(50),
      expectForgotten(host, retirement),
    );
  });

  it.effect.each<{ readonly name: string; readonly answer: () => Response | Promise<Response> }>([
    {
      name: "another environment's retirement",
      answer: () => Response.json({ environmentId: "env-other", retired: true }),
    },
    { name: "text that is not JSON", answer: () => new Response("<h1>Retired</h1>") },
    {
      name: "a truthy value that is not true",
      answer: () => Response.json({ environmentId: "env-sandbox", retired: "true" }),
    },
    {
      name: "an error status",
      answer: () => Response.json({ environmentId: "env-sandbox", retired: true }, { status: 404 }),
    },
    {
      name: "an oversized body",
      answer: () =>
        Response.json({
          environmentId: "env-sandbox",
          retired: true,
          reason: "x".repeat(17 * 1024),
        }),
    },
    {
      name: "an answer from where a redirect led",
      answer: () =>
        Object.defineProperty(
          Response.json({ environmentId: "env-sandbox", retired: true }),
          "redirected",
          { value: true },
        ),
    },
    { name: "a network error", answer: () => Promise.reject(new TypeError("Failed to fetch")) },
    { name: "no answer at all", answer: () => new Promise<Response>(() => {}) },
  ])("keeps the environment after $name", ({ answer }) => {
    const host = defineSandbox();
    const retirement = makeRetirement();
    retirement.answers(answer);
    return Story.make({ name: "not-retired", hosts: [host], extraLayer: retirement.layer })(
      publishStatusUrl(host),
      ...connect(host),
      ...goDown(host),
      ...pass(30),
      expectKept(host, retirement, "some"),
    );
  });

  it.effect("keeps an environment that reconnects while its status is being asked", () => {
    const host = defineSandbox();
    const retirement = makeRetirement();
    let release = () => {};
    retirement.answers(
      () =>
        new Promise((resolve) => {
          release = () => resolve(Response.json({ environmentId: "env-sandbox", retired: true }));
        }),
    );
    return Story.make({ name: "reconnects-first", hosts: [host], extraLayer: retirement.layer })(
      publishStatusUrl(host),
      ...connect(host),
      ...goDown(host),
      ...pass(15),
      expectKept(host, retirement, 1),
      Connection.setEndpoint(host, { failSocketOpen: false }),
      Story.Client.retryNow(host),
      Story.Client.awaitConnected(host, { minGeneration: 2 }),
      Story.do("the late answer arrives", () => release()),
      ...pass(2),
      expectKept(host, retirement, 1),
    );
  });

  it.effect("keeps an environment that is reconnecting when it is reported retired", () => {
    const host = defineSandbox();
    const retirement = makeRetirement();
    return Story.make({ name: "attempt-under-way", hosts: [host], extraLayer: retirement.layer })(
      publishStatusUrl(host),
      ...connect(host),
      ...goDown(host),
      ...pass(10),
      Story.do("the status service is slow to notice the return", () => retirement.retires()),
      Connection.setEndpoint(host, { failSocketOpen: false, socketOpenDelay: "8 seconds" }),
      Story.Client.retryNow(host),
      ...pass(6),
      Connection.expectState(host, { phase: "connecting" }),
      expectKept(host, retirement, 1),
      ...pass(4),
      Story.Client.awaitConnected(host, { minGeneration: 2 }),
      expectKept(host, retirement, 1),
    );
  });

  it.effect("forgets a retired environment once the attempt under way has failed", () => {
    const host = defineSandbox();
    const retirement = makeRetirement();
    retirement.retires();
    return Story.make({ name: "attempt-fails", hosts: [host], extraLayer: retirement.layer })(
      publishStatusUrl(host),
      ...connect(host),
      ...goDown(host),
      ...pass(4),
      // The next attempts hang until they time out, so the first answer arrives during one.
      Connection.setEndpoint(host, { failSocketOpen: false, socketOpenSilent: true }),
      ...pass(12),
      Connection.expectState(host, { phase: "connecting" }),
      expectKept(host, retirement, 1),
      ...pass(20),
      expectForgotten(host, retirement),
    );
  });

  it.effect.each([
    { name: "keeps an environment reached only through T3 Connect", direct: false },
    { name: "forgets an environment whose direct route is gone too", direct: true },
  ])("$name while T3 Connect fails", ({ direct }) => {
    const tunnel = "https://tunnel.example.test";
    const host = Story.Host.define("env-sandbox", {
      label: "Sandbox 12",
      httpBaseUrl: "https://sandbox.example.test",
      aliasOrigins: [tunnel],
      dpopEnabled: true,
    });
    const retirement = makeRetirement();
    retirement.retires();
    return Story.make({
      name: "connect-fails",
      hosts: [host],
      initialCloudAccount: { accountId: "account-1" },
      extraLayer: retirement.layer,
    })(
      publishStatusUrl(host),
      Story.Relay.linkHost(host, { httpBaseUrl: tunnel }),
      Story.Client.registerRelay(host),
      ...(direct ? [Story.Client.registerBearer(host)] : []),
      Story.Client.awaitConnected(host, { minGeneration: 1 }),
      Story.settle(20),
      Auth.setRelay(host, { connectFault: { kind: "unavailable" } }),
      Auth.setRelayDpop(host, null),
      Connection.setEndpoint(host, { httpSilent: true, socketOpenSilent: true }),
      Connection.setEndpoint(host, { origin: tunnel, failSocketOpen: true }),
      Story.Host.dropSockets(host, { code: 1006 }),
      ...pass(14),
      Story.do("the failure on record is T3 Connect's", (state) =>
        Effect.gen(function* () {
          const connection = yield* state.registry().state(host.environmentId);
          expect(connection.lastFailure?.hop).toBe("relay");
        }),
      ),
      ...pass(61),
      direct ? expectForgotten(host, retirement) : expectKept(host, retirement, 0),
    );
  });

  it.effect("asks nothing while the device is offline or the environment is off", () => {
    const host = defineSandbox();
    const retirement = makeRetirement();
    return Story.make({ name: "offline-and-off", hosts: [host], extraLayer: retirement.layer })(
      publishStatusUrl(host),
      ...connect(host),
      Connection.setEndpoint(host, { failSocketOpen: true }),
      Story.do("retire it", () => retirement.retires()),
      Story.Network.setStatus("offline"),
      Story.Host.dropSockets(host, { code: 1006 }),
      ...pass(30),
      expectKept(host, retirement, 0),
      Story.Client.setEnabled(host, false),
      Story.Network.setStatus("online"),
      ...pass(30),
      expectKept(host, retirement, 0),
    );
  });

  it.effect("saves the URL on the next connection after a failed save", () => {
    const host = defineSandbox();
    const retirement = makeRetirement();
    return Story.make({ name: "save-failed", hosts: [host], extraLayer: retirement.layer })(
      publishStatusUrl(host),
      Story.do("the next save fails", (state) => {
        state.storage.beforeSetStatusUrl = () =>
          Effect.fail(
            new Persistence.ConnectionPersistenceError({
              operation: "set-connection-routes",
              message: "storage is full",
            }),
          );
      }),
      ...connect(host),
      Story.do("nothing is saved yet", (state) => {
        expect(state.storage.statusUrls.size).toBe(0);
        state.storage.beforeSetStatusUrl = undefined;
      }),
      Story.Client.reconnect(host),
      Story.settle(20),
      Story.do("the URL is saved", (state) => {
        expect(state.storage.statusUrls.get(host.environmentId)).toBe(STATUS_URL);
      }),
    );
  });

  it.effect("finishes saving the URL when the session drops during the save", () => {
    const host = defineSandbox();
    const retirement = makeRetirement();
    return Story.make({ name: "drop-during-save", hosts: [host], extraLayer: retirement.layer })(
      publishStatusUrl(host),
      Story.do("saving takes a while", (state) => {
        state.storage.beforeSetStatusUrl = () => Effect.sleep("3 seconds");
      }),
      ...connect(host),
      ...goDown(host),
      ...pass(2),
      Story.do("the URL is saved", (state) => {
        expect(state.storage.statusUrls.get(host.environmentId)).toBe(STATUS_URL);
      }),
    );
  });

  it.effect("stops saving a URL the server no longer names", () => {
    const host = defineSandbox();
    const retirement = makeRetirement();
    return Story.make({ name: "url-withdrawn", hosts: [host], extraLayer: retirement.layer })(
      publishStatusUrl(host),
      ...connect(host),
      Story.Host.configure(host, "names no status URL", (fake) => {
        const { statusUrl: _statusUrl, ...descriptor } = fake.descriptor;
        fake.descriptor = descriptor;
        fake.serverConfig = { ...fake.serverConfig, environment: descriptor };
      }),
      Story.Client.reconnect(host),
      Story.settle(20),
      Story.do("nothing is saved", (state) => {
        expect(state.storage.statusUrls.size).toBe(0);
      }),
    );
  });
});
