import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ATTACHMENT_LIMITS,
  createAttachmentStore,
  type AttachmentResult,
  type DecodedImage,
  type ImageCodec,
} from "../src/gui/main/attachments.js";

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_HEAD = [0xff, 0xd8, 0xff, 0xe0];
const GIF_HEAD = [...Buffer.from("GIF89a")];
const WEBP_HEAD = [...Buffer.from("RIFF\0\0\0\0WEBPVP8 ")];

function sourceBytes(head: number[], tail = "a"): Uint8Array {
  return new Uint8Array([...head, ...Buffer.from(tail)]);
}

interface FakeCodecOptions {
  width?: number;
  height?: number;
  /** 인코드 결과의 바이트 수(기본은 표시 글자만) */
  pngBytes?: number;
  jpegBytes?: number;
  unreadable?: boolean;
}

/** 인코드 결과에 "형식:가로x세로"를 적어 무엇이 저장됐는지 읽을 수 있는 가짜 코덱 */
function fakeCodec(options: FakeCodecOptions = {}) {
  const decoded: Uint8Array[] = [];
  function output(label: string, size = 0): Uint8Array {
    const buffer = Buffer.alloc(Math.max(size, label.length));
    buffer.write(label);
    return buffer;
  }
  function image(width: number, height: number): DecodedImage {
    return {
      width,
      height,
      resize: (nextWidth, nextHeight) => image(nextWidth, nextHeight),
      toPng: () => output(`png:${width}x${height}`, width > ATTACHMENT_LIMITS.thumbEdge ? options.pngBytes : 0),
      toJpeg: (quality) => output(`jpeg${quality}:${width}x${height}`, options.jpegBytes),
    };
  }
  const codec: ImageCodec = {
    decode(bytes) {
      decoded.push(bytes);
      return options.unreadable ? undefined : image(options.width ?? 1000, options.height ?? 800);
    },
  };
  return { codec, decoded };
}

function imageResult(result: AttachmentResult) {
  if (!result.ok || result.kind !== "image") throw new Error(`그림이 아닙니다: ${JSON.stringify(result)}`);
  return result;
}

function thumbText(dataUrl: string | undefined): string {
  const prefix = "data:image/png;base64,";
  expect(dataUrl?.startsWith(prefix)).toBe(true);
  return Buffer.from((dataUrl ?? "").slice(prefix.length), "base64").toString("utf8");
}

