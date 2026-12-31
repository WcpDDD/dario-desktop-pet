/**
 * Dario ("刚的门") Live2D 实时部位定位与网格变形引擎
 *
 * 自动从 Cubism Core 的 UV 坐标中锁定：
 * - Claude Logo（菊花出口）中心、半径与受影响顶点（支持张开/猛缩紧变形）
 * - 米白色肚子区域中心、椭圆半径与受影响顶点（支持随任务数量鼓胀/消化波动变形）
 * - 嘴巴中心（实时跟随头部旋转与张嘴动作）
 * - 眼镜/额头中心（用于备选方案的工单吸收/思考气泡锚点）
 */

const UV_LANDMARKS = {
  // texture_00.png (2048x1024) 实测 UV（top-origin）
  logo: { u: 0.2583, v: 0.3739, ru: 0.0635, rv: 0.1187 },
  belly: { u: 0.2295, v: 0.1363, ru: 0.1077, rv: 0.1523 },
  mouth: { u: 0.7912, v: 0.2877, ru: 0.052, rv: 0.082 },
  glasses: { u: 0.788, v: 0.115, ru: 0.022, rv: 0.105 },
};

export class DarioLandmarks {
  constructor() {
    this.l2dModel = null;
    this.rawModel = null;

    this.bodyDrawableIdx = -1;
    this.mouthDrawableIdx = -1;
    this.glassesDrawableIdx = -1;

    this.logoVertexIndices = [];
    this.logoAffected = [];
    this.bellyVertexIndices = [];
    this.bellyAffected = [];
    this.mouthVertexIndices = [];
    this.glassesVertexIndices = [];

    // 当前帧屏幕坐标（由 updateScreenCoords 每帧更新）
    this.logo = { x: 0, y: 0, radius: 55 };
    this.belly = { x: 0, y: 0, rx: 95, ry: 55 };
    this.mouth = { x: 0, y: 0, radius: 26 };
    this.head = { x: 0, y: 0, radius: 70 };
    this.glasses = {
      x: 0,
      y: 0,
      width: 110,
      height: 36,
      angle: 0,
      leftLens: { x: 0, y: 0, rx: 22, ry: 16 },
      rightLens: { x: 0, y: 0, rx: 22, ry: 16 },
    };
    this.bounds = { x: 0, y: 0, width: 400, height: 400, cx: 200, cy: 200 };
  }

  attach(l2dModel, rawModel) {
    this.l2dModel = l2dModel;
    this.rawModel = rawModel;
    this._scanDrawables();
  }

  _matchRegionOnDrawables(spec, expandFactor = 1.15) {
    const drawables = this.rawModel.drawables;
    let bestIdx = -1;
    let bestCount = 0;
    let bestV = spec.v;

    for (let d = 0; d < drawables.count; d++) {
      const uvs = drawables.vertexUvs[d];
      const vCount = drawables.vertexCounts[d];
      for (const candV of [spec.v, 1 - spec.v]) {
        let hits = 0;
        for (let i = 0; i < vCount; i++) {
          const du = (uvs[i * 2] - spec.u) / spec.ru;
          const dv = (uvs[i * 2 + 1] - candV) / spec.rv;
          if (du * du + dv * dv <= expandFactor * expandFactor) hits++;
        }
        if (hits > bestCount) {
          bestCount = hits;
          bestIdx = d;
          bestV = candV;
        }
      }
    }
    return { idx: bestIdx, centerV: bestV, count: bestCount };
  }

