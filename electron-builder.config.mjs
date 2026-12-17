// GUI 앱(.app) 패키징 설정. 제품 이름은 package.json의 productName 하나에서 읽는다.
import { readFileSync } from "node:fs";

const { productName } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

export default {
  productName,
  appId: `kr.personal.${productName.toLowerCase().replace(/[^a-z0-9]/g, "")}`,
  directories: { output: "release" },
  files: ["out/**", "package.json", "node_modules/**"],
  // SDK 실행 파일은 asar 안에서 실행할 수 없으므로 밖에 둔다.
  asarUnpack: ["node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/**"],
  // 개인용이라 서명하지 않고 폴더(.app)만 만든다.
  mac: { target: "dir", identity: null },
};
