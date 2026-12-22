/** 그림을 png 바이트로 바꾼다. main의 코덱이 gif·webp를 읽지 못해 화면에서 바꾼다(gif는 첫 프레임) */
export type ConvertToPng = (file: Blob) => Promise<Uint8Array>;

export const convertToPng: ConvertToPng = async (file) => {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
  bitmap.close();
  const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (png === null) throw new Error("png로 바꾸지 못했다");
  return new Uint8Array(await png.arrayBuffer());
};
