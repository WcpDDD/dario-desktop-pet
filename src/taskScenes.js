export const taskScenes = {
  ban: { name: '封号', detail: '打声 Hi，听听达里奥怕什么' },
  team: { name: '一人公司', detail: '同时跑两单，或有子代理在干活' },
  overtime: { name: '加班', detail: '肚量已满，或晚上十点到早上六点还在跑任务' },
  retry: { name: '降智', detail: '两分钟内又追问同一会话' },
  limit: { name: '限额', detail: '工具上报限额后 12 秒内' },
};

const reactionMs = 12_000;

// 只读队列，不分析对话。弹走胶囊、清空任务或到期后，按当下的负载重选。
export function sceneFor({ running = [], completed = [] }, max = 5, now = Date.now()) {
  const recent = completed.filter((t) => t.completedAt > now - reactionMs && t.completedAt <= now);
  const hold = recent.find((t) => t.endReason === 'account_hold' || t.endReason === 'accounthold');
  const limit = recent.find((t) => t.endReason === 'rate_limit' || t.endReason === 'ratelimit');
  if (hold) return { key: 'ban', hold: true, until: hold.completedAt + reactionMs };
  if (limit) return { key: 'limit', until: limit.completedAt + reactionMs };
  if (running.some((t) => t.followup)) return { key: 'retry' };
  const retry = recent.find((t) => t.followup && !t.endReason);
  if (retry) return { key: 'retry', until: retry.completedAt + reactionMs };

  if (!running.length) return { key: 'ban' };
  if (running.length >= max) return { key: 'overtime' };
  // 长任务跨过 22:00 或 06:00 时也要换班，无须每帧查询时钟。
  const clock = new Date(now);
  const hour = clock.getHours();
  const night = hour >= 22 || hour < 6;
  const until = clock.setHours(hour < 6 ? 6 : hour < 22 ? 22 : 30, 0, 0, 0);
  const parallel = running.length > 1 || running[0].children?.some((c) => !c.done);
  return { key: night ? 'overtime' : parallel ? 'team' : 'ban', until };
}
