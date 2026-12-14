/** 코드 포인트 단위로 앞에서 max자만 남긴다. UTF-16 slice와 달리 이모지를 반으로 자르지 않는다. */
export function sliceChars(text: string, max: number): string {
  const characters = [...text];
  return characters.length > max ? characters.slice(0, max).join("") : text;
}

/** 코드 포인트 단위 글자 수. */
export function charCount(text: string): number {
  return [...text].length;
}

/** 반올림한 정수에 부호를 붙인다. 음수는 U+2212 기호, 0은 부호 없이. */
export function signed(value: number): string {
  const rounded = Math.round(value);
  if (rounded === 0) {
    return "0";
  }
  return rounded > 0 ? `+${rounded}` : `−${Math.abs(rounded)}`;
}
