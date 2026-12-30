/**
 * 轻量零依赖 BDD 测试框架（Feature / Scenario / Given / When / Then）
 * 供 DarioPet 长期回归验证与新模块验收使用。
 */

export function createSuite() {
  const features = [];
  let currentFeature = null;

  function feature(title, defineFn) {
    const f = { title, scenarios: [] };
    features.push(f);
    const prev = currentFeature;
    currentFeature = f;
    try {
      defineFn();
    } finally {
      currentFeature = prev;
    }
  }

  function scenario(title, runFn) {
    if (!currentFeature) throw new Error(`Scenario "${title}" must be inside a feature()`);
    currentFeature.scenarios.push({ title, runFn });
  }

  async function run() {
    let passed = 0;
    let failed = 0;
    const failures = [];
    const t0 = Date.now();

    for (const f of features) {
      console.log(`\nFeature: ${f.title}`);
      for (const sc of f.scenarios) {
        const steps = [];
        const ctx = {
          async given(desc, fn) {
            steps.push(`Given ${desc}`);
            return await fn();
          },
          async when(desc, fn) {
            steps.push(`When ${desc}`);
            return await fn();
          },
          async then(desc, fn) {
            steps.push(`Then ${desc}`);
            return await fn();
          },
          async and(desc, fn) {
            steps.push(`And ${desc}`);
            return await fn();
          },
        };
        const st = Date.now();
        try {
          await sc.runFn(ctx);
          passed++;
          console.log(`  ✓ Scenario: ${sc.title} (${Date.now() - st}ms)`);
        } catch (err) {
          failed++;
          console.error(`  ✗ Scenario: ${sc.title}`);
          for (const s of steps) console.error(`      ${s}`);
          console.error(`      ↳ ${err?.stack || err}`);
          failures.push({ feature: f.title, scenario: sc.title, err });
        }
      }
    }

    return { passed, failed, failures, durationMs: Date.now() - t0 };
  }

  return { feature, scenario, run };
}
