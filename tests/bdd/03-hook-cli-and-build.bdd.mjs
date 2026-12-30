import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
      await when('执行 npm run build 构建前端产物', () => {
        res = spawnSync('npm', ['run', 'build'], {
          cwd: root,
          encoding: 'utf8',
        });
      });
      await then('构建成功并输出 index.html 与 dashboard.html 产物', () => {
        assert.equal(res.status, 0, `vite build 失败:\n${res.stdout}\n${res.stderr}`);
        assert.ok(res.stdout.includes('dist/dashboard.html'));
        assert.ok(res.stdout.includes('dist/index.html'));
      });
    });
  });
}
