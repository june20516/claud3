// 단축키 표와 키 글 파싱·표시·겹침 확인 (I/O 없음). 메뉴(main)와 화면이 함께 쓴다.
// 키 글은 Electron accelerator 형식이고, 수정키 순서는 Shift+Alt+CmdOrCtrl+Ctrl이다. 빈 글은 단축키 없음.

export type ShortcutAction =
  | "newConversation"
  | "newWindow"
  | "openProject"
  | "openSessions"
  | "openManage"
  | "closeWindow"
  | "quit"
  | "togglePersonaPanel"
  | "toggleSidePanel"
  | "find"
  | "focusInput"
  | "interrupt"
  | "zoomIn"
  | "zoomOut"
  | "zoomReset"
  | "cyclePermissionMode";

export interface ShortcutSpec {
  action: ShortcutAction;
  defaultKey: string;
  /** 참이면 바꿀 수 없다 */
  fixed: boolean;
  /** 키를 받는 곳: 앱 메뉴 또는 화면 */
  handledBy: "menu" | "renderer";
}

function menu(action: ShortcutAction, defaultKey: string): ShortcutSpec {
  return { action, defaultKey, fixed: false, handledBy: "menu" };
}

export const SHORTCUT_ACTIONS: readonly ShortcutSpec[] = [
  menu("newConversation", "CmdOrCtrl+N"),
  menu("newWindow", "Shift+CmdOrCtrl+N"),
  menu("openProject", "CmdOrCtrl+O"),
  menu("openSessions", "CmdOrCtrl+K"),
  menu("openManage", "CmdOrCtrl+,"),
  { ...menu("closeWindow", "CmdOrCtrl+W"), fixed: true },
  { ...menu("quit", "CmdOrCtrl+Q"), fixed: true },
  menu("togglePersonaPanel", "CmdOrCtrl+B"),
  menu("toggleSidePanel", "Alt+CmdOrCtrl+B"),
  menu("find", "CmdOrCtrl+F"),
  menu("focusInput", "CmdOrCtrl+L"),
  { action: "interrupt", defaultKey: "Escape", fixed: true, handledBy: "renderer" },
  menu("zoomIn", "CmdOrCtrl+Plus"),
  menu("zoomOut", "CmdOrCtrl+-"),
  menu("zoomReset", "CmdOrCtrl+0"),
  { action: "cyclePermissionMode", defaultKey: "Shift+Tab", fixed: false, handledBy: "renderer" },
];

/** 편집 메뉴 역할이 쓰는 키 */
const EDIT_KEYS = ["CmdOrCtrl+C", "CmdOrCtrl+V", "CmdOrCtrl+X", "CmdOrCtrl+A", "CmdOrCtrl+Z", "Shift+CmdOrCtrl+Z"];

/** 앱 메뉴 역할이 쓰는 키: 숨기기(⌘H)·다른 앱 숨기기(⌥⌘H)·최소화(⌘M) */
const MENU_ROLE_KEYS = ["CmdOrCtrl+H", "Alt+CmdOrCtrl+H", "CmdOrCtrl+M"];

/** 어떤 동작에도 새로 줄 수 없는 키 */
export const RESERVED_KEYS: readonly string[] = [
  ...SHORTCUT_ACTIONS.filter((spec) => spec.fixed).map((spec) => spec.defaultKey),
  ...EDIT_KEYS,
  ...MENU_ROLE_KEYS,
];

/**
 * 입력창(InputBox)이 먼저 처리하는 키: 전송·줄바꿈(Enter), 입력 기록(위·아래), 중단(Escape),
 * 커서 이동·지우기(← → Home End Backspace Delete, ⌘←·⌥⌫ 같은 조합 포함).
 * 수정키를 붙여도 입력창이 먹어 단축키가 동작하지 않으므로 어떤 조합도 주지 않는다
 */
const INPUT_KEY_NAMES: readonly string[] = [
  "Enter",
  "Up",
  "Down",
  "Escape",
  "Left",
  "Right",
  "Home",
  "End",
  "Backspace",
  "Delete",
];

