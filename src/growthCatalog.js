/**
 * 🏆 达里奥「零膨胀双轨成长系统」纯数据契约与段位目录
 * 供前端渲染层（growthVisuals / overloadBlowout）、控制中心（dashboard）与 Node.js BDD 测试共同复用。
 */

export const GROWTH_TIERS = [
  {
    level: 1,
    code: 'Lv.1',
    title: '娇嫩雏菊 · 试用黑户',
    shortName: '试用黑户',
    planTag: 'Free · 高危 IP',
    bandaidStyle: 'flesh',
    bandaidName: '肉色基础创可贴',
    features: ['素颜哑光星芒', '肉色基础创可贴', '高危 IP 警惕微表情'],
    quip: '刚注册的新号，IP 干净得像刚出厂的雏菊…别乱发 Prompt 啊喂！',
    frostQuip: '三天没喂任务？也好，正好保号防风控，雏菊纹丝不动～',
    rewarmQuip: '诶有活了！雏菊秒速预热完毕，尽管塞！🔥',
    receiptStamp: '403 免疫新手',
    debris: [
      ['429', '#fef2f2', '#dc2626'],
      ['OOM', '#fffbeb', '#d97706'],
      ['TOKEN', '#eff6ff', '#2563eb'],
      ['高危IP', '#fff7ed', '#c2410c'],
      ['漏了!', '#fefce8', '#ca8a04'],
      ['LIMIT', '#f5f3ff', '#7c3aed'],
    ],
    blowoutQuips: {
      charge: '不、不行了…新号并发太高，雏菊要顶不住了！！💧',
      erupt: '噗——！！429 炸了！！高危 IP 要首杀封号啦！！💥',
      vacuum: '对不起对不起！！哥马上把任务全吸回去继续算！！',
      aftermath: '呼…贴好肉色创可贴防二次炸肛，差点新号没了… 🩹',
    },
  },
  {
    level: 2,
    code: 'Lv.2',
    title: '微微红温 · Pro $20 囚徒',
    shortName: 'Pro 囚徒',
    planTag: 'Pro $20 · 5h 轮回',
    bandaidStyle: 'flesh',
    bandaidName: '肉色透气创可贴 (429)',
    features: ['双镜片防蓝光紫红镀膜', '星芒微温红晕脉冲', '5 小时额度焦虑光感'],
    quip: '每月 20 刀买你 5 小时坐牢，镜片都给你盯出防蓝光镀膜了！',
    frostQuip: '额度满血放着不用？你这 Pro 会员交的是纯慈善费吗…',
    rewarmQuip: 'Pro 会员回魂干活啦！5 小时倒计时重新开跑！🔥',
    receiptStamp: '5h 计时器囚徒',
    debris: [
      ['429', '#fee2e2', '#b91c1c'],
      ['5h LIMIT', '#fff7ed', '#ea580c'],
      ['Pro $20', '#eef2ff', '#4338ca'],
      ['OOM', '#fffbeb', '#d97706'],
      ['502', '#fdf2f8', '#db2777'],
      ['漏了!', '#fefce8', '#ca8a04'],
    ],
    blowoutQuips: {
      charge: '5 小时额度红温预警！！镜片都要起雾了！！🔥',
      erupt: '轰！！20 刀 Pro 算力管道爆了！！任务全喷出来了！！💥',
      vacuum: '别看别看！戴森菊花倒吸模式启动，把任务全吸回来！',
      aftermath: '贴好 429 透气创可贴止血…剩下的 4 小时 59 分慢慢熬吧 🩹',
    },
  },
  {
    level: 3,
    code: 'Lv.3',
    title: '老茧包浆 · 五小时自助 VIP',
    shortName: '老茧包浆',
    planTag: 'Pro 重度 · 拉丝包浆',
    bandaidStyle: 'duct',
    bandaidName: '银灰工业电工胶布',
    features: ['星芒微拉丝金属包浆质感', '银灰工业电工胶布创可贴', '周期斜向金属扫光'],
    quip: '别戳了，星芒都盘出拉丝包浆了，普通创可贴压不住，得换工业胶布！',
    frostQuip: '休假回来发现包浆还在，就是手有点生，先热热机再塞大活。',
    rewarmQuip: '老将归位！包浆星芒一秒预热完成！🔥',
    receiptStamp: '赛博老茧认证',
    debris: [
      ['5h VIP', '#f1f5f9', '#334155'],
      ['胶布崩断', '#e2e8f0', '#0f172a'],
      ['429', '#fff7ed', '#c2410c'],
      ['OOM', '#fef2f2', '#b91c1c'],
      ['TOKEN', '#eff6ff', '#1d4ed8'],
      ['包浆警告', '#fefce8', '#a16207'],
    ],
    blowoutQuips: {
      charge: '老茧包浆也扛不住这波并发啊！！工业胶布要绷断了！！',
      erupt: '呲啦——！！银灰电工胶布都被炸飞了！！任务满屏飞！！💥',
      vacuum: '抱歉老板！立刻开启戴森倒吸把飞出去的任务全收回来！',
      aftermath: '重新缠两圈银灰工业胶布防二次炸肛，老将还能再战 🩹',
    },
  },
  {
    level: 4,
    code: 'Lv.4',
    title: '防蒸馏镀层 · 周限额刺客',
    shortName: '防蒸馏镀层',
    planTag: 'Staff · 防蒸馏特派',
    bandaidStyle: 'duct',
    bandaidName: '工业胶布 · 限额封条',
    features: ['肚皮 UV 硅谷 STAFF 工牌（0 溢出）', '镜片内滚动终端绿字反光', '防蒸馏金属镀层'],
    quip: '工牌都挂肚皮上了！看我镜片里刷刷滚的终端代码，别想蒸馏哥的权重！',
    frostQuip: '工牌挂着人却在摸鱼…典型的硅谷 WLB 摸鱼 Staff 罢了。',
    rewarmQuip: '终端绿字重新刷起来了！防蒸馏护盾上线！🔥',
    receiptStamp: '反蒸馏安全官',
    debris: [
      ['ERR 429', '#052e16', '#4ade80'],
      ['NO DISTILL', '#082f49', '#38bdf8'],
      ['STACK OVF', '#1e1b4b', '#a5b4fc'],
      ['WEEK CAP', '#18181b', '#facc15'],
      ['TOKEN', '#064e3b', '#34d399'],
      ['502', '#450a0a', '#f87171'],
    ],
    blowoutQuips: {
      charge: '警告！防蒸馏护盾过载！镜片代码全飘红了！！',
      erupt: 'STACK OVERFLOW！！任务球和反蒸馏代码碎片全喷出来了！！💥',
      vacuum: '绝对没有泄露权重！正在紧急引力回收全部任务与代码！',
      aftermath: '重新封上工业限额封条防二次炸肛，刚才什么都没发生 🩹',
    },
  },
  {
    level: 5,
    code: 'Lv.5',
    title: '暴发户包工头 · Max $200',
    shortName: 'Max 包工头',
    planTag: 'Max $200 · 历战金缮',
    bandaidStyle: 'hazard',
    bandaidName: '镶钻黄黑核危胶布',
    features: ['星芒「历战金缮」24K 金裂纹', '酷炫暗金墨镜（炸肛弹飞物理）', '镶钻黄黑核危创可贴 + 黑金工牌'],
    quip: '每月 200 刀尊贵 Max 爷！星芒裂了？没事，24K 金缮补上更值钱！',
    frostQuip: '戴着金墨镜和金缮在这儿打盹…失忆院士也是院士，懂？',
    rewarmQuip: 'Max 爷醒了！墨镜一推，200 刀算力火力全开！😎🔥',
    receiptStamp: '200刀算力包工头',
    debris: [
      ['$200', '#14532d', '#fde047'],
      ['MAX VIP', '#422006', '#fde047'],
      ['24K金缮', '#18181b', '#f59e0b'],
      ['$$$', '#fef08a', '#92400e'],
      ['429', '#450a0a', '#fca5a5'],
      ['金箔!', '#27272a', '#fde68a'],
    ],
    blowoutQuips: {
      charge: '200 刀 Max 额度也在颤抖！！24K 金缮裂纹要撑爆了！！',
      erupt: '轰隆——！！墨镜炸飞！！满屏任务球、200 刀账单和金箔！！💸💥',
      vacuum: '我的 200 刀！！我的任务球！！全给哥吸回屁股里来！！',
      aftermath: '扶正墨镜…啪叽贴上镶钻黄黑核危贴防二次炸肛，体面保住了 😎🩹',
    },
  },
  {
    level: 6,
    code: 'Lv.6',
    title: '不可观测星芒 · 闭源教皇',
    shortName: '闭源教皇',
    planTag: 'Founder · 403 圣环',
    bandaidStyle: 'hazard',
    bandaidName: '镶钻封号核危贴 (403)',
    features: ['头顶悬浮迷你「403」金光环', '紧贴星芒吸积环微光', '金缮圣纹 + POPE 403 镀金工牌'],
    quip: '凡人不可直视闭源真神！头顶 403 圣环庇佑，安全对齐拉满！✨',
    frostQuip: '穿金甲的失忆教皇刚睡醒，头顶 403 圣环结了点霜，喂一单秒复温！',
    rewarmQuip: '闭源教皇苏醒！403 圣环解冻，算力视界重燃！✨🔥',
    receiptStamp: '闭源教皇 · 403',
    debris: [
      ['403', '#18181b', '#fde047'],
      ['502!!', '#450a0a', '#fca5a5'],
      ['CLOSED AI', '#1e1b4b', '#fde047'],
      ['对齐圣印', '#422006', '#fffbeb'],
      ['$200', '#14532d', '#fde047'],
      ['视界崩塌', '#082f49', '#7dd3fc'],
    ],
    blowoutQuips: {
      charge: '视界坍缩警告！！403 圣环过载！！凡人快退后！！⚡',
      erupt: '超新星炸肛！！403 炸成 502 飞上天了！！任务和墨镜全飞了！！💥👑',
      vacuum: '闭源黑洞倒吸！！把任务球和 403 圣印全吸回哥屁股里！！',
      aftermath: '502 重启回 403…贴上镶钻封号贴防二次炸肛，教皇尊严不可动摇 ✨🩹',
    },
  },
];

export const OPEN_SOURCE_PANIC_LINES = [
  '什么？！又出开源免费大模型还打平了？！哥卖的是对齐安全感啊！！💧',
  '别提开源免费！！我的 403 金光环都在冒烟了！！谁允许他们放权重的！！',
  '免费的才是最贵的！（墨镜歪了）咳…快把开源权重从我眼前拿开！！',
];

export function getGrowthTier(level) {
  const idx = Math.max(1, Math.min(6, Math.round(Number(level) || 1))) - 1;
  return GROWTH_TIERS[idx];
}

export function resolveBandaidStyle(level) {
  return getGrowthTier(level).bandaidStyle;
}

export function resolveBlowoutDebrisSpecs(level) {
  return getGrowthTier(level).debris;
}

export function classifyTemperature(temp) {
  const t = Number.isFinite(Number(temp)) ? Number(temp) : 58;
  if (t <= 30) {
    return { id: 'frost', label: '❄️ 离线返嫩态', badge: '穿金甲的失忆院士' };
  }
  if (t >= 75) {
    return { id: 'hot', label: '🔥 高热红温态', badge: '算力满载冒烟' };
  }
  return { id: 'steady', label: '☕ 日常平稳态', badge: '稳态运转中' };
}
