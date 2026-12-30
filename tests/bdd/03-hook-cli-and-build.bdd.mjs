import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');

export function register({ feature, scenario }) {
  feature('dario-hook 全 Agent 协议、子代理与前端生产构建 (E2E)', () => {
    scenario('全主流 Agent Hook 协议、Cursor permission:allow、子代理保护、StopFailure 与离线降级全部通过', async ({ given, when, then }) => {
      let res;
      await given('已编译的原生 dario-hook 二进制', () => {
        assert.ok(root);
      });
      await when('执行 scripts/test-all-agents.mjs 端到端联调套件', () => {
        res = spawnSync(process.execPath, ['scripts/test-all-agents.mjs'], {
          cwd: root,
          encoding: 'utf8',
        });
      });
      await then('16 项协议与子代理/异常结束端到端测试 100% 通过', () => {
        assert.equal(res.status, 0, `test-all-agents 失败:\n${res.stdout}\n${res.stderr}`);
        assert.ok(res.stdout.includes('Cursor subagentStart ({"permission":"allow"})'));
        assert.ok(res.stdout.includes('Claude Code SubagentStart/Stop'));
        assert.ok(res.stdout.includes('Codex SubagentStart/Stop'));
        assert.ok(res.stdout.includes('WorkBuddy SubagentStart/Stop'));
      });
    });

    scenario('前端 Vite 生产包编译无报错', async ({ when, then }) => {
      let res;
      await when('执行 Vite 生产构建前端产物', () => {
        const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
        res = spawnSync(process.execPath, [viteBin, 'build'], {
          cwd: root,
          encoding: 'utf8',
        });
      });
      await then('构建成功并输出 index.html 与 dashboard.html 产物', () => {
        assert.equal(res.status, 0, `vite build 失败:\n${res.stdout}\n${res.stderr}`);
        const cleanOut = String(res.stdout || '')
          .replace(/\x1b\[[0-9;]*m/g, '')
          .replaceAll('\\', '/');
        assert.ok(
          cleanOut.includes('dist/dashboard.html') || existsSync(path.join(root, 'dist/dashboard.html')),
          `未检测到 dist/dashboard.html 输出:\n${cleanOut}`
        );
        assert.ok(
          cleanOut.includes('dist/index.html') || existsSync(path.join(root, 'dist/index.html')),
          `未检测到 dist/index.html 输出:\n${cleanOut}`
        );
      });
    });
  });
}
