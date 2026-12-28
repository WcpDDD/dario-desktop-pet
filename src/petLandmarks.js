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
  // 脸颊、肩膀、两臂在 UV 图右半部的同一块旋转裁片上。
  shoulders: { u: 0.651, v: 0.36, ru: 0.082, rv: 0.25 },
  mouth: { u: 0.7912, v: 0.2877, ru: 0.052, rv: 0.082 },
  glasses: { u: 0.790, v: 0.105, ru: 0.045, rv: 0.095 },
};

export class DarioLandmarks {
  constructor() {
    this.l2dModel = null;
    this.rawModel = null;

    this.bodyDrawableIdx = -1;
    this.girth = 0;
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
      // 两块裁片各自预计算满级轮廓，保留眼镜、五官和头饰的原始比例。
      this.adultCut = new Float32Array(vCount * 2);
      const unit = 1024 / this.rawModel.canvasinfo.PixelsPerUnit;
      const ease = value => {
        const x = Math.min(1, Math.max(0, value));
        return x * x * (3 - 2 * x);
      };
      this.shouldersIdx = this._matchRegionOnDrawables(UV_LANDMARKS.shoulders, 1).idx;
      const upper = drawables.vertexUvs[this.shouldersIdx];
      this.upperCut = new Float32Array(upper.length);
      for (let j = 0; j < upper.length; j += 2) {
        const depth = 1.53 - 2 * upper[j];
        const side = (vInverted ? 1 - upper[j + 1] : upper[j + 1]) - 0.37;
        const cheek = ease((Math.abs(side) - 0.068) / 0.084);
        const arm = ease((Math.abs(side) - 0.13) / 0.26);
        const fullness = 0.2 + 0.8 * ease((depth - 0.055) / 0.13);
        // 原画是侧躺的，右臂裁片在上腹边缘截断，外沿要沉入肚皮之下。
        const shoulder = side > 0 ? 0.038 : 0.134;
        this.upperCut[j] = Math.sign(side) * unit *
          (0.075 * cheek * fullness + shoulder * arm * (0.32 + 0.68 * ease(depth / 0.28)));
        const roll = 0.044 - 0.116 * ease((depth - 0.146) / 0.165);
        this.upperCut[j + 1] = unit * (roll * arm - 0.009 * cheek * fullness);
      }
      const logoV = vInverted ? 1 - UV_LANDMARKS.logo.v : UV_LANDMARKS.logo.v;
      const bellyV = vInverted ? 1 - UV_LANDMARKS.belly.v : UV_LANDMARKS.belly.v;

      for (let i = 0; i < vCount; i++) {
        const u = uvs[i * 2];
        const v = uvs[i * 2 + 1];

        const depth = vInverted ? 1 - v : v;
        const dx = (u - 0.225) * 2;
        const width = 0.215 + 0.69 * ease((depth + 0.027) / 0.35) + 0.04 * ease((depth - 0.308) / 0.145);
        const drop = 0.244 * ease((depth - 0.042) / 0.435) + 0.03 * ease((depth - 0.54) / 0.26);
        // 星芒与腹部共用网格，按贴图圆心等比扩展，向外渐退以保留绒边与原始开合。
        const lx = (u - 0.256) * 2, ly = depth - 0.385;
        const petal = 1 - ease((Math.hypot(lx, ly) - 0.14) / 0.165);
        this.adultCut[i * 2] = (dx * width * (1 - petal) + (lx * 0.54 + 0.03) * petal) * unit;
        this.adultCut[i * 2 + 1] = -(drop * (1 - petal) + (0.24 + ly * 0.54) * petal) * unit;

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

    const glassesMatch = this._matchRegionOnDrawables(UV_LANDMARKS.glasses, 1.35);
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

  // 原生穿透只接受矩形。将当前脸、肩、肚子分条取边界，避免满级外接框挡住两侧桌面。
  hitRects() {
    const b = this.bodyBounds;
    const height = b.height / 12;
    const strips = Array.from({ length: 12 }, () => ({ left: Infinity, right: -Infinity }));
    for (const idx of [this.bodyDrawableIdx, this.shouldersIdx]) {
      const verts = this.rawModel.drawables.vertexPositions[idx];
      for (let i = 0; i < verts.length; i += 2) {
        const { x, y } = this._toScreen(verts[i], verts[i + 1]);
        const strip = strips[Math.max(0, Math.min(11, Math.floor((y - b.y) / height)))];
        strip.left = Math.min(strip.left, x);
        strip.right = Math.max(strip.right, x);
      }
    }
    return strips.flatMap(({ left, right }, i) => left > right ? [] : [{
      x: left - 4, y: b.y + i * height - 4, w: right - left + 8, h: height + 8,
    }]);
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

      // Cubism 每帧提供原始坐标。长期体型只由档位决定，空腹不缩回，进食和消化仍走原逻辑。
      if (this.girth > 0) {
        const upper = this.rawModel.drawables.vertexPositions[this.shouldersIdx];
        for (let i = 0; i < upper.length; i++) upper[i] += this.upperCut[i] * this.girth;
        for (let i = 0; i < verts.length; i++) {
          verts[i] += this.adultCut[i] * this.girth;
        }
      }

      // 1a. 进食时临时鼓起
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

    // 命中区和悬停菜单需要覆盖外扩后的腹部，皮肤与头部定位仍使用原包围盒。
    const pad = b.width * this.girth * 0.34;
    this.bodyBounds = {
      ...this.bounds,
      x: b.x - pad,
      width: b.width + 2 * pad,
      height: b.height + this.girth * b.height * 0.235,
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

    // 4. 更新眼镜/额头屏幕坐标
    if (this.glassesDrawableIdx >= 0 && this.glassesVertexIndices.length > 0) {
      const gVerts = this.rawModel.drawables.vertexPositions[this.glassesDrawableIdx];
      let gsx = 0;
      let gsy = 0;
      for (const vi of this.glassesVertexIndices) {
        gsx += gVerts[vi * 2];
        gsy += gVerts[vi * 2 + 1];
      }
      const gcx = gsx / this.glassesVertexIndices.length;
      const gcy = gsy / this.glassesVertexIndices.length;
      const sc = this._toScreen(gcx, gcy);
      this.head.x = sc.x;
      this.head.y = sc.y - this.bounds.height * 0.03;
      this.head.radius = Math.max(36, this.bounds.width * 0.14);
    } else {
      this.head.x = this.mouth.x;
      this.head.y = this.mouth.y - this.bounds.height * 0.08;
      this.head.radius = this.bounds.width * 0.14;
    }
  }
}
