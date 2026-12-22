// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ManageWindow } from "../src/gui/renderer/manage/ManageWindow.js";
import { setLanguage, t } from "../src/gui/renderer/messages.js";
import type { AppApi, MainToRenderer } from "../src/gui/shared/ipc.js";
import { effectiveShortcuts } from "../src/gui/shared/shortcuts.js";

afterEach(() => {
  cleanup();
  setLanguage("ko");
});

describe("ManageWindow 언어", () => {
  it("settings:changed의 언어를 화면 사전에 적용한다", () => {
    let emit: (message: MainToRenderer) => void = () => undefined;
    const api = {
      on: (listener: (message: MainToRenderer) => void) => {
        emit = listener;
        return () => undefined;
      },
      ready: vi.fn(async () => undefined),
    } as Partial<AppApi> as AppApi;
    render(<ManageWindow api={api} />);
    expect(api.ready).toHaveBeenCalled();
    act(() => emit({ channel: "settings:changed", settings: { showThinking: true, language: "en", shortcuts: effectiveShortcuts() } }));
    expect(t("send")).toBe("Send");
  });
});
