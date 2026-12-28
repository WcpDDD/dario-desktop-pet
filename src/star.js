// 两套内置贴图上的同一枚白色星芒。把洞口画在绒布上，让它随原网格一起收紧、张开。
function drawOpening(ctx, girth) {
  const radius = 54 * girth;
  ctx.save();
  ctx.translate(528, 393);
  ctx.scale(radius, radius * 0.94);

  // 光从左上方来，上沿投影盖住洞底，下沿能看见暖色内壁。边缘渐隐，保留原来的白绒。
  const wall = ctx.createRadialGradient(-0.06, -0.24, 0.25, 0, 0, 1.26);
  wall.addColorStop(0, '#2c110e');
  wall.addColorStop(0.42, '#431914');
  wall.addColorStop(0.6, '#813524');
  wall.addColorStop(0.69, '#c5673a');
  wall.addColorStop(0.73, 'rgba(128,50,21,.82)');
  wall.addColorStop(0.81, 'rgba(114,42,20,.29)');
  wall.addColorStop(1, 'rgba(114,42,20,0)');
  ctx.fillStyle = wall;
  ctx.fillRect(-1.3, -1.3, 2.6, 2.6);
  ctx.restore();
}

// 只在体型或皮肤改变时，按当前腰围补上绒布两侧和底边的背光面。
export function shadeBelly(ctx, girth) {
  if (!girth) return;
  ctx.save();
  ctx.globalCompositeOperation = 'source-atop';
  ctx.globalAlpha = girth;
  ctx.beginPath();
  ctx.rect(0, 0, 922, 823);
  ctx.clip();
  ctx.translate(465, 377);
  ctx.scale(448, 420);
  const volume = ctx.createRadialGradient(-0.13, -0.16, 0.17, 0, 0, 1.04);
  volume.addColorStop(0, 'rgba(255,225,165,.09)');
  volume.addColorStop(0.45, 'rgba(255,220,165,.035)');
  volume.addColorStop(0.65, 'rgba(121,30,6,.035)');
  volume.addColorStop(0.87, 'rgba(89,17,5,.21)');
  volume.addColorStop(0.97, 'rgba(98,24,5,.27)');
  volume.addColorStop(1, 'rgba(254,149,65,.12)');
  ctx.fillStyle = volume;
  ctx.fillRect(-1.1, -1, 2.2, 2.1);
  ctx.restore();
  drawOpening(ctx, girth);
}
