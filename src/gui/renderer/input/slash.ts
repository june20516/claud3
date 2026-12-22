import { t, type MessageKey } from "../messages.js";

export interface SlashCommand {
  name: string;
  description: string;
}

/** 설명은 읽을 때마다 지금 언어로 찾는다 */
function command(name: string, key: MessageKey): SlashCommand {
  return { name, get description() { return t(key); } };
}

/** 자동 완성에 보이는 명령. 설명은 터미널 도움말과 같은 뜻의 한 줄이다. */
export const SLASH_COMMANDS: SlashCommand[] = [
  command("cost", "slashCost"),
  command("model", "slashModel"),
  command("mode", "slashMode"),
  command("clear", "slashClear"),
  command("compact", "slashCompact"),
  command("resume", "slashResume"),
  command("help", "slashHelp"),
  command("persona-create", "slashPersonaCreate"),
  command("condition", "slashCondition"),
  command("condition-create", "slashConditionCreate"),
  command("relationship", "slashRelationship"),
  command("growth", "slashGrowth"),
  command("import", "slashImport"),
  command("permissions", "slashPermissions"),
  command("trust", "slashTrust"),
];

/** 입력이 "/이름 일부"(공백 없음)일 때만 이름이 그것으로 시작하는 명령을 돌려준다. */
export function slashSuggestions(text: string, commands: SlashCommand[]): SlashCommand[] {
  if (!/^\/[^\s]*$/.test(text)) return [];
  const prefix = text.slice(1).toLowerCase();
  return commands.filter((c) => c.name.toLowerCase().startsWith(prefix));
}