  _scanDrawables() {
    if (!this.rawModel) return;
    const drawables = this.rawModel.drawables;

    // 1. 定位主躯干（含 Claude Logo 与米白色肚子）
    const logoMatch = this._matchRegionOnDrawables(UV_LANDMARKS.logo, 1.15);
    this.bodyDrawableIdx = logoMatch.idx;
    const vInverted = Math.abs(logoMatch.centerV - (1 - UV_LANDMARKS.logo.v)) < 0.05;

    this.logoVertexIndices = [];
    this.logoAffected = [];
    this.bellyVertexIndices = [];
    this.bellyAffected = [];

    if (this.bodyDrawableIdx >= 0) {
      const uvs = drawables.vertexUvs[this.bodyDrawableIdx];
      const vCount = drawables.vertexCounts[this.bodyDrawableIdx];
      const logoV = vInverted ? 1 - UV_LANDMARKS.logo.v : UV_LANDMARKS.logo.v;
      const bellyV = vInverted ? 1 - UV_LANDMARKS.belly.v : UV_LANDMARKS.belly.v;

      for (let i = 0; i < vCount; i++) {
        const u = uvs[i * 2];
        const v = uvs[i * 2 + 1];

        // Logo 顶点
        const ldu = (u - UV_LANDMARKS.logo.u) / UV_LANDMARKS.logo.ru;
        const ldv = (v - logoV) / UV_LANDMARKS.logo.rv;
        const ldist = Math.hypot(ldu, ldv);
        if (ldist <= 1.08) this.logoVertexIndices.push(i);
        if (ldist <= 2.9) {
          this.logoAffected.push({ vi: i, normDist: ldist, uvAngle: Math.atan2(ldv, ldu) });
        }

        // 仅锁定米白色肚子及紧邻边缘（绝不把整个橙色身体往外撑大，避免“整体变大”的假象！）
        const bdu = (u - UV_LANDMARKS.belly.u) / UV_LANDMARKS.belly.ru;
        const bdv = (v - bellyV) / UV_LANDMARKS.belly.rv;
        const bdist = Math.hypot(bdu, bdv);
        if (bdist <= 1.0) this.bellyVertexIndices.push(i);
        if (bdist <= 1.38 && ldist > 1.25) {
          this.bellyAffected.push({
            vi: i,
            normDist: bdist,
            du: bdu,
            dv: bdv,
            uvAngle: Math.atan2(bdv, bdu),
          });
        }
      }
    }

    // 2. 定位嘴巴与眼镜/头部
    const mouthMatch = this._matchRegionOnDrawables(UV_LANDMARKS.mouth, 1.35);
    this.mouthDrawableIdx = mouthMatch.idx;
    this.mouthVertexIndices = [];
    if (this.mouthDrawableIdx >= 0) {
      const vCount = drawables.vertexCounts[this.mouthDrawableIdx];
      for (let i = 0; i < vCount; i++) this.mouthVertexIndices.push(i);
    }

    const glassesMatch = this._matchRegionOnDrawables(UV_LANDMARKS.glasses, 1.05);
    this.glassesDrawableIdx = glassesMatch.idx;
    this.glassesVertexIndices = [];
    if (this.glassesDrawableIdx >= 0) {
      const vCount = drawables.vertexCounts[this.glassesDrawableIdx];
      for (let i = 0; i < vCount; i++) this.glassesVertexIndices.push(i);
    }
  }

  _toScreen(mx, my) {
    const canvasInfo = this.rawModel.canvasinfo;
    const ppu = canvasInfo.PixelsPerUnit;
    const ox = canvasInfo.CanvasOriginX;
    const oy = canvasInfo.CanvasOriginY;
    const wt = this.l2dModel.worldTransform;
    const lx = mx * ppu + ox;
    const ly = oy - my * ppu;
    return {
      x: wt.a * lx + wt.c * ly + wt.tx,
      y: wt.b * lx + wt.d * ly + wt.ty,
    };
  }

