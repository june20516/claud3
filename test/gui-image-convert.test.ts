// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { convertToPng, fitWithin } from "../src/gui/renderer/input/imageConvert.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("fitWithin", () => {
  it("긴 변이 상한을 넘으면 비율을 지켜 줄이고, 작으면 그대로 둔다", () => {
    expect(fitWithin(4000, 3000, 1568)).toEqual({ width: 1568, height: 1176 });
    expect(fitWithin(3000, 4000, 1568)).toEqual({ width: 1176, height: 1568 });
    expect(fitWithin(1000, 800, 1568)).toEqual({ width: 1000, height: 800 });
    expect(fitWithin(10000, 1, 1568)).toEqual({ width: 1568, height: 1 });
  });
});

describe("convertToPng", () => {
  it("큰 그림은 긴 변 1568로 줄여 그린다", async () => {
    const bitmap = { width: 4000, height: 3000, close: vi.fn() };
    vi.stubGlobal("createImageBitmap", vi.fn(async () => bitmap));
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as unknown as null);
    const sizes: number[][] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, done) {
      sizes.push([this.width, this.height]);
      const png = new Blob();
      Object.defineProperty(png, "arrayBuffer", { value: async () => new Uint8Array([7]).buffer });
      done(png);
    });
    expect(await convertToPng(new Blob())).toEqual(new Uint8Array([7]));
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 1568, 1176);
    expect(sizes).toEqual([[1568, 1176]]);
    expect(bitmap.close).toHaveBeenCalled();
  });

  it("2d 문맥을 얻지 못하면 던지고 그림은 닫는다", async () => {
    const bitmap = { width: 10, height: 10, close: vi.fn() };
    vi.stubGlobal("createImageBitmap", vi.fn(async () => bitmap));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    await expect(convertToPng(new Blob())).rejects.toThrow();
    expect(bitmap.close).toHaveBeenCalled();
  });
});
