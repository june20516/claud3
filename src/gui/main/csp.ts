/** 화면에 거는 CSP. renderer/index.html의 meta와 같은 값이어야 한다(test/gui-boundary.test.ts가 확인) */
export const CONTENT_SECURITY_POLICY = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'";
