#!/usr/bin/env node
/**
 * 端到端全插件联调测试脚本：
 * 即使本机未安装某些 Agent 二进制（如 Claude Code / Windsurf / OpenCode），
 * 也通过真实协议载荷 + 编译后的原生 `dario-hook` 二进制，完整验证 6 大主流 Agent 的：
 * 1. stdin / argv JSON 协议解析
 * 2. --json-ack stdout 洁净度 & exit code 0（确保绝不阻塞 IDE）
 * 3. macOS 聚焦指纹采集（iTerm2 / tmux / Cursor workspace / Windsurf / Ghostty）
 * 4. Start → Running → End → Completed 全链路事件流 + 离线快速降级
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const exeName = process.platform === 'win32' ? 'dario-hook.exe' : 'dario-hook';
const hookBinCandidates = [
  path.join(root, 'src-tauri/target/release', exeName),
  path.join(root, 'src-tauri/target/debug', exeName),
].filter(existsSync).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
const hookBin = hookBinCandidates.find((p) => existsSync(p));
assert.ok(hookBin, `未找到已编译的 ${exeName} 二进制，请先执行 cargo build --bins`);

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
      'TERM_PROGRAM',
      'ITERM_SESSION_ID',
      'TMUX',
      'TMUX_PANE',
      'KITTY_WINDOW_ID',
      'WEZTERM_PANE',
      'WT_SESSION',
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
    name: 'WorkBuddy (UserPromptSubmit -> Stop, macOS/Windows Git Bash compatible)',
    start: () =>
      runHook(['--agent', 'workbuddy', '--event', 'start'], {
        stdin: JSON.stringify({
          session_id: 'wb-sess-009',
          cwd: '/Users/dev/q4-report',
          prompt: '帮我整理 Q4 业务复盘周报并输出 PPT 大纲',
          hook_event_name: 'UserPromptSubmit',
        }),
        env: { __CFBundleIdentifier: 'com.tencent.workbuddy.mac' },
      }),
    end: () =>
      runHook(['--agent', 'workbuddy', '--event', 'end'], {
        stdin: JSON.stringify({
          session_id: 'wb-sess-009',
          cwd: '/Users/dev/q4-report',
          hook_event_name: 'Stop',
        }),
        env: { __CFBundleIdentifier: 'com.tencent.workbuddy.mac' },
      }),
    assertStart: (ev) => {
      assert.equal(ev.agent, 'workbuddy');
      assert.equal(ev.sessionId, 'wb-sess-009');
      assert.equal(ev.focusTarget.appName, 'WorkBuddy');
      assert.equal(ev.focusTarget.bundleId, 'com.tencent.workbuddy.mac');
      assert.equal(ev.focusTarget.workspace, '/Users/dev/q4-report');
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
  {
    name: 'Claude Code inside Windows Terminal (WT_SESSION fingerprint)',
    start: () =>
      runHook(['--agent', 'claude-code', '--event', 'start'], {
        stdin: JSON.stringify({
          session_id: 'cc-wt-win-01',
          cwd: 'C:\\Users\\dev\\win-project',
          prompt: '验证 Windows Terminal 标签页聚焦',
        }),
        env: { WT_SESSION: 'f4b8c320-1122-4455-99aa-wt001' },
      }),
    end: () =>
      runHook(['--agent', 'claude-code', '--event', 'end'], {
        stdin: JSON.stringify({ session_id: 'cc-wt-win-01', cwd: 'C:\\Users\\dev\\win-project' }),
        env: { WT_SESSION: 'f4b8c320-1122-4455-99aa-wt001' },
      }),
    assertStart: (ev) => {
      assert.equal(ev.agent, 'claude-code');
      assert.equal(ev.sessionId, 'cc-wt-win-01');
      assert.equal(ev.focusTarget.appName, 'Windows Terminal');
      assert.equal(ev.focusTarget.wtSession, 'f4b8c320-1122-4455-99aa-wt001');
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

const t0 = Date.now();
const offlineRes = await runHook(['--agent', 'cursor', '--event', 'start', '--json-ack'], {
  stdin: JSON.stringify({ conversation_id: 'offline-test' }),
  targetPort: 49999,
});
const elapsed = Date.now() - t0;
assert.deepEqual(JSON.parse(offlineRes.stdout.trim()), {});
assert.ok(elapsed < 500, `离线降级耗时过长: ${elapsed}ms`);
console.log(`✓ PASS: 桌宠未启动时静默降级 (${elapsed}ms, exit 0, valid {})`);

// ============================================================================
// 子代理协议 & 异常结束事件专项验证（Claude Code / Codex / Cursor / WorkBuddy）
// ============================================================================

// 1) Cursor subagentStart (必须输出 {"permission":"allow"}) + subagentStop + stop.status="aborted"
{
  const before = received.length;
  const rStart = await runHook(['--agent', 'cursor', '--event', 'childstart', '--json-ack'], {
    stdin: JSON.stringify({
      hook_event_name: 'subagentStart',
      conversation_id: 'cur-parent-1',
      generation_id: 'gen-99',
      subagent_type: 'explore',
    }),
  });
  assert.deepEqual(
    JSON.parse(rStart.stdout.trim()),
    { permission: 'allow' },
    'Cursor subagentStart 必须应答 {"permission":"allow"} 否则会阻塞子代理启动！'
  );
  const rStop = await runHook(['--agent', 'cursor', '--event', 'childend', '--json-ack'], {
    stdin: JSON.stringify({
      hook_event_name: 'subagentStop',
      conversation_id: 'cur-parent-1',
      generation_id: 'gen-99',
      subagent_type: 'explore',
    }),
  });
  assert.deepEqual(JSON.parse(rStop.stdout.trim()), {});
  const rAborted = await runHook(['--agent', 'cursor', '--event', 'end', '--json-ack'], {
    stdin: JSON.stringify({
      hook_event_name: 'stop',
      conversation_id: 'cur-parent-1',
      status: 'aborted',
    }),
  });
  assert.deepEqual(JSON.parse(rAborted.stdout.trim()), {});
  assert.equal(received.length, before + 3);
  assert.equal(received[before].event, 'childstart');
  assert.equal(received[before].sessionId, 'cur-parent-1');
  assert.equal(received[before].childId, 'explore#gen-99');
  assert.equal(received[before + 1].event, 'childend');
  assert.equal(received[before + 1].childId, 'explore#gen-99');
  assert.equal(received[before + 2].event, 'interrupt');
  console.log('✓ PASS: Cursor subagentStart ({"permission":"allow"}) / subagentStop / stop.aborted');
}

// 2) Claude Code SubagentStart / SubagentStop + 子代理普通 Stop 保护 + StopFailure (rate_limit)
{
  const before = received.length;
  await runHook(['--agent', 'claude-code', '--event', 'childstart'], {
    stdin: JSON.stringify({
      hook_event_name: 'SubagentStart',
      session_id: 'cc-parent-2',
      agent_id: 'cc-sub-a',
      agent_type: 'Explore',
      turn_id: 'turn-1',
    }),
  });
  // 普通 Stop 带 agent_id 不得误结束主会话（应静默丢弃不上报）
  await runHook(['--agent', 'claude-code', '--event', 'end'], {
    stdin: JSON.stringify({
      hook_event_name: 'Stop',
      session_id: 'cc-parent-2',
      agent_id: 'cc-sub-a',
    }),
  });
  await runHook(['--agent', 'claude-code', '--event', 'childend'], {
    stdin: JSON.stringify({
      hook_event_name: 'SubagentStop',
      session_id: 'cc-parent-2',
      agent_id: 'cc-sub-a',
      agent_type: 'Explore',
      turn_id: 'turn-1',
    }),
  });
  await runHook(['--agent', 'claude-code', '--event', 'failure'], {
    stdin: JSON.stringify({
      hook_event_name: 'StopFailure',
      session_id: 'cc-parent-2',
      error: 'rate_limit',
    }),
  });
  assert.equal(received.length, before + 3);
  assert.equal(received[before].event, 'childstart');
  assert.equal(received[before].childId, 'cc-sub-a');
  assert.equal(received[before + 1].event, 'childend');
  assert.equal(received[before + 2].event, 'ratelimit');
  console.log('✓ PASS: Claude Code SubagentStart/Stop + 子代理 Stop 保护 + StopFailure(rate_limit)');
}

// 3) Codex SubagentStart / SubagentStop (stdout {}) + Interrupt + CODEX_INTERNAL_ORIGINATOR_OVERRIDE
{
  const before = received.length;
  await runHook(['--agent', 'codex', '--event', 'childstart'], {
    stdin: JSON.stringify({
      hook_event_name: 'SubagentStart',
      session_id: 'cdx-parent-3',
      agent_id: 'cdx-sub-1',
      agent_type: 'worker',
    }),
  });
  const rEnd = await runHook(['--agent', 'codex', '--event', 'childend'], {
    stdin: JSON.stringify({
      hook_event_name: 'SubagentStop',
      session_id: 'cdx-parent-3',
      agent_id: 'cdx-sub-1',
      agent_type: 'worker',
    }),
  });
  assert.deepEqual(JSON.parse(rEnd.stdout.trim()), {}, 'Codex SubagentStop 应输出 {}');
  await runHook(['--agent', 'codex', '--event', 'interrupt'], {
    stdin: JSON.stringify({
      hook_event_name: 'Interrupt',
      session_id: 'cdx-parent-3',
    }),
    env: { CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'Codex Desktop' },
  });
  assert.equal(received.length, before + 3);
  assert.equal(received[before].event, 'childstart');
  assert.equal(received[before + 1].event, 'childend');
  assert.equal(received[before + 2].event, 'interrupt');
  assert.equal(received[before + 2].focusTarget.bundleId, 'com.openai.codex');
  console.log('✓ PASS: Codex SubagentStart/Stop + Interrupt + Codex Desktop 识别');
}

// 4) WorkBuddy SubagentStart / SubagentStop + 子代理普通 Stop 保护
{
  const before = received.length;
  await runHook(['--agent', 'workbuddy', '--event', 'childstart'], {
    stdin: JSON.stringify({
      hook_event_name: 'SubagentStart',
      session_id: 'wb-parent-4',
      agent_id: 'wb-sub-1',
      agent_type: 'code-reviewer',
    }),
  });
  await runHook(['--agent', 'workbuddy', '--event', 'end'], {
    stdin: JSON.stringify({
      hook_event_name: 'Stop',
      session_id: 'wb-parent-4',
      agent_id: 'wb-sub-1',
    }),
  });
  await runHook(['--agent', 'workbuddy', '--event', 'childend'], {
    stdin: JSON.stringify({
      hook_event_name: 'SubagentStop',
      session_id: 'wb-parent-4',
      agent_id: 'wb-sub-1',
      agent_type: 'code-reviewer',
    }),
  });
  assert.equal(received.length, before + 2);
  assert.equal(received[before].event, 'childstart');
  assert.equal(received[before].sessionId, 'wb-parent-4');
  assert.equal(received[before].childId, 'wb-sub-1');
  assert.equal(received[before + 1].event, 'childend');
  console.log('✓ PASS: WorkBuddy SubagentStart/Stop + 子代理 Stop 保护');
}

// 5) Gemini CLI BeforeTool (必须输出 {"decision":"allow"}) / AfterTool 子代理工具拦截
{
  const before = received.length;
  const rStart = await runHook(['--agent', 'gemini-cli', '--event', 'childstart', '--json-ack'], {
    stdin: JSON.stringify({
      session_id: 'gm-parent-5',
      tool_call_id: 'call-inv-1',
      tool_name: 'codebase_investigator',
    }),
  });
  assert.deepEqual(
    JSON.parse(rStart.stdout.trim()),
    { decision: 'allow' },
    'Gemini CLI BeforeTool 必须输出 {"decision":"allow"}'
  );
  const rEnd = await runHook(['--agent', 'gemini-cli', '--event', 'childend', '--json-ack'], {
    stdin: JSON.stringify({
      session_id: 'gm-parent-5',
      tool_call_id: 'call-inv-1',
      tool_name: 'codebase_investigator',
    }),
  });
  assert.deepEqual(JSON.parse(rEnd.stdout.trim()), {});
  assert.equal(received.length, before + 2);
  assert.equal(received[before].event, 'childstart');
  assert.equal(received[before].sessionId, 'gm-parent-5');
  assert.equal(received[before].childId, 'call-inv-1');
  assert.equal(received[before + 1].event, 'childend');
  console.log('✓ PASS: Gemini CLI BeforeTool/AfterTool 子代理工具拦截 + decision:allow');
}

// 6) OpenCode parentID 路由 childstart / childend
{
  const before = received.length;
  await runHook([
    '--agent', 'opencode', '--event', 'childstart',
    '--session', 'oc-parent-6', '--child-id', 'oc-child-1', '--title', 'explore-worker',
  ]);
  await runHook([
    '--agent', 'opencode', '--event', 'childend',
    '--session', 'oc-parent-6', '--child-id', 'oc-child-1',
  ]);
  assert.equal(received.length, before + 2);
  assert.equal(received[before].event, 'childstart');
  assert.equal(received[before].sessionId, 'oc-parent-6');
  assert.equal(received[before].childId, 'oc-child-1');
  assert.equal(received[before + 1].event, 'childend');
  console.log('✓ PASS: OpenCode parentID 子代理 childstart/childend 上报');
}

// 7) Antigravity 同库只读 SQLite 识别子代理 (parent_conversation_id & conversation_parents) + Stop terminationReason
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dario-agy-db-'));
  const dbFile = path.join(tmpDir, 'conversation_summaries.db');
  let dbReady = false;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(dbFile);
    db.exec(`
      CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, parent_conversation_id TEXT, agent_name TEXT);
      CREATE TABLE conversation_parents (conversation_id TEXT PRIMARY KEY, parent_id TEXT NOT NULL) WITHOUT ROWID;
      INSERT INTO conversation_summaries VALUES ('agy-parent-7', '主任务标题', '', '');
      INSERT INTO conversation_summaries VALUES ('agy-sub-1', '调研子代理', 'agy-parent-7', 'Researcher');
      INSERT INTO conversation_parents VALUES ('agy-sub-2', 'agy-parent-7');
    `);
    db.close();
    dbReady = true;
  } catch {
    for (const pyBin of ['python3', 'python']) {
      const py = spawnSync(pyBin, [
        '-c',
        `import sqlite3, sys
c = sqlite3.connect(sys.argv[1])
c.execute("CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, parent_conversation_id TEXT, agent_name TEXT)")
c.execute("CREATE TABLE conversation_parents (conversation_id TEXT PRIMARY KEY, parent_id TEXT NOT NULL) WITHOUT ROWID")
c.execute("INSERT INTO conversation_summaries VALUES ('agy-parent-7', '主任务标题', '', '')")
c.execute("INSERT INTO conversation_summaries VALUES ('agy-sub-1', '调研子代理', 'agy-parent-7', 'Researcher')")
c.execute("INSERT INTO conversation_parents VALUES ('agy-sub-2', 'agy-parent-7')")
c.commit(); c.close()`,
        dbFile,
      ]);
      if (py.status === 0) {
        dbReady = true;
        break;
      }
    }
  }
  assert.ok(dbReady, '需要 node:sqlite 或 python3/python 以验证 Antigravity SQLite 子代理识别');
  {
    const before = received.length;
    await runHook(['--agent', 'antigravity', '--event', 'start', '--json-ack'], {
      stdin: JSON.stringify({ conversationId: 'agy-sub-1', lastUserInput: 'search docs' }),
      env: { DARIO_AGY_DB_PATH: dbFile },
    });
    await runHook(['--agent', 'antigravity', '--event', 'end', '--json-ack'], {
      stdin: JSON.stringify({ conversationId: 'agy-sub-1', terminationReason: 'NO_TOOL_CALL' }),
      env: { DARIO_AGY_DB_PATH: dbFile },
    });
    await runHook(['--agent', 'antigravity', '--event', 'start', '--json-ack'], {
      stdin: JSON.stringify({ conversationId: 'agy-sub-2' }),
      env: { DARIO_AGY_DB_PATH: dbFile },
    });
    // 主会话等待子代理时触发的 Stop (fullyIdle=false) 必须被忽略，绝不提前结束主任务！
    const rWait = await runHook(['--agent', 'antigravity', '--event', 'end', '--json-ack'], {
      stdin: JSON.stringify({ conversationId: 'agy-parent-7', terminationReason: 'NO_TOOL_CALL', fullyIdle: false }),
      env: { DARIO_AGY_DB_PATH: dbFile },
    });
    assert.deepEqual(JSON.parse(rWait.stdout.trim()), {});
    await runHook(['--agent', 'antigravity', '--event', 'end', '--json-ack'], {
      stdin: JSON.stringify({ conversationId: 'agy-parent-7', terminationReason: 'USER_CANCELED', fullyIdle: false }),
      env: { DARIO_AGY_DB_PATH: dbFile },
    });
    assert.equal(received.length, before + 4);
    assert.equal(received[before].event, 'childstart');
    assert.equal(received[before].sessionId, 'agy-parent-7');
    assert.equal(received[before].childId, 'agy-sub-1');
    assert.equal(received[before].title, 'Researcher');
    assert.equal(received[before + 1].event, 'childend');
    assert.equal(received[before + 2].event, 'childstart');
    assert.equal(received[before + 2].sessionId, 'agy-parent-7');
    assert.equal(received[before + 2].childId, 'agy-sub-2');
    assert.equal(received[before + 3].event, 'interrupt');
    assert.equal(received[before + 3].sessionId, 'agy-parent-7');
    console.log('✓ PASS: Antigravity 同库只读 SQLite 识别子代理 (summaries + parents) + USER_CANCELED 中断');
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

server.close();
console.log('\n🎉 全部主流 Agent 插件协议 + 子代理/异常事件 + 离线降级测试 100% 通过！');
