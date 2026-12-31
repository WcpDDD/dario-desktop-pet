#!/usr/bin/env node
/**
 * DarioPet 固定 BDD 回归测试入口（npm run test:bdd）
 */

import { createSuite } from './bdd-harness.mjs';
import { register as registerRustContract } from './01-agent-contract-and-rust.bdd.mjs';
import { register as registerFeederAlign } from './02-feeder-alignment-and-director.bdd.mjs';
import { register as registerHookE2E } from './03-hook-cli-and-build.bdd.mjs';
import { register as registerGrowthAndBlowout } from './04-growth-and-blowout.bdd.mjs';

const suite = createSuite();
registerRustContract(suite);
registerFeederAlign(suite);
registerHookE2E(suite);
registerGrowthAndBlowout(suite);

const summary = await suite.run();
console.log(
  `\n============================================================\n` +
    `BDD Summary: ${summary.passed} passed, ${summary.failed} failed (${summary.durationMs}ms)\n` +
    `============================================================`
);

if (summary.failed > 0) {
  process.exit(1);
}
