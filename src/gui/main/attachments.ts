// 화면이 붙여넣거나 끌어 놓은 그림을 확인·축소해 앱 폴더에 저장한다. 지우지 않는다(세션 기록이 가리킨다).
// Electron을 모른다: 이미지 코덱은 주입받는다.
import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import type { InputImage } from "../../harness/runner.js";
import { writeFileAtomic } from "../../harness/store/jsonFile.js";
import { ATTACHMENT_MAX_EDGE, ATTACHMENT_MAX_PER_MESSAGE, ATTACHMENT_MAX_SOURCE_BYTES, type AttachmentResult } from "../shared/ipc.js";
import { isWithin } from "./fileAccess.js";

export type { AttachmentResult };

export interface ImageCodec {
  /** 읽지 못하면 undefined */
  decode(bytes: Uint8Array): DecodedImage | undefined;
}

export interface DecodedImage {
  width: number;
  height: number;
  resize(width: number, height: number): DecodedImage;
  toPng(): Uint8Array;
  toJpeg(quality: number): Uint8Array;
}

export interface AttachmentStore {
  prepare(input: { name?: string; bytes: Uint8Array }): Promise<AttachmentResult>;
  /** 이번 실행에서 prepare가 만든 id만 안다 */
  resolve(id: string): InputImage | undefined;
  /** 저장 폴더 안의 그림만 data URL로. 그 밖이거나 읽지 못하면 undefined */
  thumbnail(path: string): Promise<string | undefined>;
}

export const ATTACHMENT_LIMITS = {
  maxSourceBytes: ATTACHMENT_MAX_SOURCE_BYTES,
  maxPerMessage: ATTACHMENT_MAX_PER_MESSAGE,
  maxEdge: ATTACHMENT_MAX_EDGE,
  maxStoredBytes: 3_932_160,
  jpegQuality: 80,
  thumbEdge: 160,
} as const;

const UNSUPPORTED_FORMAT = "지원하지 않는 그림 형식이에요";
const TOO_LARGE = "그림이 너무 커요";
const UNREADABLE = "읽을 수 없는 그림이에요";
const SAVE_FAILED = "그림을 저장하지 못했어요";
const PASTED_NAME = "붙여넣은 그림";

type SourceFormat = "png" | "jpeg" | "gif" | "webp";

interface EncodedImage {
  data: Uint8Array;
  mediaType: InputImage["mediaType"];
  thumb: string;
}

/** 파일 머리로 형식을 판정한다(이름의 확장자는 믿지 않는다) */
function sniffFormat(bytes: Uint8Array): SourceFormat | undefined {
  const head = Buffer.from(bytes.subarray(0, 12)).toString("latin1");
  if (head.startsWith("\x89PNG")) return "png";
  if (head.startsWith("\xff\xd8\xff")) return "jpeg";
  if (head.startsWith("GIF8")) return "gif";
  if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return "webp";
  return undefined;
}

/** 긴 변이 `edge`를 넘으면 비율을 지켜 줄인다 */
function shrink(image: DecodedImage, edge: number): DecodedImage {
  const longest = Math.max(image.width, image.height);
  if (longest <= edge) return image;
  const scaled = (length: number) => Math.max(1, Math.round((length * edge) / longest));
  return image.resize(scaled(image.width), scaled(image.height));
}

function thumbnailUrl(image: DecodedImage): string {
  const png = shrink(image, ATTACHMENT_LIMITS.thumbEdge).toPng();
  return `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
}

export function createAttachmentStore(deps: { dir: string; codec: ImageCodec; now(): Date }): AttachmentStore {
  const { dir, codec, now } = deps;
  const prepared = new Map<string, InputImage>();

  function decode(bytes: Uint8Array): DecodedImage | undefined {
    const image = codec.decode(bytes);
    return image !== undefined && image.width > 0 && image.height > 0 ? image : undefined;
  }

  /** 저장할 모양으로 바꾼다. 못 바꾸면 거절 사유 */
  function encode(bytes: Uint8Array, format: SourceFormat): EncodedImage | string {
    const decoded = decode(bytes);
    if (decoded === undefined) return UNREADABLE;
    const image = shrink(decoded, ATTACHMENT_LIMITS.maxEdge);
    let mediaType: InputImage["mediaType"] = format === "jpeg" ? "image/jpeg" : "image/png";
    let data = mediaType === "image/jpeg" ? image.toJpeg(ATTACHMENT_LIMITS.jpegQuality) : image.toPng();
    if (mediaType === "image/png" && data.length > ATTACHMENT_LIMITS.maxStoredBytes) {
      mediaType = "image/jpeg";
      data = image.toJpeg(ATTACHMENT_LIMITS.jpegQuality);
    }
    if (data.length > ATTACHMENT_LIMITS.maxStoredBytes) return TOO_LARGE;
    return { data, mediaType, thumb: thumbnailUrl(image) };
  }

  /** `<dir>/<YYYY-MM>/<원본 해시>.<png|jpg>`에 쓴다. 같은 파일이 있으면 다시 쓰지 않는다 */
  async function save(source: Uint8Array, encoded: EncodedImage): Promise<string> {
    const date = now();
    const month = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    const hash = createHash("sha256").update(source).digest("hex").slice(0, 16);
    const path = join(dir, month, `${hash}.${encoded.mediaType === "image/jpeg" ? "jpg" : "png"}`);
    const saved = await stat(path).then((info) => info.isFile(), () => false);
    if (!saved) await writeFileAtomic(path, encoded.data);
    return path;
  }

  return {
    async prepare({ name, bytes }) {
      const label = name || PASTED_NAME;
      const reject = (reason: string): AttachmentResult => ({ ok: false, name: label, reason });

      if (bytes.length > ATTACHMENT_LIMITS.maxSourceBytes) return reject(TOO_LARGE);
      const format = sniffFormat(bytes);
      if (format === undefined) return reject(UNSUPPORTED_FORMAT);

      let encoded: EncodedImage | string;
      try {
        encoded = encode(bytes, format);
      } catch {
        return reject(UNREADABLE);
      }
      if (typeof encoded === "string") return reject(encoded);

      let path: string;
      try {
        path = await save(bytes, encoded);
      } catch {
        return reject(SAVE_FAILED);
      }
      const id = randomUUID();
      prepared.set(id, { path, mediaType: encoded.mediaType });
      return { ok: true, kind: "image", id, name: label, thumb: encoded.thumb };
    },

    resolve(id) {
      return prepared.get(id);
    },

    async thumbnail(path) {
      try {
        // 링크를 푼 실제 경로로 판정하고 그 경로를 읽는다
        const real = await realpath(path);
        if (!isWithin(await realpath(dir), real)) return undefined;
        const image = decode(await readFile(real));
        return image === undefined ? undefined : thumbnailUrl(image);
      } catch {
        return undefined;
      }
    },
  };
}
