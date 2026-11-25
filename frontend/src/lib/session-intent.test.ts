import { afterEach, expect, it, vi } from "vitest";
import { runSessionRequest } from "./session-intent";

afterEach(() => vi.unstubAllGlobals());

it("holds the same browser lock through logout before dispatching sign-in", async () => {
  let tail: Promise<unknown> = Promise.resolve();
  const request = vi.fn((_name: string, task: () => Promise<unknown>) => {
    const result = tail.then(task);
    tail = result.catch(() => undefined);
    return result;
  });
  vi.stubGlobal("navigator", { locks: { request } });

  const sequence: string[] = [];
  const logoutStarted = Promise.withResolvers<void>();
  const finishLogout = Promise.withResolvers<void>();
  const logout = runSessionRequest(async () => {
    sequence.push("logout:start");
    logoutStarted.resolve();
    await finishLogout.promise;
    sequence.push("logout:end");
  });
  await logoutStarted.promise;
  const login = runSessionRequest(async () => {
    sequence.push("login");
  });

  expect(request.mock.calls.map(([name]) => name)).toEqual([
    "meperpos:session-cookies",
    "meperpos:session-cookies",
  ]);
  expect(sequence).toEqual(["logout:start"]);
  finishLogout.resolve();
  await Promise.all([logout, login]);
  expect(sequence).toEqual(["logout:start", "logout:end", "login"]);
});
