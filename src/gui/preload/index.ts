import { contextBridge, ipcRenderer, webUtils } from "electron";
import { MAIN_CHANNEL, invokeChannel, isMainToRenderer, type AppApi } from "../shared/ipc.js";

/** 화면에 노출하는 API. 모든 호출은 main으로 invoke하고 main의 메시지는 `on`으로 받는다 */
const api: AppApi = {
  on(listener) {
    const handler = (_event: unknown, value: unknown): void => {
      if (isMainToRenderer(value)) listener(value);
    };
    ipcRenderer.on(MAIN_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(MAIN_CHANNEL, handler);
    };
  },
  ready: () => ipcRenderer.invoke(invokeChannel("ready")),
  send: (text, files, imageIds) => ipcRenderer.invoke(invokeChannel("send"), text, files, imageIds),
  interrupt: () => ipcRenderer.invoke(invokeChannel("interrupt")),
  compact: (instruction) => ipcRenderer.invoke(invokeChannel("compact"), instruction),
  setMode: (mode) => ipcRenderer.invoke(invokeChannel("setMode"), mode),
  setModel: (model) => ipcRenderer.invoke(invokeChannel("setModel"), model),
  listModels: () => ipcRenderer.invoke(invokeChannel("listModels")),
  runCommand: (line) => ipcRenderer.invoke(invokeChannel("runCommand"), line),
  answerPermission: (id, decision) => ipcRenderer.invoke(invokeChannel("answerPermission"), id, decision),
  answerQuestion: (id, answers) => ipcRenderer.invoke(invokeChannel("answerQuestion"), id, answers),
  listSessions: () => ipcRenderer.invoke(invokeChannel("listSessions")),
  listPersonas: () => ipcRenderer.invoke(invokeChannel("listPersonas")),
  newConversation: (persona, inNewWindow, carry) =>
    ipcRenderer.invoke(invokeChannel("newConversation"), persona, inNewWindow, carry),
  continueWithPersona: (sessionId, persona) =>
    ipcRenderer.invoke(invokeChannel("continueWithPersona"), sessionId, persona),
  resolveCarryFailure: (choice) => ipcRenderer.invoke(invokeChannel("resolveCarryFailure"), choice),
  retryGreeting: () => ipcRenderer.invoke(invokeChannel("retryGreeting")),
  prepareAttachment: (input) => ipcRenderer.invoke(invokeChannel("prepareAttachment"), input),
  attachmentThumb: (path) => ipcRenderer.invoke(invokeChannel("attachmentThumb"), path),
  openSession: (sessionId, inNewWindow) => ipcRenderer.invoke(invokeChannel("openSession"), sessionId, inNewWindow),
  readHistory: () => ipcRenderer.invoke(invokeChannel("readHistory")),
  appendHistory: (line) => ipcRenderer.invoke(invokeChannel("appendHistory"), line),
  listRecentProjects: () => ipcRenderer.invoke(invokeChannel("listRecentProjects")),
  openProject: (path) => ipcRenderer.invoke(invokeChannel("openProject"), path),
  removeRecentProject: (path) => ipcRenderer.invoke(invokeChannel("removeRecentProject"), path),
  retryApiKey: () => ipcRenderer.invoke(invokeChannel("retryApiKey")),
  setPanels: (panels) => ipcRenderer.invoke(invokeChannel("setPanels"), panels),
  findInPage: (text, forward) => ipcRenderer.invoke(invokeChannel("findInPage"), text, forward),
  stopFindInPage: () => ipcRenderer.invoke(invokeChannel("stopFindInPage")),
  listDir: (path) => ipcRenderer.invoke(invokeChannel("listDir"), path),
  readFile: (path) => ipcRenderer.invoke(invokeChannel("readFile"), path),
  openPath: (path) => ipcRenderer.invoke(invokeChannel("openPath"), path),
  revealPath: (path) => ipcRenderer.invoke(invokeChannel("revealPath"), path),
  pathsExist: (paths) => ipcRenderer.invoke(invokeChannel("pathsExist"), paths),
  costDetail: () => ipcRenderer.invoke(invokeChannel("costDetail")),
  setStartingCredit: (usd) => ipcRenderer.invoke(invokeChannel("setStartingCredit"), usd),
  openManage: (section) => ipcRenderer.invoke(invokeChannel("openManage"), section),
  manageState: () => ipcRenderer.invoke(invokeChannel("manageState")),
  setManageSection: (section) => ipcRenderer.invoke(invokeChannel("setManageSection"), section),
  saveKey: (kind, value) => ipcRenderer.invoke(invokeChannel("saveKey"), kind, value),
  deleteKey: (kind) => ipcRenderer.invoke(invokeChannel("deleteKey"), kind),
  checkKey: (kind) => ipcRenderer.invoke(invokeChannel("checkKey"), kind),
  setGeneral: (patch) => ipcRenderer.invoke(invokeChannel("setGeneral"), patch),
  setPrice: (model, price) => ipcRenderer.invoke(invokeChannel("setPrice"), model, price),
  resetPrices: () => ipcRenderer.invoke(invokeChannel("resetPrices")),
  syncCost: () => ipcRenderer.invoke(invokeChannel("syncCost")),
  listAppKeys: () => ipcRenderer.invoke(invokeChannel("listAppKeys")),
  setAppKeyId: (id) => ipcRenderer.invoke(invokeChannel("setAppKeyId"), id),
  setShortcut: (action, key) => ipcRenderer.invoke(invokeChannel("setShortcut"), action, key),
  forceShortcut: (action, key) => ipcRenderer.invoke(invokeChannel("forceShortcut"), action, key),
  resetShortcuts: () => ipcRenderer.invoke(invokeChannel("resetShortcuts")),
  setRecordingShortcut: (on) => ipcRenderer.invoke(invokeChannel("setRecordingShortcut"), on),
  readRulebook: () => ipcRenderer.invoke(invokeChannel("readRulebook")),
  saveRulebook: (text, baseVersion, force) =>
    ipcRenderer.invoke(invokeChannel("saveRulebook"), text, baseVersion, force),
  rulebookFiles: (projectPath) => ipcRenderer.invoke(invokeChannel("rulebookFiles"), projectPath),
  openRulebookFile: (path) => ipcRenderer.invoke(invokeChannel("openRulebookFile"), path),
  skillList: (projectPath) => ipcRenderer.invoke(invokeChannel("skillList"), projectPath),
  skillFiles: (id) => ipcRenderer.invoke(invokeChannel("skillFiles"), id),
  readSkillFile: (id, file) => ipcRenderer.invoke(invokeChannel("readSkillFile"), id, file),
  saveSkillFile: (id, file, text, baseVersion, force) =>
    ipcRenderer.invoke(invokeChannel("saveSkillFile"), id, file, text, baseVersion, force),
  setSkillEnabled: (id, enabled) => ipcRenderer.invoke(invokeChannel("setSkillEnabled"), id, enabled),
  createSkill: (name, description) => ipcRenderer.invoke(invokeChannel("createSkill"), name, description),
  deleteSkill: (id) => ipcRenderer.invoke(invokeChannel("deleteSkill"), id),
  revealSkill: (id) => ipcRenderer.invoke(invokeChannel("revealSkill"), id),
  setManageDirty: (dirty) => ipcRenderer.invoke(invokeChannel("setManageDirty"), dirty),
  closeManage: () => ipcRenderer.invoke(invokeChannel("closeManage")),
  pathForFile: (file) => webUtils.getPathForFile(file),
};

contextBridge.exposeInMainWorld("app", api);
