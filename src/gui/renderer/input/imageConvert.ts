import { ATTACHMENT_MAX_EDGE } from "../../shared/ipc.js";

/** 긴 변이 maxEdge를 넘으면 비율을 지켜 줄인 크기 */
export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };
  const scaled = (length: number) => Math.max(1, Math.round((length * maxEdge) / longest));
  return { width: scaled(width), height: scaled(height) };
}

/** 그림을 png 바이트로 바꾼다. main의 코덱이 gif·webp를 읽지 못해 화면에서 바꾼다(gif는 첫 프레임). 원래 크기로 풀면 png가 원본 상한을 넘을 수 있어 여기서 줄인다 */
export type ConvertToPng = (file: Blob) => Promise<Uint8Array>;

export const convertToPng: ConvertToPng = async (file) => {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  try {
    const { width, height } = fitWithin(bitmap.width, bitmap.height, ATTACHMENT_MAX_EDGE);
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("그림을 그릴 canvas를 얻지 못했다");
    context.drawImage(bitmap, 0, 0, width, height);
  } finally {
    bitmap.close();
  }
  const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (png === null) throw new Error("png로 바꾸지 못했다");
  return new Uint8Array(await png.arrayBuffer());
};
