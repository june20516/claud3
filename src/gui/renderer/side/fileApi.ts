import type { AppApi } from "../../shared/ipc.js";

/** 보조 패널 탭이 쓰는 파일 메서드만 고른 AppApi */
export type SideFileApi = Pick<AppApi, "listDir" | "readFile" | "openPath" | "revealPath" | "pathsExist">;
