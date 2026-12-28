#!/usr/bin/env node
/**
 * 端到端全插件联调测试脚本：
 * 即使本机未安装某些 Agent 二进制（如 Claude Code / Windsurf / OpenCode），
 * 也通过真实协议载荷 + 编译后的原生 `dario-hook` 二进制，完整验证 7 大主流 Agent 的：
 * 1. stdin / argv JSON 协议解析
 * 2. --json-ack stdout 洁净度 & exit code 0（确保绝不阻塞 IDE）
 * 3. macOS 聚焦指纹采集（iTerm2 / tmux / Cursor workspace / Windsurf / Ghostty）
 * 4. Start → Running → End → Completed 全链路事件流 + 离线快速降级
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const hookBinCandidates = [
  path.join(root, 'src-tauri/target/release/dario-hook'),
  path.join(root, 'src-tauri/target/debug/dario-hook'),
];
const hookBin = hookBinCandidates.find((p) => existsSync(p));
assert.ok(hookBin, '未找到已编译的 dario-hook 二进制，请先执行 cargo build --bins');

const received = [];
const server = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/api/hook') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push(JSON.parse(body));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    return;
  }
  res.writeHead(404);
  res.end();
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

function runHook(args, { stdin = '', env = {}, targetPort = port } = {}) {
  return new Promise((resolve, reject) => {
    // 清理测试宿主环境残留的终端/IDE 环境变量，保证跨宿主可重复断言
    const cleanEnv = { ...process.env };
    for (const k of [
      '__CFBundleIdentifier',
      'CODEX_INTERNAL_ORIGINATOR_OVERRIDE',
      'ANTIGRAVITY_LS_ADDRESS',
      'ANTIGRAVITY_CSRF_TOKEN',
      'TERM_PROGRAM',
      'ITERM_SESSION_ID',
      'TMUX',
      'TMUX_PANE',
      'KITTY_WINDOW_ID',
      'WEZTERM_PANE',
      'SSH_TTY',
      'GPG_TTY',
    ]) {
      delete cleanEnv[k];
    }
    const child = spawn(hookBin, [...args, '--port', String(targetPort)], {
      env: { ...cleanEnv, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    child.on('error', reject);
    child.on('close', (status) => {
      try {
        assert.equal(status, 0, `dario-hook 必须恒定退出 0，实际: ${status}, stderr=${stderr}`);
        resolve({ status, stdout, stderr });
      } catch (err) {
        reject(err);
      }
    });
    if (stdin) child.stdin.write(stdin);
    child.stdin.end();
  });
}

const scenarios = [
  {
    name: 'Antigravity (PreInvocation --json-ack -> Stop, camelCase protojson)',
    start: async () => {
      const r = await runHook(['--agent', 'antigravity', '--event', 'start', '--json-ack'], {
        stdin: JSON.stringify({
          conversationId: 'agy-conv-5fb2',
          workspacePaths: ['/Users/dev/dario-desktop-pet'],
          lastUserInput: '帮我把桌宠改成全屏置顶',
          invocationNum: 0,
          hookEventName: 'PreInvocation',
        }),
      });
      assert.deepEqual(JSON.parse(r.stdout.trim()), {}, 'Antigravity --json-ack 必须输出合法 {}');
    },
    end: async () => {
      const r = await runHook(['--agent', 'antigravity', '--event', 'end', '--json-ack'], {
        stdin: JSON.stringify({
          conversationId: 'agy-conv-5fb2',
          workspacePaths: ['/Users/dev/dario-desktop-pet'],
          terminationReason: 'NO_TOOL_CALL',
          hookEventName: 'Stop',
        }),
      });
      assert.deepEqual(JSON.parse(r.stdout.trim()), {});
    },
    assertStart: (ev) => {
      assert.equal(ev.agent, 'antigravity');
      assert.equal(ev.sessionId, 'agy-conv-5fb2');
      assert.equal(ev.title, '帮我把桌宠改成全屏置顶');
      assert.equal(ev.focusTarget.appName, 'Antigravity');
      assert.equal(ev.focusTarget.workspace, '/Users/dev/dario-desktop-pet');
      assert.equal(ev.pid, null);
    },
  },
  {
    name: 'Claude Code (UserPromptSubmit -> Stop, iTerm2 + tmux)',
    start: () =>
      runHook(['--agent', 'claude-code', '--event', 'start'], {
        stdin: JSON.stringify({
          session_id: 'cc-sess-001',
          cwd: '/Users/dev/payments-api',
          prompt: '重构支付回调幂等校验',
          hook_event_name: 'UserPromptSubmit',
        }),
        env: { TERM_PROGRAM: 'iTerm.app', ITERM_SESSION_ID: 'w0t1p0:GUID-CC-1', TMUX_PANE: '%3' },
      }),
    end: () =>
      runHook(['--agent', 'claude-code', '--event', 'end'], {
        stdin: JSON.stringify({ session_id: 'cc-sess-001', cwd: '/Users/dev/payments-api', hook_event_name: 'Stop' }),
      }),
    assertStart: (ev) => {
      assert.equal(ev.agent, 'claude-code');
      assert.equal(ev.event, 'start');
      assert.equal(ev.sessionId, 'cc-sess-001');
      assert.equal(ev.title, '重构支付回调幂等校验');
      assert.equal(ev.focusTarget.itermSessionId, 'w0t1p0:GUID-CC-1');
      assert.equal(ev.focusTarget.tmuxPane, '%3');
    },
  },
  {
    name: 'Cursor (beforeSubmitPrompt --json-ack -> stop, even with foreign __CFBundleIdentifier)',
    start: async () => {
      const r = await runHook(['--agent', 'cursor', '--event', 'start', '--json-ack'], {
        stdin: JSON.stringify({
          conversation_id: 'cur-conv-88',
          workspace_roots: ['/Users/dev/web-dashboard'],
          prompt: '修复暗黑模式按钮对比度',
        }),
        env: { __CFBundleIdentifier: 'com.apple.Terminal' },
      });
      assert.deepEqual(JSON.parse(r.stdout.trim()), {}, 'Cursor --json-ack 必须输出合法 {}');
    },
    end: async () => {
      const r = await runHook(['--agent', 'cursor', '--event', 'end', '--json-ack'], {
        stdin: JSON.stringify({ conversation_id: 'cur-conv-88', workspace_roots: ['/Users/dev/web-dashboard'] }),
      });
      assert.deepEqual(JSON.parse(r.stdout.trim()), {});
    },
    assertStart: (ev) => {
      assert.equal(ev.agent, 'cursor');
      assert.equal(ev.sessionId, 'cur-conv-88');
      assert.equal(ev.focusTarget.appName, 'Cursor');
      assert.equal(ev.focusTarget.workspace, '/Users/dev/web-dashboard');
    },
  },
  {
    name: 'Claude Code inside Cursor integrated terminal (TERM_PROGRAM=vscode + Cursor BundleID)',
    start: () =>
      runHook(['--agent', 'claude-code', '--event', 'start'], {
        stdin: JSON.stringify({
          session_id: 'cc-in-cursor-009',
          cwd: '/Users/dev/my-app',
          prompt: '排查 React 渲染闪烁',
        }),
        env: {
          TERM_PROGRAM: 'vscode',
          __CFBundleIdentifier: 'com.todesktop.230313mzl4w4u92',
        },
      }),
    end: () =>
      runHook(['--agent', 'claude-code', '--event', 'end'], {
        stdin: JSON.stringify({ session_id: 'cc-in-cursor-009', cwd: '/Users/dev/my-app' }),
      }),
    assertStart: (ev) => {
      assert.equal(ev.agent, 'claude-code');
      assert.equal(ev.focusTarget.appName, 'Cursor');
      assert.equal(ev.focusTarget.bundleId, 'com.todesktop.230313mzl4w4u92');
    },
  },
  {
    name: 'Codex Desktop App (hooks.json UserPromptSubmit -> Stop + com.openai.codex)',
    start: () =>
      runHook(['--agent', 'codex', '--event', 'start'], {
        stdin: JSON.stringify({
          session_id: '0195c1e0-77aa-7f10-8a11-codexdesktop',
          cwd: '/Users/dev/codex-app-proj',
          prompt: '优化桌面端线程跳转',
          hook_event_name: 'UserPromptSubmit',
        }),
        env: { __CFBundleIdentifier: 'com.openai.codex' },
      }),
    end: () =>
      runHook(['--agent', 'codex', '--event', 'end'], {
        stdin: JSON.stringify({
          session_id: '0195c1e0-77aa-7f10-8a11-codexdesktop',
          cwd: '/Users/dev/codex-app-proj',
          last_assistant_message: '已完成桌面端线程跳转优化',
          hook_event_name: 'Stop',
        }),
        env: { __CFBundleIdentifier: 'com.openai.codex' },
      }),
    assertStart: (ev) => {
      assert.equal(ev.agent, 'codex');
      assert.equal(ev.sessionId, '0195c1e0-77aa-7f10-8a11-codexdesktop');
      assert.equal(ev.title, '优化桌面端线程跳转');
      assert.equal(ev.focusTarget.appName, 'Codex');
      assert.equal(ev.focusTarget.bundleId, 'com.openai.codex');
    },
  },
  {
    name: 'Codex CLI (argv JSON notify payload + Ghostty)',
    start: () =>
      runHook(['--agent', 'codex', '--event', 'start', '--session', 'codex-thr-9', '--cwd', '/Users/dev/rust-core', '--title', '补齐单测'], {
        env: { TERM_PROGRAM: 'ghostty' },
      }),
    end: () =>
      runHook([
        '--agent',
        'codex',
        '--event',
        'end',
        JSON.stringify({
          type: 'agent-turn-complete',
          'thread-id': 'codex-thr-9',
          cwd: '/Users/dev/rust-core',
          'last-assistant-message': '已完成全部 18 个单元测试',
        }),
      ]),
    assertStart: (ev) => {
      assert.equal(ev.agent, 'codex');
      assert.equal(ev.sessionId, 'codex-thr-9');
      assert.equal(ev.focusTarget.appName, 'Ghostty');
    },
  },
  {
    name: 'Gemini CLI (BeforeAgent --json-ack -> AfterAgent)',
    start: async () => {
      const r = await runHook(['--agent', 'gemini-cli', '--event', 'start', '--json-ack'], {
        stdin: JSON.stringify({ session_id: 'gm-42', cwd: '/Users/dev/ai-lab', prompt: '分析日志异常' }),
      });
      assert.deepEqual(JSON.parse(r.stdout.trim()), {});
    },
    end: async () => {
      const r = await runHook(['--agent', 'gemini-cli', '--event', 'end', '--json-ack'], {
        stdin: JSON.stringify({ session_id: 'gm-42', cwd: '/Users/dev/ai-lab' }),
      });
      assert.deepEqual(JSON.parse(r.stdout.trim()), {});
    },
    assertStart: (ev) => {
      assert.equal(ev.agent, 'gemini-cli');
      assert.equal(ev.sessionId, 'gm-42');
    },
  },
  {
    name: 'Windsurf Cascade (pre_user_prompt -> post_cascade_response)',
    start: () =>
      runHook(['--agent', 'windsurf', '--event', 'start'], {
        stdin: JSON.stringify({ trajectory_id: 'ws-traj-7', cwd: '/Users/dev/mobile-app', user_prompt: '优化首页首屏渲染' }),
      }),
    end: () =>
      runHook(['--agent', 'windsurf', '--event', 'end'], {
        stdin: JSON.stringify({ trajectory_id: 'ws-traj-7', cwd: '/Users/dev/mobile-app' }),
      }),
    assertStart: (ev) => {
      assert.equal(ev.agent, 'windsurf');
      assert.equal(ev.sessionId, 'ws-traj-7');
      assert.equal(ev.focusTarget.appName, 'Windsurf');
    },
  },
  {
    name: 'OpenCode (session.status busy -> session.idle CLI args)',
    start: () =>
      runHook(['--agent', 'opencode', '--event', 'start', '--session', 'oc-101', '--cwd', '/Users/dev/cli-kit', '--title', '重构命令解析']),
    end: () =>
      runHook(['--agent', 'opencode', '--event', 'end', '--session', 'oc-101', '--cwd', '/Users/dev/cli-kit']),
    assertStart: (ev) => {
      assert.equal(ev.agent, 'opencode');
      assert.equal(ev.sessionId, 'oc-101');
      assert.equal(ev.title, '重构命令解析');
    },
  },
];

for (const sc of scenarios) {
  const before = received.length;
  await sc.start();
  await sc.end();
  assert.equal(received.length, before + 2, `${sc.name} 应上报 start 和 end 共 2 条事件`);
  sc.assertStart(received[before]);
  assert.equal(received[before + 1].event, 'end');
  console.log(`✓ PASS: ${sc.name}`);
}

for (const agent of ['claude-code', 'codex', 'codex-cli']) {
  const payload = {
    agent_id: 'helper', session_id: 'parent', agent_type: 'reviewer',
    turn_id: 'turn', thread_id: 'unrelated', last_assistant_message: 'private',
    cwd: '/private/child', transcript_path: '/private/transcript',
  };
  const before = received.length;
  for (const [kind, name] of [['childstart', 'SubagentStart'], ['childend', 'SubagentStop']]) {
    const result = await runHook(['--agent', agent, '--event', kind], {
      stdin: JSON.stringify({ ...payload, hook_event_name: name }),
    });
    const ev = received.at(-1);
    assert.equal(ev.event, kind);
    assert.equal(ev.sessionId, 'parent');
    assert.equal(ev.childId, 'helper');
    assert.equal(ev.title, 'reviewer');
    assert.equal(ev.turnId, 'turn');
    assert.equal(ev.focusTarget, undefined);
    assert.ok(!JSON.stringify(ev).includes('private'));
    if (agent !== 'claude-code' && kind === 'childend') assert.deepEqual(JSON.parse(result.stdout), {});
  }
  await runHook(['--agent', agent, '--event', 'end'], {
    stdin: JSON.stringify({ ...payload, hook_event_name: 'Stop' }),
  });
  await runHook(['--agent', agent, '--event', 'childstart'], {
    stdin: JSON.stringify({ session_id: 'parent' }),
  });
  assert.equal(received.length, before + 2);
  console.log(`✓ PASS: ${agent} 子代理识别、缺失字段和普通 Stop 隔离`);
}

for (const agent of ['codex', 'codex-cli', 'claude-code']) {
  await runHook(['--agent', agent, '--event', 'end'], {
    stdin: JSON.stringify({ session_id: 'interrupt', hook_event_name: 'Interrupt' }),
  });
  assert.equal(received.at(-1).event, 'interrupt');
}

for (const [error, kind] of [
  ['rate_limit', 'ratelimit'], ['account_on_hold', 'accounthold'],
  ['authentication_failed', 'failure'], ['server_error', 'failure'],
]) {
  await runHook(['--agent', 'claude-code', '--event', 'failure'], {
    stdin: JSON.stringify({
      session_id: 'failed-turn', hook_event_name: 'StopFailure', error,
      error_details: 'private details', last_assistant_message: 'private API error',
    }),
  });
  const ev = received.at(-1);
  assert.equal(ev.event, kind);
  assert.equal(ev.sessionId, 'failed-turn');
  assert.equal(ev.title, null);
  assert.ok(!JSON.stringify(ev).includes('private'));
}
console.log('✓ PASS: 中断与 Claude Code 限额、账号暂停及其他 API 失败隔离');

// 外部 ChatGPT 客户端只需主动上报一对事件，不需要终端会话或 Codex 的线程字段。
for (const event of ['start', 'end']) {
  const before = received.length;
  await runHook(['--agent', 'chatgpt', '--event', event, '--session', 'gpt-1']);
  assert.equal(received.length, before + 1);
  const ev = received.at(-1);
  assert.equal(ev.agent, 'chatgpt');
  assert.equal(ev.sessionId, 'gpt-1');
  assert.equal(ev.event, event);
}
console.log('✓ PASS: ChatGPT 显式上报同一会话的开始与结束');

const t0 = Date.now();
const offlineRes = await runHook(['--agent', 'cursor', '--event', 'start', '--json-ack'], {
  stdin: JSON.stringify({ conversation_id: 'offline-test' }),
  targetPort: 49999,
});
const elapsed = Date.now() - t0;
assert.deepEqual(JSON.parse(offlineRes.stdout.trim()), {});
assert.ok(elapsed < 500, `离线降级耗时过长: ${elapsed}ms`);
console.log(`✓ PASS: 桌宠未启动时静默降级 (${elapsed}ms, exit 0, valid {})`);

server.close();
console.log('\n🎉 全部 7 大主流 Agent 插件协议 + 内置终端识别 + 离线降级测试 100% 通过！');
