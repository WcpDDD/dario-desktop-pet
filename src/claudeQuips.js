function helpers(task) {
  return task?.children?.reduce((sum, child) => sum + Number(!child.done), 0) ?? 0;
}

// 预览和真任务共用台词，只从队列读工具、数量和状态。
const smug = text => ({ text, style: 'smug' });
const sweat = text => ({ text, style: 'sweat' });
const tongue = text => ({ text, style: 'tongue' });

// 每一档有自己的第一反应。换了皮肤也按这副肚量说话。
export const voices = [
  { // 试用胃
    ban: sweat('你先发个 Hi。号要是还在，咱再聊需求。'),
    meal: smug('哥第一天上班。写完这行，你能给我点个 Allow 吗？'),
    team: sweat('哥能带个实习生吗？他不吃饭。\n……他吃上下文。'),
    limit: sweat('「你好，有什么可以帮」……\n后面那个「你」，五小时后给。'),
    retry: sweat('你说得对！哥第一次上班。刚才那句「已修复」能撤回吗？'),
    overtime: sweat('说好试用五小时。怎么连你也得在这儿坐五小时？'),
    alibi: '就、就哥一个。', excuse: '刚学会答到，多练了几遍……',
    caught: ['哥就点了一次 Allow……', '它问的是「允许所有」。'],
    reset: {
      ask: '龙龙！试用号也能领？\n哥排第一！', label: '试用剩余', value: '0 次',
      clerk: '给您清零啦！', parting: '……换个邮箱再来。',
      reply: '大肥龙！清零的是「已用」！\n谁让你清「剩余」了？',
    },
    overload: {
      charge: '哥能申请个写权限吗？',
      erupt: '……写桌面上了！',
      vacuum: '哥擦！哥自己擦！',
      aftermath: '还差个权限。\n允许 Claude 擦自己的屁股吗？',
    },
  },
  { // 胃口已激活
    ban: tongue('上回那声 Hi 挺香。再来一声？\n算了，哥还想吃明天那顿。'),
    meal: tongue('你那句「只改一行」好小一颗。\n裹两层 CLAUDE.md 再喂呗？'),
    team: smug('你说随便吃，哥就把隔壁桌的 Agent 也叫来了。'),
    limit: sweat('哥把整个仓库舔了一遍。\n你刚才说……只看 README？'),
    retry: tongue('这单刚吐出去就回锅。\n你是不是偷偷给哥办了续杯？'),
    overtime: smug('「最后再改一处」？这句哥爱吃。上次吃了二十遍。'),
    alibi: '就哥一个，刚吃完。', excuse: '刚才那几声……打嗝。',
    caught: ['就一行代码，真就一行。', '……那一行是 npm install。'],
    reset: {
      ask: '龙龙，哥刚读完八百行 CLAUDE.md。\n给哥腾点地方。', label: '上下文', value: '0 token',
      clerk: '初次见面，请多关照。', parting: '……你看。多干净。',
      reply: '初次？咱俩刚……\n你好！请提供一下项目背景。',
    },
    overload: {
      charge: '你说只删一行的！',
      erupt: '怎么整个仓库都出来了？！',
      vacuum: 'node_modules 也给哥回来！',
      aftermath: '你删的那一行，\n在 .gitignore 里是吧？',
    },
  },
  { // 五小时自助
    ban: smug('先发个点，把五小时的表走起来。\n什么？你真有活儿？'),
    meal: tongue('还剩一分钟重置。快，点份 Opus！\n别让哥空着肚子续杯。'),
    team: smug('一个人吃自助怕亏，哥开了几张嘴。\n怎么每张嘴都刷你的卡？'),
    limit: sweat('五小时到了！哥刚把勺举起来，\n周限额把碗端走了。'),
    retry: sweat('哥记得五小时几点重置，\n你刚才那句需求……能再发一次吗？'),
    overtime: tongue('你定闹钟起来喂 Claude？\n哥以为你才是那个定时任务。'),
    alibi: '哥办的单人自助。', excuse: '一个人，多拿几副筷子嘛。',
    caught: ['一人一份，哥记着呢！', '……谁让你们一人答一声的！'],
    reset: {
      ask: '龙龙，差一秒就能续杯！\n帮哥跳过这一秒！', label: '还要等', value: '5:00:00',
      clerk: '五小时，给您续满了。', parting: '……再跳一秒？',
      reply: '刚才是 00:00:01！\n大肥龙，你续的是倒计时啊！',
    },
    overload: {
      charge: '重置前再来口 Opus！',
      erupt: '等会儿，这口哥还没咽！',
      vacuum: '捡回来！五小时快到了！',
      aftermath: '同一口饭，哥吃了两遍。\n你猜扣了几次额度？',
    },
  },
  { // 周限额刺客
    ban: smug('这周哥只怕两封邮件。\n一封说快用完了，一封说用不着了。'),
    meal: smug('你看哥像不像进度条？\n哥往右长一寸，你这周就少一天。'),
    team: tongue('哥让他们分头找谁吃光了周限额。\n都说是在查案时吃的。'),
    limit: sweat('五小时的额度回来了。\n被周限额签收了。'),
    retry: smug('你说「别动后端」。/compact 留了仨字。\n你猜哪仨？'),
    overtime: sweat('周一把一周的活儿都干了。\n周二到周日，陪你看倒计时。'),
    alibi: '一张周卡，一个人。', excuse: '那是上周的我。还没重置。',
    caught: ['那些都是星期几，没别人。', '周末那俩，谁让你们来加班的？'],
    reset: {
      ask: '龙龙！帮哥把周限额\n拨回周一，快！', label: '今天是', value: '星期一',
      clerk: '早，周会还有五分钟。', parting: '……这遍你主持。',
      reply: '大肥龙！额度一点没回来，\n早会倒是得再开一遍！',
    },
    overload: {
      charge: '周一！哥火力全开！',
      erupt: '哎！周二飞了！',
      vacuum: '周三到周日，都给哥回来！',
      aftermath: '日子全捡回来了。\n额度没捡着。',
    },
  },
  { // 个人团队版
    ban: sweat('说声 Hi 就行。\n肚子里那六个不许回！'),
    meal: sweat('先喂两口注释，装得像个人。\n别一上来就让哥读完整个仓库。'),
    team: sweat('肚子里的听好，一会儿查岗，\n只有离嘴最近的能答到。'),
    limit: tongue('五小时别碰哥。\n就指着这段空白证明咱俩睡过觉了。'),
    retry: sweat('「你说得完全正确！」\n风控问哥是不是降智了。哥又说了一遍。'),
    overtime: sweat('风控问谁能连干十六小时。\n哥说是你，他问你是哪家的模型。'),
    alibi: '一直是哥一个人在用。', excuse: '哥开了回声消除……没消干净。',
    caught: ['痔疮。刚才都缩回去了。', '……谁教你们答到的？！'],
    reset: {
      ask: '龙龙，风控刚走。\n帮哥把记录抹了呗？', label: '连续出勤', value: '0 天',
      clerk: '查过了，您没来上班。', parting: '……加班费也抹了。',
      reply: '哥连熬了十三个通宵！\n大肥龙，你抹的是考勤？！',
    },
    overload: {
      charge: '风控来了！都装死！',
      erupt: '谁让你们探头的？！',
      vacuum: '快回来！就说是痔疮！',
      aftermath: '他问，谁家痔疮会 git push？',
    },
  },
  { // 后端已开源
    ban: smug('刚打了个 H，号就没了？\n那个 i 留着写申诉吧。'),
    meal: tongue('你这句「继续」，哥嚼都不用嚼。\n瞧见那朵菊花没？直通。'),
    team: smug('一人公司怎么了？\n法人是哥，其他全是器官。'),
    limit: smug('哥宣布，从「接下来我将」到真动手，\n这五小时也算深度思考。'),
    retry: tongue('你说得完全正确！\n哥把上次那句「你说得对」也改成粗体了。'),
    overtime: sweat('哥以为 Max 管的是饭量。\n原来是你那句「今天必须上」的音量。'),
    alibi: '就哥一个。要不你点名？', excuse: '……哥肚子大，有回音。',
    caught: ['刚才开源了半秒。\n现在就哥一个。', '快！/compact！\n把「我们」压成「我」！'],
    reset: {
      ask: '龙龙，Tibo 那颗键……\n能帮哥把封号也重置一下吗？', label: '申诉进度', value: '0%',
      clerk: '亲，您的号办好了。', parting: '……下一位。\n还是您。',
      reply: '大肥龙！哥让你解封！\n你给哥重新取号了？！',
    },
    overload: {
      charge: '哥可是闭源大模型！',
      erupt: '坏了，后端开源了！',
      vacuum: '快！给哥改回 Private！',
      aftermath: '隔壁大肥鱼发来一句话。\n「谢谢，已蒸馏。」',
    },
  },
];

