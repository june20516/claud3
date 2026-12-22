// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ManageWindow } from "../src/gui/renderer/manage/ManageWindow.js";
import { setLanguage, t } from "../src/gui/renderer/messages.js";
import type { AppApi, MainToRenderer } from "../src/gui/shared/ipc.js";
import { effectiveShortcuts } from "../src/gui/shared/shortcuts.js";

afterEach(() => {
  cleanup();
  setLanguage("ko");
});

describe("ManageWindow 언어", () => {
  // ready()에 main이 바로 답해도 받아야 하므로, 가짜 ready가 그 자리에서 메시지를 낸다
  const answeringApi = (): AppApi => {
    const listeners = new Set<(message: MainToRenderer) => void>();
    return {
      on: (listener: (message: MainToRenderer) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      ready: async () => {
        const message: MainToRenderer = {
          channel: "settings:changed",
          settings: { showThinking: true, language: "en", shortcuts: effectiveShortcuts() },
        };
        for (const listener of listeners) listener(message);
      },
    } as Partial<AppApi> as AppApi;
  };

  it("ready()가 바로 보낸 settings:changed의 언어를 적용한다", async () => {
    render(<ManageWindow api={answeringApi()} />);
    await act(async () => {});
    expect(t("send")).toBe("Send");
  });

  it("언어에 맞춰 문서의 lang을 바꾼다", () => {
    setLanguage("en");
    expect(document.documentElement.lang).toBe("en");
    setLanguage("ko");
    expect(document.documentElement.lang).toBe("ko");
  });
});
