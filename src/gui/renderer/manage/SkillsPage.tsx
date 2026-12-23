import { useRef, useState } from "react";

import type { AppApi, ManageState, SkillRow } from "../../shared/ipc.js";
import { SkillDetail } from "./SkillDetail.js";
import { SkillList } from "./SkillList.js";
import type { SaveForLeave } from "./useTextEditor.js";

/** 상세로 연 스킬 */
export type OpenedSkill = Pick<SkillRow, "id" | "name" | "origin" | "plugin">;

export interface SkillsPageProps {
  api: AppApi;
  state: ManageState;
  /** 앱 종료 중: 편집칸을 읽기 전용으로 둔다 */
  locked: boolean;
  /** 저장 안 한 편집이 있으면 관리 창의 저장 / 버리기 / 취소 시트를 거쳐 한다 */
  guarded(action: () => void): void;
  onDirtyChange(dirty: boolean): void;
  registerSave(save: SaveForLeave | undefined): void;
}

/** 하네스 › 스킬(spec 3c-2b): 목록과 상세 중 하나만 보인다 */
export function SkillsPage({ api, state, locked, guarded, onDirtyChange, registerSave }: SkillsPageProps) {
  const [opened, setOpened] = useState<OpenedSkill | undefined>(undefined);
  /** 고른 프로젝트. 상세에서 돌아와도 같은 프로젝트를 보인다 */
  const project = useRef<string | undefined>(undefined);

  if (opened === undefined) return <SkillList api={api} project={project} onOpen={setOpened} />;
  return (
    <SkillDetail key={opened.id} api={api} skill={opened} shortcuts={state.shortcuts} locked={locked} guarded={guarded}
      onDirtyChange={onDirtyChange} registerSave={registerSave}
      // 지우는 사이 다른 스킬을 열었으면 그 상세는 닫지 않는다
      onClose={() => setOpened((current) => (current?.id === opened.id ? undefined : current))} />
  );
}
