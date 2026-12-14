/**
 * 构建后补丁：让 Pi SDK 进入「打包模式」。
 *
 * SDK 的扩展加载器有两条路（pi-coding-agent/dist/core/extensions/loader.js:21）：
 *
 *   usesEmbeddedModules = isBunBinary || isNodeSeaBinary || isBundledNode
 *     true  → jiti-static-loader + virtual-modules：扩展用内置模块表解析
 *             typebox / @earendil-works/*，不需要任何 node_modules
 *     false → jiti-loader + aliases：走 require.resolve 的文件系统解析，
 *             要求 bundle 旁边有完整的 node_modules
 *
 * `isBundledNode` 读的是编译期常量 `PI_BUNDLED_NODE`。bun build 不支持
 * `--define`（`bun build --help` 里没有这个 flag），所以这里在产物里把那个
 * 判断直接写死成 true。
 *
 * 不改这一行的后果：pi-agent-server 是 esbuild/bun 打成的单文件，旁边没有
 * node_modules，任何用户扩展都会加载失败——
 *
 *   Failed to load extension: Cannot find module 'typebox'
 *   Failed to load extension: Cannot find package '@earendil-works/pi-agent-core'
 *
 * 注意 needle 依赖 SDK 的写法。SDK 升级后如果这里匹配不到，脚本会以非零退出，
 * 让构建失败而不是悄悄产出一个坏 bundle。
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const NEEDLE = 'typeof PI_BUNDLED_NODE !== "undefined" && PI_BUNDLED_NODE';
const target = fileURLToPath(new URL('../dist/index.js', import.meta.url));

const source = readFileSync(target, 'utf8');
const count = source.split(NEEDLE).length - 1;

if (count === 0) {
  console.error('[patch-bundled-node] 找不到 PI_BUNDLED_NODE 判断，SDK 可能改了写法。');
  console.error('[patch-bundled-node] 请检查 pi-coding-agent 的 config.js / extensions/loader.js。');
  process.exit(1);
}

writeFileSync(target, source.split(NEEDLE).join('true'), 'utf8');
console.log(`[patch-bundled-node] 已把 ${count} 处 PI_BUNDLED_NODE 判断写死为 true`);