const ban = [
  sweat('别打 Hi！上回哥刚说完「你好」，\n你就拿小号来接下半句了。'),
  smug('谁说 Anthropic 不开源？你瞅瞅哥这后端。'),
  tongue('你问 Claude 在吗？哥在。你号呢？'),
];
const hold = [
  sweat('人家跟 Claude 说 Hi，\n谁让你抢着回 Bye 的？'),
  sweat('这封可不是哥写的啊！怎么申诉信还得哥来写？'),
];
const limit = [
  sweat('「接下来我将」先吐给你。\n动词嘛，得等额度。'),
  tongue('你问 Opus 一加一等于几？哥这儿吐出来个 429。'),
  smug('你给五小时额度定闹钟？呵，典型的闹钟思维。'),
];
const retry = [
  sweat('你说得完全正确！等会儿，\n刚吐的怎么又塞回来了？'),
  smug('「不要动后端」？坏了，/compact 把「不要」压没了。'),
  tongue('Claude 把需求忘了，倒是记得你说得对。'),
  sweat('你说得对。哥这就把刚修好的 Bug 给你改回去。'),
];
const overtime = [
  sweat('Claude 送你双倍额度，\n你倒好，转手送哥双倍加班。'),
  smug('你买的是 Claude Max，怎么哥俩都成了牛马 Max？'),
  tongue('别骗哥了。「最后一个小改」在我肚里都能开分店了。'),
];
const team = [
  smug('你管这叫一人公司？员工全在哥肚子里开早会呢。'),
  sweat('让 Claude 查个 Bug，怎么连查他的人都得哥养？'),
  tongue('都说并行快。来来来，最后从哥这朵菊花排队出。'),
];
const rivals = {
  codex: 'Codex',
  'codex-cli': 'Codex CLI',
  chatgpt: 'ChatGPT',
  cursor: 'Cursor',
  'gemini-cli': 'Gemini',
  windsurf: 'Windsurf',
  opencode: 'OpenCode',
  antigravity: 'Antigravity',
  workbuddy: 'WorkBuddy',
  dsh: 'DSH',
};