/** ⇧만 붙어도 받는 키. 그 밖의 ⇧ 조합은 입력창의 글자 입력·줄바꿈을 막는다 */
const SHIFT_ONLY_KEYS: readonly string[] = ["Shift+Tab"];

export type KeyEventLike = {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
};

const MODIFIERS = ["Shift", "Alt", "CmdOrCtrl", "Ctrl"];
const MODIFIER_EVENT_KEYS = ["Meta", "Shift", "Alt", "AltGraph", "Control", "CapsLock", "Fn"];

const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
const DIGITS = [..."0123456789"];
const FUNCTION_KEYS = Array.from({ length: 24 }, (_, index) => `F${index + 1}`);

/** `KeyboardEvent.code` → 키 글의 키 이름. 여기 없는 키는 단축키로 받지 않는다 */
const KEY_NAMES: ReadonlyMap<string, string> = new Map([
  ...LETTERS.map((letter): [string, string] => [`Key${letter}`, letter]),
  ...DIGITS.map((digit): [string, string] => [`Digit${digit}`, digit]),
  ...FUNCTION_KEYS.map((name): [string, string] => [name, name]),
  ["Minus", "-"],
  ["Equal", "="],
  ["BracketLeft", "["],
  ["BracketRight", "]"],
  ["Backslash", "\\"],
  ["Semicolon", ";"],
  ["Quote", "'"],
  ["Comma", ","],
  ["Period", "."],
  ["Slash", "/"],
  ["Backquote", "`"],
  ["Space", "Space"],
  ["Tab", "Tab"],
  ["Enter", "Enter"],
  ["Escape", "Escape"],
  ["Backspace", "Backspace"],
  ["Delete", "Delete"],
  ["ArrowUp", "Up"],
  ["ArrowDown", "Down"],
  ["ArrowLeft", "Left"],
  ["ArrowRight", "Right"],
  ["Home", "Home"],
  ["End", "End"],
  ["PageUp", "PageUp"],
  ["PageDown", "PageDown"],
]);

const KNOWN_KEY_NAMES: ReadonlySet<string> = new Set([...KEY_NAMES.values(), "Plus"]);

function isComposingEvent(event: KeyEventLike): boolean {
  return event.isComposing === true || event.key === "Process";
}

function joinKey(modifiers: ReadonlySet<string>, name: string): string {
  return [...MODIFIERS.filter((modifier) => modifiers.has(modifier)), name].join("+");
}

/** 누른 키의 키 글. 조합 중이거나 수정키만 눌렀거나 모르는 키면 undefined */
function acceleratorOf(event: KeyEventLike): string | undefined {
  if (isComposingEvent(event) || MODIFIER_EVENT_KEYS.includes(event.key)) return undefined;
  // "+"는 ⇧=로 치므로 Shift를 적지 않는다
  const typedPlus = event.code === "Equal" && event.key === "+";
  const name = typedPlus ? "Plus" : KEY_NAMES.get(event.code);
  if (name === undefined) return undefined;
  const modifiers = new Set<string>();
  if (event.shiftKey && !typedPlus) modifiers.add("Shift");
  if (event.altKey) modifiers.add("Alt");
  if (event.metaKey) modifiers.add("CmdOrCtrl");
  if (event.ctrlKey) modifiers.add("Ctrl");
  return joinKey(modifiers, name);
}

/** 동작에 새로 줄 수 없는 이유. 줄 수 있으면 undefined */
function rejectionOf(key: string): "reserved" | "needsModifier" | undefined {
  if (RESERVED_KEYS.includes(key)) return "reserved";
  if (SHIFT_ONLY_KEYS.includes(key)) return undefined;
  const modifiers = key.split("+");
  const name = modifiers.pop() ?? "";
  if (INPUT_KEY_NAMES.includes(name)) return "reserved";
  return modifiers.every((modifier) => modifier === "Shift") ? "needsModifier" : undefined;
}

