import { useCallback, useEffect, useRef, useState } from "react";

import type { ManageState, TextSaveResult } from "../../shared/ipc.js";
import { SHORTCUT_ACTIONS, matchesKey } from "../../shared/shortcuts.js";

/** ⌘S. 메뉴 단축키가 이 키를 쓰면 메뉴가 먼저 받으므로 화면은 받지 않는다(버튼만) */
export const SAVE_KEY = "CmdOrCtrl+S";
/** 메뉴가 받는 동작(앱 메뉴 accelerator)인지. 화면이 받는 동작의 키는 메뉴와 겹치지 않는다 */
const MENU_ACTIONS = new Set(SHORTCUT_ACTIONS.filter((spec) => spec.handledBy === "menu").map((spec) => spec.action));

/** 관리 창이 저장 안 한 편집을 지킬 때 부르는 저장. 저장했으면 true(실패·충돌이면 false) */
export type SaveForLeave = () => Promise<boolean>;

export type TextReadError = "read" | "binary" | "tooLarge";
export type TextReadResult = { text: string; version: string } | { error: TextReadError };

export type TextEditorDoc = { kind: "loading" } | { kind: "error"; error: TextReadError } | { kind: "ready" };
export type TextEditorStatus = "saved" | "failed" | "tooLarge";

/** 줄바꿈이 있고 모두 CRLF인지. 섞여 있으면 거짓 */
function isAllCrlf(text: string): boolean {
  return text.includes("\r\n") && !/[\r\n]/.test(text.replaceAll("\r\n", ""));
}

export interface TextEditorOptions {
  /** 바뀌면 다시 읽으므로 useCallback으로 고정해 넘긴다 */
  read(): Promise<TextReadResult>;
  write(text: string, baseVersion: string, force: boolean): Promise<TextSaveResult>;
  shortcuts: ManageState["shortcuts"];
  /** 고칠 수 없는 파일: 저장 함수를 넘기지 않고 ⌘S도 받지 않는다 */
  readOnly: boolean;
  onDirtyChange(dirty: boolean): void;
  /** 편집기가 보이는 동안 관리 창이 쓸 저장 함수를 넘긴다(사라지면 undefined) */
  registerSave(save: SaveForLeave | undefined): void;
  /** 저장한 글(디스크에 쓴 그대로)을 알린다. 저장 중에 편집기가 사라졌어도 부른다. useCallback으로 고정해 넘긴다 */
  onSaved?(text: string): void;
}

/**
 * 글 파일 하나의 읽기·버전 확인 저장·충돌·⌘S(룰북과 스킬이 함께 쓴다). 다른 파일로 바꿀 때는 부품을 `key`로 새로
 * 만든다: 사라진 편집기로 늦게 온 응답은
 * 글·상태에 반영하지 않으므로 다른 파일을 바꾸지 않는다(저장했다는 것만 `onSaved`로 알린다)
 */
export function useTextEditor(options: TextEditorOptions) {
  const { read, write, shortcuts, readOnly, onDirtyChange, registerSave, onSaved } = options;
  const [doc, setDoc] = useState<TextEditorDoc>({ kind: "loading" });
  const [text, setText] = useState("");
  /** 마지막으로 읽거나 저장한 글. 지금 글과 다르면 저장 안 됨 */
  const [savedText, setSavedText] = useState("");
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<TextEditorStatus | undefined>(undefined);
  const [conflict, setConflict] = useState(false);

  // 저장 바탕: 마지막으로 읽거나 저장한 version. ⌘S·관리 창 시트가 지금 글을 읽게 글도 ref에 둔다
  const version = useRef("");
  const textRef = useRef("");
  /** 마지막으로 읽거나 저장한 글(기다린 저장 뒤 아직 고친 것이 남았는지 보려고) */
  const savedRef = useRef("");
  /** 읽은 글이 모두 CRLF였다. textarea가 줄바꿈을 LF로 바꾸므로 편집은 LF로 하고 저장할 때 되돌린다 */
  const crlf = useRef(false);
  /** 진행 중인 저장. 그동안 부른 저장(관리 창 시트)은 이것을 기다린다 */
  const inFlight = useRef<Promise<boolean> | undefined>(undefined);
  const mounted = useRef(false);

  const dirty = doc.kind === "ready" && text !== savedText;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async (): Promise<void> => {
    setDoc({ kind: "loading" });
    let result: TextReadResult;
    try {
      result = await read();
    } catch {
      result = { error: "read" };
    }
    if (!mounted.current) return;
    if ("error" in result) {
      setDoc({ kind: "error", error: result.error });
      return;
    }
    crlf.current = isAllCrlf(result.text);
    const loaded = crlf.current ? result.text.replaceAll("\r\n", "\n") : result.text;
    version.current = result.version;
    textRef.current = loaded;
    savedRef.current = loaded;
    setText(loaded);
    setSavedText(loaded);
    setStatus(undefined);
    setDoc({ kind: "ready" });
  }, [read]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  // 화면을 떠나면(버리기 뒤 등) 저장 안 한 편집도 없다
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const saveOnce = useCallback(
    async (force: boolean): Promise<boolean> => {
      const sent = textRef.current;
      const written = crlf.current ? sent.replaceAll("\n", "\r\n") : sent;
      setSaving(true);
      setStatus(undefined);
      let result: TextSaveResult;
      try {
        result = await write(written, version.current, force);
      } catch {
        result = { ok: false, reason: "write" };
      }
      if (result.ok) onSaved?.(written);
      if (!mounted.current) return result.ok;
      setSaving(false);
      if (result.ok) {
        version.current = result.version;
        savedRef.current = sent;
        setSavedText(sent);
        setConflict(false);
        setStatus("saved");
        return true;
      }
      if (result.reason === "conflict") setConflict(true);
      else setStatus(result.reason === "tooLarge" ? "tooLarge" : "failed");
      return false;
    },
    [write, onSaved],
  );

  /** 저장했고 고친 것이 남지 않았으면 true. 진행 중인 저장이 있으면 그것을 기다리고, 그 뒤에도 고친 것이 남았으면 다시 저장한다 */
  const save = useCallback(
    async (force = false): Promise<boolean> => {
      while (inFlight.current !== undefined) {
        if (!(await inFlight.current)) return false;
        if (textRef.current === savedRef.current) return true;
      }
      const run = saveOnce(force).finally(() => {
        inFlight.current = undefined;
      });
      inFlight.current = run;
      return run;
    },
    [saveOnce],
  );

  const editable = doc.kind === "ready" && !readOnly;
  useEffect(() => {
    if (!editable) return undefined;
    registerSave(() => save());
    return () => registerSave(undefined);
  }, [editable, registerSave, save]);

  const menuOwnsSave = shortcuts.some((row) => MENU_ACTIONS.has(row.action) && row.key === SAVE_KEY);
  useEffect(() => {
    if (menuOwnsSave || !editable) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.keyCode === 229) return;
      // ⌘S만(Ctrl+S는 단축키 규칙에서 다른 키다)
      if (!matchesKey(SAVE_KEY, event)) return;
      event.preventDefault();
      if (!conflict) void save();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [menuOwnsSave, editable, conflict, save]);

  const change = (next: string): void => {
    textRef.current = next;
    setText(next);
    setStatus(undefined);
  };

  const closeConflict = (): void => setConflict(false);
  const reload = (): void => {
    setConflict(false);
    void load();
  };

  return { doc, text, dirty, saving, status, conflict, menuOwnsSave, change, save, reload, closeConflict };
}
