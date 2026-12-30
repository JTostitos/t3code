import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const native = vi.hoisted(() => ({ showToast: vi.fn(), hideToast: vi.fn() }));
vi.mock("app-t3uikit", () => ({
  T3UIKit: class {
    showToast(message: string) {
      native.showToast(message);
    }
    hideToast() {
      native.hideToast();
    }
  },
}));
vi.mock("../../platform/native.ts", () => ({ copyText: () => {} }));
vi.mock("nitro-ui-core", () => ({ Platform: { OS: "ios" } }));

import { showNoticeInTurn, showToast } from "../../ui/uikit.ts";
import { showThreadUndoNotice } from "./threadUndoNotice.ts";

describe("showThreadUndoNotice", () => {
  afterEach(() => {
    vi.useRealTimers();
    native.showToast.mockClear();
    native.hideToast.mockClear();
  });

  it("expiry does not hide a newer unrelated toast", () => {
    vi.useFakeTimers();
    showThreadUndoNotice({
      action: "Settled",
      claim: { isCurrent: () => true, finish: () => {} },
      undo: async () => {},
    });
    showToast({ message: "Copied", actionTitle: "", onAction: () => {}, onDismiss: () => {} });

    vi.advanceTimersByTime(5_000);

    expect(native.hideToast).not.toHaveBeenCalled();
  });

  it("stays while notices wait their turn, and each is then shown", () => {
    vi.useFakeTimers();
    showThreadUndoNotice({
      action: "Settled",
      claim: { isCurrent: () => true, finish: () => {} },
      undo: async () => {},
    });
    for (const message of ["Removed A", "Removed B"]) {
      showNoticeInTurn(message);
    }

    expect(native.showToast).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5_000);
    expect(native.showToast).toHaveBeenLastCalledWith("Removed A");
    vi.advanceTimersByTime(5_000);
    expect(native.showToast).toHaveBeenLastCalledWith("Removed B");
    vi.advanceTimersByTime(5_000);
    expect(native.hideToast).toHaveBeenCalledTimes(3);
  });

  it("gives a notice its full time again after a new Undo replaces it", () => {
    vi.useFakeTimers();
    const settle = () =>
      showThreadUndoNotice({
        action: "Settled",
        claim: { isCurrent: () => true, finish: () => {} },
        undo: async () => {},
      });
    settle();
    showNoticeInTurn("Removed A");
    vi.advanceTimersByTime(5_000);
    expect(native.showToast).toHaveBeenLastCalledWith("Removed A");

    settle();
    expect(native.showToast).toHaveBeenLastCalledWith("Settled thread");
    vi.advanceTimersByTime(5_000);
    expect(native.showToast).toHaveBeenLastCalledWith("Removed A");
    vi.advanceTimersByTime(4_999);
    expect(native.hideToast).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    expect(native.hideToast).toHaveBeenCalledTimes(3);
    expect(native.showToast).toHaveBeenCalledTimes(4);
  });
});
