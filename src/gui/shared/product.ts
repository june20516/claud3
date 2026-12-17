/** 제품 이름. Electron 타입을 import하지 않도록 `getName`만 가진 객체를 받는다(main은 `app`을 넘김) */
export function productName(app: { getName(): string }): string {
  return app.getName();
}
