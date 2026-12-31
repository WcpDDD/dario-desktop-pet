import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyTemperature,
  getGrowthTier,
  GROWTH_TIERS,
  resolveBandaidStyle,
  resolveBlowoutDebrisSpecs,
} from '../../src/growthCatalog.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function register({ feature, scenario }) {
  feature('零膨胀双轨成长系统、段位适配炸肛（保留喷出/倒吸/防二次炸肛创可贴）与控制中心联动', () => {
    scenario('6 档成长目录完整覆盖肉色→工业胶布→镶钻核危创可贴、四幕炸肛台词与双轨温度分类', async ({ given, when, then }) => {
      let styles = [];
      let debrisLv5 = [];
      let debrisLv6 = [];

      await given('成长目录定义 Lv.1 至 Lv.6 共 6 个永久段位', () => {
        assert.equal(GROWTH_TIERS.length, 6);
      });

      await when('解析各段位创可贴材质、炸肛碎片与双轨温度状态', () => {
        styles = [1, 2, 3, 4, 5, 6].map((lv) => resolveBandaidStyle(lv));
        debrisLv5 = resolveBlowoutDebrisSpecs(5).map((d) => d[0]);
        debrisLv6 = resolveBlowoutDebrisSpecs(6).map((d) => d[0]);
      });

      await then('段位创可贴逐级升级、Lv.5/Lv.6 炸肛碎片各具标志性梗，且双轨温度分类准确', () => {
        assert.deepEqual(styles, ['flesh', 'flesh', 'duct', 'duct', 'hazard', 'hazard']);
        assert.ok(debrisLv5.includes('$200'), 'Lv.5 炸肛碎片必须包含 $200');
        assert.ok(debrisLv6.includes('403') && debrisLv6.includes('502!!'), 'Lv.6 炸肛碎片必须包含 403 与 502!!');

        for (const lv of [1, 2, 3, 4, 5, 6]) {
          const t = getGrowthTier(lv);
          assert.ok(t.blowoutQuips.charge && t.blowoutQuips.erupt && t.blowoutQuips.vacuum && t.blowoutQuips.aftermath);
          assert.ok(t.quip && t.frostQuip && t.rewarmQuip);
        }

        assert.equal(classifyTemperature(10).id, 'frost');
        assert.equal(classifyTemperature(30).id, 'frost');
        assert.equal(classifyTemperature(60).id, 'steady');
        assert.equal(classifyTemperature(75).id, 'hot');
        assert.equal(classifyTemperature(100).id, 'hot');
      });
    });

    scenario('过载炸肛保留原有「喷出真实任务球 → 戴森倒吸回肚 → 贴创可贴防二次炸肛」并叠加段位创可贴与装备联动', async ({ given, when, then }) => {
      let blowoutSrc = '';
      let visualsSrc = '';
      let rendererSrc = '';

      await given('读取 overloadBlowout.js、growthVisuals.js 与 petRenderer.js 源码', () => {
        blowoutSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'overloadBlowout.js'), 'utf8');
        visualsSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'growthVisuals.js'), 'utf8');
        rendererSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'petRenderer.js'), 'utf8');
      });

      await when('校验炸肛 4 幕核心机制与成长视觉回调链', () => {
        assert.ok(blowoutSrc.length > 0 && visualsSrc.length > 0);
      });

      await then('真实任务球喷出、倒吸、防二次炸肛创可贴逻辑 100% 保留，且墨镜/403光环变502/段位创可贴联动完整', () => {
        // 1. 保留真实任务球喷出与倒吸回肚
        assert.ok(blowoutSrc.includes('this.ejectedOrbs.push('), '必须保留真实运行中任务光球喷出逻辑');
        assert.ok(blowoutSrc.includes("o.state = 'sucking'") && blowoutSrc.includes('this.suckedCount += 1'), '必须保留戴森倒吸任务球回肚逻辑');
        // 2. 保留防二次炸肛冷却与事后创可贴（含投喂掀开/弹回）
        assert.ok(blowoutSrc.includes('this.cooldown = this.cooldownSec'), '必须保留防二次炸肛冷却机制');
        assert.ok(blowoutSrc.includes('this.showBandaid = this.bandaidEnabled'), '必须保留事后贴创可贴防二次炸肛');
        assert.ok(blowoutSrc.includes('triggerBandaidPeel(') && blowoutSrc.includes('snapBackBandaid('), '必须保留创可贴掀开与弹回物理');
        // 3. 新增段位创可贴三态贴图与四幕阶段联动回调
        assert.ok(blowoutSrc.includes('setGrowthLevel(') && blowoutSrc.includes("style === 'duct'") && blowoutSrc.includes("style === 'hazard'"));
        assert.ok(blowoutSrc.includes("this.onBlowoutPhase?.('charge'") && blowoutSrc.includes("this.onBlowoutPhase?.('erupt'") && blowoutSrc.includes("this.onBlowoutPhase?.('vacuum'") && blowoutSrc.includes("this.onBlowoutPhase?.('aftermath'"));
        assert.ok(blowoutSrc.includes('this.onBlowoutSurvived?.()'));
        // 4. 成长视觉：炸飞墨镜、403 光环翻 502、扯飞旧创可贴、事后复位
        assert.ok(visualsSrc.includes("this.haloErrorCode = '502'") && visualsSrc.includes('this.sunglassPopVy ='));
        assert.ok(visualsSrc.includes('this.blownTapeStrips.push(') && visualsSrc.includes('this.haloErrorCode = null'));
        // 5. Renderer 完整串联
        assert.ok(rendererSrc.includes('onBlowoutPhase: (phase, info) => this.growthVisuals.onBlowoutPhase(phase, info)'));
        assert.ok(rendererSrc.includes('this.blowout.setGrowthLevel('));
      });
    });

    scenario('零体型膨胀约束、成长系统与皮肤完全解耦（不默认切圣诞裙）且炸肛任务球贴图防崩溃', async ({ given, when, then }) => {
      let visualsSrc = '';
      let landmarksSrc = '';
      let skinSrc = '';
      let rendererSrc = '';
      let petAppSrc = '';

      await given('读取 growthVisuals.js、christmasOutfit.js、petRenderer.js、petApp.js 与 petLandmarks.js', () => {
        visualsSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'growthVisuals.js'), 'utf8');
        landmarksSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'petLandmarks.js'), 'utf8');
        skinSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'christmasOutfit.js'), 'utf8');
        rendererSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'petRenderer.js'), 'utf8');
        petAppSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'petApp.js'), 'utf8');
      });

      await when('审计皮肤解耦装饰器链、默认皮肤与炸肛任务球颜色字段防错', () => {
        assert.ok(visualsSrc.length > 0 && skinSrc.length > 0 && rendererSrc.length > 0);
      });

      await then('成长系统对任意皮肤生效、不再默认强制拉起圣诞皮肤，且炸肛测试光球提供合法 hex/code 绝不卡死', () => {
        assert.ok(!visualsSrc.includes('bellyBulge'), '成长视觉引擎严禁修改 bellyBulge 造成体型膨胀');
        assert.ok(skinSrc.includes("this.activeSkinId = 'default'"), 'DarioSkinManager 默认应为 default 皮肤而非硬编码 christmas');
        assert.ok(skinSrc.includes('setTextureDecorator(') && visualsSrc.includes('decorateTexture(skinId, baseTex)'), '成长 UV 必须通过装饰器对任意激活皮肤解耦叠加');
        assert.ok(rendererSrc.includes('this.skinManager.setTextureDecorator('), 'petRenderer 必须将成长装饰器挂载到 skinManager');
        assert.ok(rendererSrc.includes('rawV.hex || rawV.color'), 'getBellyOrbTexture 必须对 hex/color 做兜底防止 CanvasGradient 抛错卡死炸肛');
        assert.ok(petAppSrc.includes("code: ['CC', 'CX'") && petAppSrc.includes("hex: ['#ea580c'"), '炸肛试播任务球必须传合法 code/hex');
        assert.ok(landmarksSrc.includes('u: 0.788') && landmarksSrc.includes('ru: 0.022'), '眼镜 UV 窗口必须精准避开眼球');
        assert.ok(landmarksSrc.includes('this.glasses.leftLens') && landmarksSrc.includes('this.glasses.rightLens'));
      });
    });

    scenario('前后端成长事件流、HTTP /api/growth 接口与控制中心体检单全链路贯通', async ({ given, when, then }) => {
      let serverSrc = '';
      let libSrc = '';
      let petAppSrc = '';
      let dashHtml = '';
      let dashJs = '';

      await given('读取 Rust 服务端与桌宠/控制中心前端接入点', () => {
        serverSrc = fs.readFileSync(path.join(REPO_ROOT, 'src-tauri', 'src', 'server.rs'), 'utf8');
        libSrc = fs.readFileSync(path.join(REPO_ROOT, 'src-tauri', 'src', 'lib.rs'), 'utf8');
        petAppSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'petApp.js'), 'utf8');
        dashHtml = fs.readFileSync(path.join(REPO_ROOT, 'dashboard.html'), 'utf8');
        dashJs = fs.readFileSync(path.join(REPO_ROOT, 'src', 'dashboard.js'), 'utf8');
      });

      await when('检查全部命令注册、事件监听与控制中心面板元素', () => {
        assert.ok(serverSrc && libSrc && petAppSrc && dashHtml && dashJs);
      });

      await then('HTTP 接口、5 个 Tauri 命令、实时事件与控制中心预览/炸肛试播按钮全部就位', () => {
        assert.ok(serverSrc.includes('"/api/growth"'));
        for (const cmd of [
          'get_growth_state',
          'set_growth_config',
          'trigger_growth_action',
          'record_growth_blowout',
          'trigger_growth_effect',
        ]) {
          assert.ok(libSrc.includes(cmd), `lib.rs 缺少命令注册: ${cmd}`);
        }
        assert.ok(petAppSrc.includes("listen('pet-growth-changed'"));
        assert.ok(petAppSrc.includes("listen('pet-trigger-growth-effect'"));
        assert.ok(petAppSrc.includes("invoke('record_growth_blowout')"));
        assert.ok(dashHtml.includes('id="panel-growth"') && dashHtml.includes('id="btn-g-blowout"'));
        assert.ok(dashJs.includes('function renderGrowth(') && dashJs.includes("invoke('get_growth_state')"));
      });
    });
  });
}
