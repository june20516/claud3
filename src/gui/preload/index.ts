import { contextBridge } from "electron";

/** 화면에 노출하는 API. 지금은 비어 있다 */
const api = {};

contextBridge.exposeInMainWorld("app", api);