  /**
   * 在 coreModel.update() 之后调用：
   * 施加实时网格变形（肚子鼓胀/消化蠕动 + Claude Logo 张开/猛缩紧），然后更新所有部位屏幕坐标。
   */
  applyDeformationsAndUpdateCoords({
    logoAperture = 0, // -0.9..1.6 (负值缩紧，正值张开)
    bellyBulge = 0, // 0..1.2 (肚子随运行任务鼓胀)
    bellyChurn = 0, // 0..1 (肚子里消化蠕动波)
    time = 0,
  } = {}) {
    if (!this.l2dModel || !this.rawModel) return;

    // 1. 躯干网格变形（先算中心，再变形）
    if (this.bodyDrawableIdx >= 0) {
      const verts = this.rawModel.drawables.vertexPositions[this.bodyDrawableIdx];

      // 1a. 局部肚皮接缝微撑（保持外部橙色身体与双臂完全不变大，突出“只有肚子向前凸起”的 3D 对比！）
      if (this.bellyVertexIndices.length > 0) {
        let bsx = 0;
        let bsy = 0;
        for (const vi of this.bellyVertexIndices) {
          bsx += verts[vi * 2];
          bsy += verts[vi * 2 + 1];
        }
        const bcx = bsx / this.bellyVertexIndices.length;
        const bcy = bsy / this.bellyVertexIndices.length;

        let bMaxX = 0.04;
        let bMaxY = 0.04;
        for (const vi of this.bellyVertexIndices) {
          bMaxX = Math.max(bMaxX, Math.abs(verts[vi * 2] - bcx));
          bMaxY = Math.max(bMaxY, Math.abs(verts[vi * 2 + 1] - bcy));
        }

        // 先保存未变形的原始肚皮基准尺寸，供 3D 凸起西瓜肚半球精确锚定
        const baseSc = this._toScreen(bcx, bcy);
        const baseEdgeX = this._toScreen(bcx + bMaxX, bcy);
        const baseEdgeY = this._toScreen(bcx, bcy + bMaxY);
        this.belly.baseRx = Math.max(24, Math.hypot(baseEdgeX.x - baseSc.x, baseEdgeX.y - baseSc.y));
        this.belly.baseRy = Math.max(18, Math.hypot(baseEdgeY.x - baseSc.x, baseEdgeY.y - baseSc.y));

        if (bellyBulge > 0.005 || bellyChurn > 0.005) {
          const bulgeCurve = Math.min(1.1, bellyBulge);
          for (const item of this.bellyAffected) {
            const vi = item.vi;
            const vx = verts[vi * 2];
            const vy = verts[vi * 2 + 1];
            const u = Math.min(1, item.normDist / 1.38);
            const f = (1 - u) * (1 - u);
            const dx = vx - bcx;
            const dy = vy - bcy;
            const wave =
              bellyChurn *
              0.032 *
              f *
              Math.sin(item.uvAngle * 3 + time * 4.5 + item.normDist * 2.5);

            // 仅轻微撑开肚皮下沿接缝（向下微微拉弯领口，绝不把整个人撑宽！）
            const swellX = (bulgeCurve * 0.08 + wave * 0.4) * f;
            const swellY = (bulgeCurve * (dy < 0 ? 0.24 : 0.02) + wave * 0.35) * f;
            verts[vi * 2] = vx + dx * swellX;
            verts[vi * 2 + 1] = vy + dy * swellY;
          }
        }

        const sc = this._toScreen(bcx, bcy);
        this.belly.x = sc.x;
        this.belly.y = sc.y;
        this.belly.rx = this.belly.baseRx;
        this.belly.ry = this.belly.baseRy;
      }

      // 1b. Claude Logo 张开 / 猛缩紧变形
      if (this.logoVertexIndices.length > 0) {
        let lsx = 0;
        let lsy = 0;
        for (const vi of this.logoVertexIndices) {
          lsx += verts[vi * 2];
          lsy += verts[vi * 2 + 1];
        }
        const lcx = lsx / this.logoVertexIndices.length;
        const lcy = lsy / this.logoVertexIndices.length;

        let maxR = 0.05;
        for (const vi of this.logoVertexIndices) {
          const d = Math.hypot(verts[vi * 2] - lcx, verts[vi * 2 + 1] - lcy);
          if (d > maxR) maxR = d;
        }

        if (Math.abs(logoAperture) > 0.005) {
          const isClench = logoAperture < 0;
          const mag = Math.abs(logoAperture);
          const ripple = Math.sin(time * (isClench ? 40 : 16)) * 0.045 * mag;

          for (const item of this.logoAffected) {
            const vi = item.vi;
            const vx = verts[vi * 2];
            const vy = verts[vi * 2 + 1];
            const dx = vx - lcx;
            const dy = vy - lcy;
            const dist = Math.hypot(dx, dy);
            if (dist < 1e-5) continue;

            const nd = item.normDist;
            if (!isClench) {
              // 明显张开：星芒花瓣大幅向外撑开，露出中心通道！
              let push = 0;
              if (nd < 1.0) {
                push = (0.45 + 0.65 * Math.sin(nd * Math.PI * 0.5)) * mag * 0.64;
              } else {
                const u = (nd - 1.0) / 1.9;
                const falloff = Math.max(0, 1 - u);
                push = falloff * falloff * (3 - 2 * falloff) * mag * 0.64;
              }
              const petalMod = 1 + ripple * Math.cos(item.uvAngle * 6 + time * 6);
              const delta = maxR * push * petalMod;
              verts[vi * 2] = vx + (dx / dist) * delta;
              verts[vi * 2 + 1] = vy + (dy / dist) * delta;
            } else {
              const u = Math.min(1, nd / 2.5);
              const falloff = (1 - u) * (1 - u);
              const pullRatio = Math.min(0.72, mag * 0.72 * falloff);
              const twist = Math.sin(item.uvAngle * 12) * 0.025 * mag * falloff;
              verts[vi * 2] = vx - dx * pullRatio + (-dy * twist);
              verts[vi * 2 + 1] = vy - dy * pullRatio + (dx * twist);
            }
          }
        }

        const sc = this._toScreen(lcx, lcy);
        const edge = this._toScreen(lcx + maxR, lcy);
        this.logo.x = sc.x;
        this.logo.y = sc.y;
        this.logo.radius = Math.max(20, Math.hypot(edge.x - sc.x, edge.y - sc.y));
      }
    }

    // 2. 更新整体包围盒
    const b = this.l2dModel.getBounds();
    this.bounds = {
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      cx: b.x + b.width * 0.5,
      cy: b.y + b.height * 0.5,
    };

    // 3. 更新嘴巴屏幕坐标
    if (this.mouthDrawableIdx >= 0 && this.mouthVertexIndices.length > 0) {
      const mVerts = this.rawModel.drawables.vertexPositions[this.mouthDrawableIdx];
      let msx = 0;
      let msy = 0;
      for (const vi of this.mouthVertexIndices) {
        msx += mVerts[vi * 2];
        msy += mVerts[vi * 2 + 1];
      }
      const mcx = msx / this.mouthVertexIndices.length;
      const mcy = msy / this.mouthVertexIndices.length;
      const sc = this._toScreen(mcx, mcy);
      this.mouth.x = sc.x;
      this.mouth.y = sc.y;
      this.mouth.radius = Math.max(16, this.bounds.width * 0.06);
    } else {
      this.mouth.x = this.bounds.cx - this.bounds.width * 0.05;
      this.mouth.y = this.bounds.y + this.bounds.height * 0.23;
      this.mouth.radius = this.bounds.width * 0.06;
    }

    // 4. 更新眼镜/额头屏幕坐标（含精确左右镜片中心与倾角）
    if (this.glassesDrawableIdx >= 0 && this.glassesVertexIndices.length > 0) {
      const gVerts = this.rawModel.drawables.vertexPositions[this.glassesDrawableIdx];
      let gsx = 0;
      let gsy = 0;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      const pts = [];
      for (const vi of this.glassesVertexIndices) {
        const scPt = this._toScreen(gVerts[vi * 2], gVerts[vi * 2 + 1]);
        pts.push(scPt);
        gsx += scPt.x;
        gsy += scPt.y;
        if (scPt.x < minX) minX = scPt.x;
        if (scPt.x > maxX) maxX = scPt.x;
        if (scPt.y < minY) minY = scPt.y;
        if (scPt.y > maxY) maxY = scPt.y;
      }
      const gcx = gsx / this.glassesVertexIndices.length;
      const gcy = gsy / this.glassesVertexIndices.length;
      const gw = Math.max(24, maxX - minX);
      const gh = Math.max(12, maxY - minY);

      let lSumX = 0, lSumY = 0, lCnt = 0;
      let rSumX = 0, rSumY = 0, rCnt = 0;
      for (const pt of pts) {
        if (pt.x < gcx) {
          lSumX += pt.x;
          lSumY += pt.y;
          lCnt++;
        } else {
          rSumX += pt.x;
          rSumY += pt.y;
          rCnt++;
        }
      }
      const lx = lCnt > 0 ? lSumX / lCnt : gcx - gw * 0.26;
      const ly = lCnt > 0 ? lSumY / lCnt : gcy;
      const rx = rCnt > 0 ? rSumX / rCnt : gcx + gw * 0.26;
      const ry = rCnt > 0 ? rSumY / rCnt : gcy;
      const angle = Math.atan2(ry - ly, Math.max(8, rx - lx));
      const lensSpan = Math.hypot(rx - lx, ry - ly);

      this.glasses.x = (lx + rx) * 0.5;
      this.glasses.y = (ly + ry) * 0.5;
      this.glasses.width = gw;
      this.glasses.height = gh;
      this.glasses.angle = angle;
      this.glasses.leftLens = {
        x: lx - Math.cos(angle) * (lensSpan * 0.04),
        y: ly - Math.sin(angle) * (lensSpan * 0.04) + gh * 0.03,
        rx: Math.max(8, lensSpan * 0.42),
        ry: Math.max(6, gh * 0.38),
      };
      this.glasses.rightLens = {
        x: rx + Math.cos(angle) * (lensSpan * 0.04),
        y: ry + Math.sin(angle) * (lensSpan * 0.04) + gh * 0.03,
        rx: Math.max(8, lensSpan * 0.42),
        ry: Math.max(6, gh * 0.38),
      };

      this.head.x = gcx;
      this.head.y = gcy - this.bounds.height * 0.03;
      this.head.radius = Math.max(36, this.bounds.width * 0.14);
    } else {
      this.head.x = this.mouth.x;
      this.head.y = this.mouth.y - this.bounds.height * 0.08;
      this.head.radius = this.bounds.width * 0.14;
      this.glasses.x = this.head.x;
      this.glasses.y = this.head.y + this.bounds.height * 0.025;
      this.glasses.width = this.bounds.width * 0.24;
      this.glasses.height = this.bounds.height * 0.08;
      this.glasses.angle = 0;
      this.glasses.leftLens = {
        x: this.glasses.x - this.glasses.width * 0.24,
        y: this.glasses.y,
        rx: this.glasses.width * 0.2,
        ry: this.glasses.height * 0.38,
      };
      this.glasses.rightLens = {
        x: this.glasses.x + this.glasses.width * 0.24,
        y: this.glasses.y,
        rx: this.glasses.width * 0.2,
        ry: this.glasses.height * 0.38,
      };
    }
  }
}
