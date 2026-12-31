import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const tauriDir = path.join(root, 'src-tauri');

export function register({ feature, scenario }) {
  feature('统一 Agent 契约、三层覆写、Hook 升级与核心后端回归 (Rust)', () => {
    scenario('全量 Rust 契约与核心模块单测通过（含三层合并、资源安全、4 大 Agent 无损升级、队列/皮肤/太鼓）', async ({ given, when, then }) => {
      let result;
      await given('Rust 后端代码已就绪且隔离环境变量锁生效', () => {
        assert.ok(tauriDir);
      });
      await when('执行 cargo test 运行全量后端测试套件', () => {
        result = spawnSync('cargo', ['test', '--', '--nocapture'], {
          cwd: tauriDir,
          encoding: 'utf8',
        });
      });
      await then('所有后端契约与回归测试全部通过且退出码为 0', () => {
        assert.equal(
          result.status,
          0,
          `cargo test 失败:\n${result.stdout}\n${result.stderr}`
        );
        const out = `${result.stdout}\n${result.stderr}`;
        for (const expectedTest of [
          'agent_contract::tests::bdd_three_layer_merge_and_asset_security ... ok',
          'plugins::tests::codex_cursor_workbuddy_claude_upgrade_and_preserve_external_hooks ... ok',
          'plugins::tests::all_builtin_and_custom_plugins_install_idempotent_and_uninstall_cleanly ... ok',
          'queue::tests::subagents_attach_to_parent_and_terminal_done_wins ... ok',
          'queue::tests::out_of_order_end_never_consumes_another_thread ... ok',
          'skins::tests::discovers_custom_skin_and_blocks_traversal ... ok',
          'taiko::tests::discovers_tja_and_standalone_audio_and_blocks_traversal ... ok',
          'growth::tests::bdd_growth_duration_floor_diminishing_and_permanent_levels ... ok',
        ]) {
          assert.ok(out.includes(expectedTest), `缺少必过用例: ${expectedTest}`);
        }
      });
    });
  });
}