describe("첨부 저장소", () => {
  let base: string;
  let dir: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "attachments-"));
    dir = join(base, "attachments");
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  function store(options: FakeCodecOptions = {}) {
    const fake = fakeCodec(options);
    const attachments = createAttachmentStore({ dir, codec: fake.codec, now: () => new Date(2026, 11, 22, 10) });
    return { attachments, decoded: fake.decoded };
  }

  async function storedFiles(): Promise<string[]> {
    return readdir(join(dir, "2026-12")).catch(() => []);
  }

  it.each([
    ["png", PNG_HEAD, "image/png"],
    ["jpeg", JPEG_HEAD, "image/jpeg"],
    ["gif", GIF_HEAD, "image/png"],
    ["webp", WEBP_HEAD, "image/png"],
  ])("%s 원본은 파일 머리로 알아보고 저장한다", async (_format, head, mediaType) => {
    const { attachments } = store();
    const result = imageResult(await attachments.prepare({ name: "a.bin", bytes: sourceBytes(head) }));
    const image = attachments.resolve(result.id);
    expect(image?.mediaType).toBe(mediaType);
    expect(image?.path.endsWith(mediaType === "image/jpeg" ? ".jpg" : ".png")).toBe(true);
  });

  it("그 밖의 형식은 거절한다", async () => {
    const { attachments, decoded } = store();
    const result = await attachments.prepare({ name: "a.png", bytes: sourceBytes([...Buffer.from("<svg>")]) });
    expect(result).toEqual({ ok: false, name: "a.png", reason: "지원하지 않는 그림 형식이에요" });
    expect(decoded).toHaveLength(0);
  });

  it("20MB를 넘는 원본은 디코드하지 않고 거절한다", async () => {
    const { attachments, decoded } = store();
    const bytes = new Uint8Array(ATTACHMENT_LIMITS.maxSourceBytes + 1);
    bytes.set(PNG_HEAD);
    const result = await attachments.prepare({ name: "big.png", bytes });
    expect(result).toEqual({ ok: false, name: "big.png", reason: "그림이 너무 커요" });
    expect(decoded).toHaveLength(0);
  });

  it("읽지 못하는 그림은 거절한다", async () => {
    const { attachments } = store({ unreadable: true });
    const result = await attachments.prepare({ name: "a.png", bytes: sourceBytes(PNG_HEAD) });
    expect(result).toEqual({ ok: false, name: "a.png", reason: "읽을 수 없는 그림이에요" });
  });

  it("크기가 0인 그림은 읽을 수 없는 그림이다", async () => {
    const { attachments } = store({ width: 0, height: 0 });
    const result = await attachments.prepare({ name: "a.png", bytes: sourceBytes(PNG_HEAD) });
    expect(result).toMatchObject({ ok: false, reason: "읽을 수 없는 그림이에요" });
  });

  it.each([
    [2000, 1000, "1568x784"],
    [1000, 2000, "784x1568"],
    [1000, 800, "1000x800"],
  ])("%dx%d는 %s로 저장한다", async (width, height, size) => {
    const { attachments } = store({ width, height });
    const result = imageResult(await attachments.prepare({ name: "a.png", bytes: sourceBytes(PNG_HEAD) }));
    const path = attachments.resolve(result.id)?.path ?? "";
    expect(await readFile(path, "utf8")).toBe(`png:${size}`);
  });

  it("썸네일은 긴 변 160px png data URL이다", async () => {
    const { attachments } = store({ width: 2000, height: 1000 });
    const result = imageResult(await attachments.prepare({ name: "a.png", bytes: sourceBytes(PNG_HEAD) }));
    expect(result.name).toBe("a.png");
    expect(thumbText(result.thumb)).toBe("png:160x80");
  });

  it("png가 3.75MB를 넘으면 JPEG 품질 80으로 저장한다", async () => {
    const { attachments } = store({ pngBytes: ATTACHMENT_LIMITS.maxStoredBytes + 1 });
    const result = imageResult(await attachments.prepare({ name: "a.png", bytes: sourceBytes(PNG_HEAD) }));
    const image = attachments.resolve(result.id);
    expect(image?.mediaType).toBe("image/jpeg");
    expect(await readFile(image?.path ?? "", "utf8")).toBe("jpeg80:1000x800");
  });

  it("JPEG로도 3.75MB를 넘으면 거절하고 저장하지 않는다", async () => {
    const over = ATTACHMENT_LIMITS.maxStoredBytes + 1;
    const { attachments } = store({ pngBytes: over, jpegBytes: over });
    const result = await attachments.prepare({ name: "a.png", bytes: sourceBytes(PNG_HEAD) });
    expect(result).toEqual({ ok: false, name: "a.png", reason: "그림이 너무 커요" });
    expect(await storedFiles()).toEqual([]);
  });

  it("달 폴더에 원본 해시 16자 이름으로 저장하고 임시 파일을 남기지 않는다", async () => {
    const { attachments } = store();
    const bytes = sourceBytes(PNG_HEAD);
    const result = imageResult(await attachments.prepare({ name: "a.png", bytes }));
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    expect(attachments.resolve(result.id)).toEqual({ path: join(dir, "2026-12", `${hash}.png`), mediaType: "image/png" });
    expect(await storedFiles()).toEqual([`${hash}.png`]);
  });

  it("이름 없는 같은 그림을 두 번 넣으면 파일은 하나, id는 둘이다", async () => {
    const { attachments } = store();
    const bytes = sourceBytes(PNG_HEAD);
    const first = imageResult(await attachments.prepare({ bytes }));
    const second = imageResult(await attachments.prepare({ name: "", bytes }));
    expect([first.name, second.name]).toEqual(["붙여넣은 그림", "붙여넣은 그림"]);
    expect(first.id).not.toBe(second.id);
    expect(attachments.resolve(first.id)).toEqual(attachments.resolve(second.id));
    expect(await storedFiles()).toHaveLength(1);
  });

  it("같은 그림의 파일이 이미 있으면 다시 쓰지 않는다", async () => {
    const { attachments } = store();
    const bytes = sourceBytes(PNG_HEAD);
    const first = imageResult(await attachments.prepare({ name: "a.png", bytes }));
    const path = attachments.resolve(first.id)?.path ?? "";
    await writeFile(path, "먼저 저장한 내용");
    const second = imageResult(await attachments.prepare({ name: "a.png", bytes }));
    expect(attachments.resolve(second.id)?.path).toBe(path);
    expect(await readFile(path, "utf8")).toBe("먼저 저장한 내용");
  });

  it("jpeg 원본은 품질 80 jpeg로 저장한다", async () => {
    const { attachments } = store();
    const result = imageResult(await attachments.prepare({ name: "a.jpg", bytes: sourceBytes(JPEG_HEAD) }));
    const image = attachments.resolve(result.id);
    expect(image?.mediaType).toBe("image/jpeg");
    expect(await readFile(image?.path ?? "", "utf8")).toBe("jpeg80:1000x800");
  });

  it("모르는 id는 resolve하지 않는다", () => {
    expect(store().attachments.resolve("없는-id")).toBeUndefined();
  });

  it("폴더를 만들 수 없으면 저장하지 못했다고 알린다", async () => {
    await mkdir(dir);
    await writeFile(join(dir, "2026-12"), "폴더 자리의 파일");
    const { attachments } = store();
    const result = await attachments.prepare({ name: "a.png", bytes: sourceBytes(PNG_HEAD) });
    expect(result).toEqual({ ok: false, name: "a.png", reason: "그림을 저장하지 못했어요" });
  });

  describe("thumbnail", () => {
    it("저장한 파일은 160px로 줄인 data URL을 돌려준다", async () => {
      const { attachments } = store({ width: 1000, height: 800 });
      const result = imageResult(await attachments.prepare({ name: "a.png", bytes: sourceBytes(PNG_HEAD) }));
      const path = attachments.resolve(result.id)?.path ?? "";
      expect(thumbText(await attachments.thumbnail(path))).toBe("png:160x128");
    });

    it("저장 폴더가 아직 없으면 undefined", async () => {
      expect(await store().attachments.thumbnail(join(dir, "2026-12", "a.png"))).toBeUndefined();
    });

    it("폴더 밖 경로·밖을 가리키는 링크·없는 파일은 undefined이고 디코드하지 않는다", async () => {
      await mkdir(dir);
      const outside = join(base, "x.png");
      await writeFile(outside, sourceBytes(PNG_HEAD));
      await symlink(outside, join(dir, "link.png"));
      const { attachments, decoded } = store();
      for (const path of ["/etc/x.png", outside, `${dir}/../x.png`, join(dir, "link.png"), join(dir, "none.png")]) {
        expect(await attachments.thumbnail(path)).toBeUndefined();
      }
      expect(decoded).toHaveLength(0);
    });

    it("읽지 못하는 파일은 undefined", async () => {
      await mkdir(dir);
      await writeFile(join(dir, "broken.png"), "깨짐");
      expect(await store({ unreadable: true }).attachments.thumbnail(join(dir, "broken.png"))).toBeUndefined();
    });
  });
});
