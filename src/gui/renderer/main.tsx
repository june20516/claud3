import { createRoot } from "react-dom/client";

const container = document.getElementById("root");
if (container === null) throw new Error("루트 요소를 찾을 수 없습니다");

createRoot(container).render(<p>준비 중</p>);
