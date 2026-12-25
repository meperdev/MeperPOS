import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { QueryProvider } from "./QueryProvider";

/** The bell, the history and one mutation, mounted under the app's own client. */
function mount(options: {
  bell: () => Promise<string>;
  history: () => Promise<string>;
  save: () => Promise<string>;
  onSuccess?: () => void;
  onError?: () => void;
}) {
  return renderHook(
    () => ({
      bell: useQuery({ queryKey: ["alerts", "org-1"], queryFn: options.bell }),
      history: useQuery({
        queryKey: ["alerts", "notifications", "org-1", { page: 1 }],
        queryFn: options.history,
      }),
      save: useMutation({
        mutationFn: options.save,
        onSuccess: options.onSuccess,
        onError: options.onError,
      }),
    }),
    { wrapper: QueryProvider },
  );
}

const loaded = async (result: ReturnType<typeof mount>["result"]) =>
  waitFor(() => {
    expect(result.current.bell.isSuccess).toBe(true);
    expect(result.current.history.isSuccess).toBe(true);
  });

describe("QueryProvider", () => {
  afterEach(() => cleanup());

  it("asks the bell and the history again after a successful change", async () => {
    const bell = vi.fn().mockResolvedValue("bell");
    const history = vi.fn().mockResolvedValue("history");
    const onSuccess = vi.fn();
    const { result } = mount({
      bell,
      history,
      save: () => Promise.resolve("saved"),
      onSuccess,
    });
    await loaded(result);

    await act(async () => {
      await result.current.save.mutateAsync();
    });

    await waitFor(() => expect(bell).toHaveBeenCalledTimes(2));
    expect(history).toHaveBeenCalledTimes(2);
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it("asks nothing again after a failed change", async () => {
    const bell = vi.fn().mockResolvedValue("bell");
    const history = vi.fn().mockResolvedValue("history");
    const onError = vi.fn();
    const { result } = mount({
      bell,
      history,
      save: () => Promise.reject(new Error("409")),
      onError,
    });
    await loaded(result);

    await act(async () => {
      await result.current.save.mutateAsync().catch(() => {});
    });

    expect(bell).toHaveBeenCalledTimes(1);
    expect(history).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("does not make the change wait for the bell, nor fail it", async () => {
    const bell = vi
      .fn()
      .mockResolvedValueOnce("bell")
      .mockReturnValue(new Promise<string>(() => {}));
    const history = vi
      .fn()
      .mockResolvedValueOnce("history")
      .mockRejectedValue(new Error("down"));
    const { result } = mount({
      bell,
      history,
      save: () => Promise.resolve("saved"),
    });
    await loaded(result);

    let saved: string | undefined;
    await act(async () => {
      saved = await result.current.save.mutateAsync();
    });

    expect(saved).toBe("saved");
    await waitFor(() => expect(result.current.save.isSuccess).toBe(true));
    expect(bell).toHaveBeenCalledTimes(2);
  });
});
