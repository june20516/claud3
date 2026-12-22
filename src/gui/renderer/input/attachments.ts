/** 입력창 첨부 칩: 파일 분류와 그림 바이트 읽기 */

import { ATTACHMENT_MAX_SOURCE_BYTES, type AttachmentResult } from "../../shared/ipc.js";
import type { UiText } from "../messages.js";
import type { ConvertToPng } from "./imageConvert.js";

export interface Attachment {
  key: number;
  name: UiText;
  kind: "image" | "path";
  state: "preparing" | "ready" | "failed";
  /** 준비된 그림 */
  id?: string;
  thumb?: string;
  /** 경로 칩 */
  path?: string;
  /** 실패 사유 */
  reason?: UiText;
}

export type ImageType = "png" | "jpeg" | "gif" | "webp";

const EXTENSION_TYPES: Record<string, ImageType> = { png: "png", jpg: "jpeg", jpeg: "jpeg", gif: "gif", webp: "webp" };

/** 그림으로 보낼 수 있는 파일이면 형식을 돌려준다. MIME이 비어 있으면 확장자로 본다 */
export function imageType(file: File): ImageType | undefined {
  const [major, minor = ""] = file.type.split("/");
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  const name = major === "image" ? minor : extension;
  return Object.hasOwn(EXTENSION_TYPES, name) ? EXTENSION_TYPES[name] : undefined;
}

/** main에 그림을 넘긴다. name이 없으면(붙여넣기) 키를 두지 않는다. 원본 상한을 넘으면 넘기지 않고 실패 */
export async function prepareImage(
  file: File,
  name: string | undefined,
  deps: {
    convertToPng: ConvertToPng;
    prepareAttachment(input: { name?: string; bytes: Uint8Array }): Promise<AttachmentResult>;
  },
): Promise<AttachmentResult | { ok: false; reason: UiText }> {
  // 원본이 상한을 넘으면 읽지도 바꾸지도 않는다(바꾸면 작아져서 main의 거절을 피해 간다)
  if (file.size > ATTACHMENT_MAX_SOURCE_BYTES) return { ok: false, reason: { key: "imageTooLarge" } };
  const type = imageType(file);
  const convert = type === "gif" || type === "webp";
  const bytes = convert ? await deps.convertToPng(file) : new Uint8Array(await file.arrayBuffer());
  return deps.prepareAttachment({ ...(name === undefined ? {} : { name }), bytes });
}
