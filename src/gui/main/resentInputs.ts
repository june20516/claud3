// 교체 중 보낸 말: 세션 교체가 도는 동안 사용자가 보낸 말을 모아, 교체 뒤 conversation:resent로 다시 그리게 한다. Electron을 모른다.
import type { ResentInput } from "../shared/ipc.js";

export interface ResentInputs {
  /** 교체 중이면 보낸 말을 모은다. 아니면 아무것도 하지 않는다 */
  note(input: ResentInput): void;
  /** 교체 하나를 시작한다. 겹친 교체가 이미 모으는 말이 있으면 같은 목록을 이어받는다 */
  begin(): ResentInput[];
  /** 교체 하나가 끝났다. 겹친 교체가 모두 끝났을 때만 모으기를 끝낸다 */
  end(): void;
}

export function createResentInputs(): ResentInputs {
  let collecting: ResentInput[] | undefined;
  let replacing = 0;

  return {
    note(input) {
      collecting?.push(input);
    },
    begin() {
      collecting ??= [];
      replacing += 1;
      return collecting;
    },
    end() {
      replacing -= 1;
      if (replacing === 0) collecting = undefined;
    },
  };
}
