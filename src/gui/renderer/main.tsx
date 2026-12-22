import { createRoot } from "react-dom/client";

import type { AppApi } from "../shared/ipc.js";
import { ChatWindow } from "./chat/ChatWindow.js";
import { ManageWindow } from "./manage/ManageWindow.js";
import { StartWindow } from "./start/StartWindow.js";

declare global {
  interface Window {
    /** preload가 노출한 main API(하나뿐) */
    app: AppApi;
  }
}

const container = document.getElementById("root");
if (container === null) throw new Error("루트 요소를 찾을 수 없습니다");

// 창 종류는 main이 주소의 ?kind=chat|start|manage로 알려 준다
const kind = new URLSearchParams(window.location.search).get("kind");

function Root() {
  if (kind === "chat") return <ChatWindow api={window.app} />;
  if (kind === "manage") return <ManageWindow api={window.app} />;
  return <StartWindow api={window.app} />;
}

createRoot(container).render(<Root />);