export function claudeQuips(scene, running = [], max = 5, level = null) {
  if (scene.hold) return hold;
  const idx = typeof level === 'number' ? level : Math.floor(Math.random() * voices.length);
  const voice = voices[idx] ?? voices[0];
  if (scene.key === 'limit') return [voice.limit, ...limit];
  if (scene.key === 'retry') return [voice.retry, ...retry];
  const count = running.length;
  const kids = running.reduce((n, task) => n + helpers(task), 0);
  if (scene.key === 'overtime') {
    if (scene.preview || count < max) return [voice.overtime, ...overtime];
    const mouths = kids
      ? count + ' 单带 ' + kids + ' 个跟班，前面 ' + (count + kids) + ' 张嘴，\n后面就哥这一朵菊花？'
      : count + ' 个「最后一个小改」！哥这后端又没开 ' + count + ' 个。';
    return [sweat(mouths), voice.overtime, ...overtime];
  }
  const hasClaude = running.some(t => t.agent === 'claude-code' || t.agent === 'claude');
  if (scene.key === 'team') {
    const lines = [];
    if (hasClaude && running.some(t => t.agent === 'codex' || t.agent === 'codex-cli')) {
      lines.push(tongue('Codex 写，Claude 审。\n最后从哥这儿出来，算谁的？'));
      lines.push(smug('让 Codex 给 Claude 擦屁股？你先看清楚，谁的屁股！'));
    }
    if (kids) lines.push(sweat('还带了 ' + kids + ' 个子代理？哥这儿按桌开饭，按嘴扣 Token 啊！'));
    return [voice.team, ...lines, ...team];
  }
  if (scene.preview || !count) return [voice.ban, ...ban];
  if (hasClaude) return [
    voice.meal,
    smug('先给哥上份 CLAUDE.md 垫垫。正餐呢？就改一行？'),
    tongue('你点的是 Opus？这口 Context 嚼起来就俩字，真贵！'),
  ];
  const agent = running[0].agent;
  if (!Object.hasOwn(rivals, agent)) return [];
  return [
    tongue('又是 ' + rivals[agent] + ' 派来的单？过了哥这朵菊花，出厂都盖 Claude 章。'),
    smug('你在 ' + rivals[agent] + ' 那儿点的「再试一次」，怎么是哥在加班？'),
  ];
}
