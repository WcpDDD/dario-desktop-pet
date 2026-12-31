import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeFeederPlacement,
  FeedQueueDirector,
  findAgentProfile,
  normalizeFeederConfig,
  pickAgentQuip,
  resolveFeederForTask,
} from '../../src/feederAlign.js';
import { sceneFor } from '../../src/taskScenes.js';
import { claudeQuips, voices } from '../../src/claudeQuips.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function register({ feature, scenario }) {
  feature('投喂角色归一化锚点对齐、镜像与安全降级 (Frontend Contract)', () => {
    scenario('任意桌宠缩放倍率 (50% / 92% / 145%) 下，发力锚点均精准锁死达里奥嘴部与星芒中心', async ({ given, when, then }) => {
      let config;
      await given('一个自定义单图投喂配置（非正方形 640x480 贴图）', () => {
        config = normalizeFeederConfig({
          preset: 'custom',
          mode: 'ram',
          facing: 'left',
          align: {
            scaleRatio: 0.85,
            logoScaleRatio: 0.82,
            mouthPushAnchor: [0.16, 0.48],
            logoPushAnchor: [0.18, 0.62],
          },
        });
      });

      const scales = [0.5, 0.92, 1.45];
      await when('分别在不同缩放下计算塞嘴与塞屁股位置', () => {
        for (const s of scales) {
          const bounds = { x: 80 * s, y: 60 * s, width: 220 * s, height: 260 * s };
          const mouth = { x: 185 * s, y: 120 * s };
          const logo = { x: 192 * s, y: 245 * s };

          const mouthPlace = computeFeederPlacement({
            port: mouth,
            bounds,
            spriteNaturalW: 640,
            spriteNaturalH: 480,
            align: config.align,
            portKind: 'mouth',
            flipX: config.flipX,
          });
          assert.ok(Math.abs(mouthPlace.anchorScreenX - mouth.x) < 1e-6);
          assert.ok(Math.abs(mouthPlace.anchorScreenY - mouth.y) < 1e-6);
          assert.ok(Math.abs(mouthPlace.height - bounds.height * 0.85) < 1e-6);
          assert.ok(Math.abs(mouthPlace.width / mouthPlace.height - 640 / 480) < 1e-6);

          const logoPlace = computeFeederPlacement({
            port: logo,
            bounds,
            spriteNaturalW: 640,
            spriteNaturalH: 480,
            align: config.align,
            portKind: 'logo',
            flipX: config.flipX,
          });
          assert.ok(Math.abs(logoPlace.anchorScreenX - logo.x) < 1e-6);
          assert.ok(Math.abs(logoPlace.anchorScreenY - logo.y) < 1e-6);
        }
      });

      await then('所有缩放倍率与入口均实现亚像素级零偏移对齐', () => {
        assert.equal(scales.length, 3);
      });
    });

    scenario('原图朝右 (facing="right") 时自动水平镜像，并同步对称翻转锚点与头部避让盒', async ({ given, when, then }) => {
      let cfg;
      let place;
      const mouth = { x: 200, y: 140 };
      const bounds = { x: 90, y: 70, width: 220, height: 260 };

      await given('一张默认朝右的原图，发力点在右侧 0.86、头部在右侧 [0.6, 0.05, 0.3, 0.3]', () => {
        cfg = normalizeFeederConfig({
          preset: 'custom',
          mode: 'ram',
          facing: 'right',
          align: {
            mouthPushAnchor: [0.86, 0.5],
            headBox: [0.6, 0.05, 0.3, 0.3],
          },
        });
      });

      await when('计算摆放坐标', () => {
        place = computeFeederPlacement({
          port: mouth,
          bounds,
          spriteNaturalW: 500,
          spriteNaturalH: 500,
          align: cfg.align,
          portKind: 'mouth',
          flipX: cfg.flipX,
        });
      });

      await then('渲染 scaleX 为负（水平翻转）、镜像后的发力点仍严格锁定 mouth 且角色位于达里奥右侧', () => {
        assert.equal(cfg.flipX, true);
        assert.ok(place.scaleX < 0);
        assert.ok(Math.abs(place.anchorScreenX - mouth.x) < 1e-6);
        assert.ok(place.cx > mouth.x, '镜像后角色中心应在达里奥嘴部右侧，不压脸');
        // headBox 镜像后 x 应落在角色左半边区间 [0.1, 0.4]
        const relHeadX = (place.headRect.x - (place.cx - place.width * 0.5)) / place.width;
        assert.ok(Math.abs(relHeadX - 0.1) < 1e-6);
      });
    });

    scenario('别名解析、自定义贴图缺失自动降级为 none、以及专属骚话读取', async ({ given, when, then }) => {
      const profiles = [
        {
          id: 'dsh',
          aliases: ['deepseek', 'deepseek-harness'],
          feeder: { preset: 'dafeiyu', mode: 'sprite4' },
          quips: {},
        },
        {
          id: 'codex',
          aliases: ['codex-cli', 'chatgpt'],
          feeder: { preset: 'dafeilong', mode: 'sprite4' },
          quips: {},
        },
        {
          id: 'workbuddy',
          aliases: ['codebuddy'],
          feeder: { preset: 'none' },
          quips: { start: ['WB 专属开单吐槽'], complete: ['WB 专属完成吐槽'] },
        },
        {
          id: 'broken-agent',
          aliases: [],
          feeder: { preset: 'custom', mode: 'ram', sprites: { singleUrl: null } },
          quips: {},
        },
      ];
      let dshRes;
      let codexRes;
      let brokenRes;
      let wbProfile;

      await given('包含内置预设、别名的契约列表与一个缺失贴图的自定义 Agent', () => {
        assert.equal(profiles.length, 4);
      });
      await when('分别解析 deepseek / chatgpt 别名任务、broken-agent 任务和 workbuddy 骚话', () => {
        dshRes = resolveFeederForTask({ agent: 'deepseek' }, profiles);
        codexRes = resolveFeederForTask({ agent: 'chatgpt' }, profiles);
        brokenRes = resolveFeederForTask({ agent: 'broken-agent' }, profiles);
        wbProfile = findAgentProfile('codebuddy', profiles);
      });
      await then('别名正确命中 dafeiyu / dafeilong，缺失贴图静默降级为 none，WorkBuddy 契约骚话正常提取', () => {
        assert.equal(dshRes.preset, 'dafeiyu');
        assert.equal(codexRes.preset, 'dafeilong');
        assert.equal(brokenRes.preset, 'none');
        assert.equal(pickAgentQuip(wbProfile, 'start'), 'WB 专属开单吐槽');
        assert.equal(pickAgentQuip(wbProfile, 'complete'), 'WB 专属完成吐槽');
      });
    });

    scenario('Codex 默认投喂角色已绑定 V2 甩尾抽击大肥龙且 4 帧精灵素材完整', async ({ given, when, then }) => {
      const spriteDir = path.join(REPO_ROOT, 'public', 'sprites');
      let v2Sizes = [];
      let fallbackCodex;
      await given('桌宠 public/sprites 目录与浏览器兜底解析器', () => {
        assert.ok(fs.existsSync(spriteDir));
      });
      await when('检查 dafeilong_v2_f1..f4.png 资源与 codex/codex-cli/chatgpt 默认解析结果', () => {
        v2Sizes = [1, 2, 3, 4].map((i) => {
          const p = path.join(spriteDir, `dafeilong_v2_f${i}.png`);
          assert.ok(fs.existsSync(p), `缺少 V2 大肥龙精灵：${p}`);
          return fs.statSync(p).size;
        });
        fallbackCodex = ['codex', 'codex-cli', 'chatgpt'].map((id) => resolveFeederForTask({ agent: id }, []));
      });
      await then('4 帧 V2 精灵均非空、旧跪姿残余已清理，且 Codex 家族全部默认命中 dafeilong', () => {
        assert.ok(v2Sizes.every((sz) => sz > 10_000));
        assert.equal(fs.existsSync(path.join(spriteDir, 'dafeilong_kneel_f1.png')), false);
        assert.ok(fallbackCodex.every((r) => r.preset === 'dafeilong'));
      });
    });

    scenario('内置预设「按钮龙 (button-dragon)」可分配给任意 Agent 且 4 张贴图完整', async ({ given, when, then }) => {
      const webps = ['dragonFeed.webp', 'dragonKneel.webp', 'resetDragon.webp', 'resetDragonRun.webp'];
      let cursorResolved;
      let codexOverrideResolved;
      await given('按钮龙 4 张 WebP 精灵表与分配了 button-dragon 预设的 Agent 契约', () => {
        for (const f of webps) {
          const p = path.join(REPO_ROOT, 'src', f);
          assert.ok(fs.existsSync(p), `缺少按钮龙精灵表：${p}`);
          assert.ok(fs.statSync(p).size > 50_000);
        }
      });
      await when('解析切到 button-dragon 的 Cursor 与 Codex 任务', () => {
        const profiles = [
          { id: 'cursor', aliases: [], feeder: { preset: 'button-dragon' }, quips: {} },
          { id: 'codex', aliases: ['codex-cli'], feeder: { preset: 'button-dragon' }, quips: {} },
        ];
        cursorResolved = resolveFeederForTask({ agent: 'cursor' }, profiles);
        codexOverrideResolved = resolveFeederForTask({ agent: 'codex-cli' }, profiles);
      });
      await then('任意 Agent 切换为 button-dragon 均被统一契约正确识别', () => {
        assert.equal(cursorResolved.preset, 'button-dragon');
        assert.equal(codexOverrideResolved.preset, 'button-dragon');
      });
    });

    scenario('子代理点名 (rollCall) 模块独立解耦且支持资源完整校验', async ({ given, when, then }) => {
      const files = ['rollCall.js', 'rollCall.css', 'inspector.svg', 'resetKey.js'];
      await given('已脱离养成体系独立封装的 rollCall 源码与素材', () => {
        for (const f of files) {
          const p = path.join(REPO_ROOT, 'src', f);
          assert.ok(fs.existsSync(p), `缺少子代理点名文件：${p}`);
        }
      });
      let rollCallSrc = '';
      await when('检查 rollCall.js 模块依赖边界', () => {
        rollCallSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'rollCall.js'), 'utf8');
      });
      await then('rollCall.js 不依赖 growth.js，复用 6 档 claudeQuips 语料，且导出 helpers 与 rollCallCast', () => {
        assert.equal(rollCallSrc.includes('./growth.js'), false);
        assert.ok(rollCallSrc.includes('export function helpers'));
        assert.ok(rollCallSrc.includes('export function rollCallCast'));
      });
    });

    scenario('5 场景动态语境骚话库 (taskScenes + claudeQuips) 覆盖封号、限额、降智追问、子代理团队与深夜加班', async ({ given, when, then }) => {
      const noon = new Date('2026-12-31T14:00:00+08:00').getTime();
      const midnight = new Date('2026-12-31T23:30:00+08:00').getTime();
      let scHold;
      let scLimit;
      let scRetry;
      let scTeam;
      let scNight;
      let teamLines;

      await given('6 档达里奥动态骚话语料库与标准蛇形命名 endReason', () => {
        assert.equal(voices.length, 6);
      });

      await when('分别对封号、限额、同会话追问、Codex+Claude 并发带子代理、深夜跑单调用 sceneFor 与 claudeQuips', () => {
        scHold = sceneFor({ running: [], completed: [{ endReason: 'account_hold', completedAt: noon - 2000 }] }, 5, noon);
        scLimit = sceneFor({ running: [], completed: [{ endReason: 'rate_limit', completedAt: noon - 2000 }] }, 5, noon);
        scRetry = sceneFor({ running: [{ agent: 'claude-code', followup: true }], completed: [] }, 5, noon);
        const comboRunning = [
          { agent: 'claude-code', children: [{ id: 'c1', done: false }] },
          { agent: 'codex', children: [] },
        ];
        scTeam = sceneFor({ running: comboRunning, completed: [] }, 5, noon);
        teamLines = claudeQuips(scTeam, comboRunning, 5, 0);
        scNight = sceneFor({ running: [{ agent: 'claude-code', children: [] }], completed: [] }, 5, midnight);
      });

      await then('5 种语境精准判定且组合联动台词正常产出', () => {
        assert.equal(scHold.hold, true);
        assert.equal(scLimit.key, 'limit');
        assert.equal(scRetry.key, 'retry');
        assert.equal(scTeam.key, 'team');
        assert.equal(scNight.key, 'overtime');
        assert.ok(teamLines.some((l) => l.text.includes('Codex 写，Claude 审')));
        assert.ok(teamLines.some((l) => l.text.includes('子代理')));
      });
    });
  });

  feature('多访客统一排队调度器 (FeedQueueDirector)', () => {
    scenario('并发多访客严格按序轮流上场，且任务提前结束时优雅撤单、不误触发过载', async ({ given, when, then }) => {
      let busy = false;
      let blowout = false;
      const started = [];
      const cancelled = [];
      let director;

      await given('一个空闲的 FeedQueueDirector', () => {
        director = new FeedQueueDirector({
          isBusy: () => busy,
          isBlowoutActive: () => blowout,
          startJob: (job) => {
            busy = true;
            started.push(job.task.id);
          },
          cancelActiveIfTaskId: (id) => {
            busy = false;
            cancelled.push(id);
          },
        });
      });

      const t1 = { id: 't1', agent: 'dsh' };
      const t2 = { id: 't2', agent: 'cursor' };
      const t3 = { id: 't3', agent: 'workbuddy' };

      await when('同时涌入 3 个访客任务，随后 t2 在排队中被提前结束，再完成 t1', () => {
        director.enqueue(t1, 'mouth', { preset: 'dafeiyu' });
        director.enqueue(t2, 'logo', { preset: 'custom' });
        director.enqueue(t3, 'mouth', { preset: 'custom' });

        // t1 正在演，t2/t3 排队中；served() 应过滤掉全部 3 个尚未咽下的在途任务
        assert.deepEqual(started, ['t1']);
        assert.equal(director.served([t1, t2, t3]).length, 0);

        // t2 在排队期间提前完成退出 running
        director.syncRunning([t1, t3]);

        // t1 咽下后进入 served，随后 t1 退场触发下一个排队的 t3
        director.markSwallowed('t1');
        assert.deepEqual(director.served([t1, t3]).map((t) => t.id), ['t1']);
        busy = false;
        director.onVisitorIdle();
      });

      await then('t2 被静默撤出队列未出场，t3 在 t1 退场后顺利接棒，若 t3 运行中被撤也会触发 cancel', () => {
        assert.deepEqual(started, ['t1', 't3']);
        assert.deepEqual(cancelled, []);

        // 模拟 t3 还在演时任务被强制结束
        director.syncRunning([t1]);
        assert.deepEqual(cancelled, ['t3']);
        assert.equal(director.active, false);
      });
    });
  });
}