/** 단축키 기록 칸에서 누른 키를 해석한다. ignore면 계속 기다린다 */
export function parseAccelerator(
  event: KeyEventLike,
): { key: string } | { reject: "reserved" | "needsModifier" } | { ignore: true } {
  const key = acceleratorOf(event);
  if (key === undefined) return { ignore: true };
  const reject = rejectionOf(key);
  return reject === undefined ? { key } : { reject };
}

/**
 * 키 글을 정해진 수정키 순서로 맞춘다. 읽을 수 없으면 invalid, 동작에 줄 수 없으면 그 이유.
 * 화면이 보낸 키 글과 설정 파일의 키 글을 같은 규칙으로 본다
 */
export function validateAccelerator(
  text: string,
): { key: string } | { reject: "reserved" | "needsModifier" | "invalid" } {
  const parts = text.split("+");
  const name = parts.pop() ?? "";
  const modifiers = new Set(parts);
  const readable =
    KNOWN_KEY_NAMES.has(name) && modifiers.size === parts.length && parts.every((part) => MODIFIERS.includes(part));
  if (!readable) return { reject: "invalid" };
  const key = joinKey(modifiers, name);
  const reject = rejectionOf(key);
  return reject === undefined ? { key } : { reject };
}

/** 설정 파일의 키 글. 읽을 수 없거나 줄 수 없는 키면 undefined */
function readKey(text: string): string | undefined {
  const result = validateAccelerator(text);
  return "key" in result ? result.key : undefined;
}

/** 기본 키에 설정에서 바꾼 키를 덮은 표 */
export function effectiveShortcuts(overrides: Record<string, string> = {}): Record<ShortcutAction, string> {
  const table = Object.fromEntries(
    SHORTCUT_ACTIONS.map((spec) => [spec.action, spec.defaultKey]),
  ) as Record<ShortcutAction, string>;
  for (const { action, fixed } of SHORTCUT_ACTIONS) {
    const value = overrides[action];
    if (fixed || value === undefined) continue;
    const key = value === "" ? "" : readKey(value);
    if (key !== undefined) table[action] = key;
  }
  return table;
}

/** 겹침을 볼 때의 키. `=`와 `Plus`는 같은 자판 키라 같은 키로 본다 */
function conflictKey(key: string): string {
  const parts = key.split("+");
  if (parts.at(-1) === "=") parts[parts.length - 1] = "Plus";
  return parts.join("+");
}

/** `key`를 이미 쓰는 다른 동작 */
export function findConflict(
  table: Record<ShortcutAction, string>,
  action: ShortcutAction,
  key: string,
): ShortcutAction | undefined {
  if (key === "") return undefined;
  const wanted = conflictKey(key);
  return SHORTCUT_ACTIONS.find((spec) => spec.action !== action && conflictKey(table[spec.action]) === wanted)?.action;
}

/** macOS 메뉴가 보이는 수정키 순서 */
const MODIFIER_SYMBOLS: readonly [string, string][] = [
  ["Ctrl", "⌃"],
  ["Alt", "⌥"],
  ["Shift", "⇧"],
  ["CmdOrCtrl", "⌘"],
];

const KEY_SYMBOLS: ReadonlyMap<string, string> = new Map([
  ["Escape", "Esc"],
  ["Plus", "+"],
  ["-", "−"],
]);

/** 키 글 → 화면 표시(`Shift+CmdOrCtrl+N` → `⇧⌘N`) */
export function formatAccelerator(key: string): string {
  const parts = key.split("+");
  const name = parts.pop() ?? "";
  const symbols = MODIFIER_SYMBOLS.filter(([modifier]) => parts.includes(modifier)).map(([, symbol]) => symbol);
  return symbols.join("") + (KEY_SYMBOLS.get(name) ?? name);
}

/** 화면이 받는 키(Esc·⇧Tab 등)가 눌렸는지 */
export function matchesKey(key: string, event: KeyEventLike): boolean {
  return key !== "" && acceleratorOf(event) === key;
}
