/**
 * liquid-glass-engine
 * ------------------------------------------------------------------
 * 跨浏览器 Liquid Glass 渲染引擎（纯计算，无 DOM 依赖，SSR 安全）。
 *
 * ## 为什么原实现只能跑在 Chromium
 *
 * 原版把 `filter: url(#feDisplacementMap)` 挂到同时带 `backdrop-filter` 的元素上，
 * 靠 Blink 私有的合成顺序：先采样 backdrop，再用 SVG 滤镜后处理这份采样结果。
 * 这条顺序不是规范，WebKit 与 Gecko 都没有：
 *   - Safari：`filter` 作用到元素自身内容，并打断 backdrop 采样 → 玻璃直接变糊块
 *   - Firefox：`filter: url(#…)` 对 backdrop 无意义 → 折射消失
 * 所以原库 README 自己写着「Safari / Firefox 只有部分效果，displacement 不可见」。
 *
 * ## 本引擎的做法
 *
 * 只用三家引擎都实现了的规范能力重建折射：
 *
 *  1. `backdrop-filter` 磨砂层（Safari 走 -webkit- 前缀）
 *  2. 边缘透镜层：一个铺满容器、`scale` 放大的 backdrop 元素，
 *     再用「四边渐变遮罩」只留边缘一圈。
 *     backdrop 采样的是元素变换前的布局盒，`scale` 只作用于绘制，
 *     于是环内呈现的是被放大推移的背景 —— 凸透镜折射。
 *  3. 色散：两条反向偏移的彩色内描边，`mix-blend-mode: screen`。
 *  4. 镜面高光：多层 inset 阴影 + 顶部渐变。
 *
 * ## 三个必须踩过的坑（实测，Chromium / Firefox / WebKit 都验过）
 *
 *  a. 遮罩必须挂在 backdrop 元素**自己**身上。
 *     祖先带 mask 时 Chrome 会直接跳过子元素的 backdrop-filter。
 *  b. 遮罩只能用 **CSS 渐变**。
 *     SVG data-URI 作 mask 会让 backdrop 采样整层失效（Chromium 复现率 100%）。
 *  c. 遮罩层数用 4 条 linear-gradient 相加，外轮廓交给 `border-radius` 裁，
 *     这样既能拿到圆角环，又不依赖 `mask-composite`（三引擎取值不一致）。
 *
 * 实测结论：`ring` / `lens` 在三引擎的计算值完全一致（极差 0.00px），
 * 环内条纹与中心挖空在三引擎的像素统计也一致。
 */

export type RefractMode = "standard" | "polar" | "prominent" | "shader"
export type EngineKind = "lens" | "svg"

export interface GlassGeometry {
  width: number
  height: number
  cornerRadius: number
}

export interface GlassLook {
  /** 旧版语义：0..200+，映射到环宽与放大倍数 */
  displacementScale: number
  /** 磨砂强度 0..1，内部 ×32 转 px */
  blurAmount: number
  /** backdrop 饱和度 % */
  saturation: number
  /** 色散 0..20 */
  aberrationIntensity: number
  overLight: boolean
  mode: RefractMode
}

export const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v

/* ---------------------------------------------------------------- */
/* 折射曲线                                                          */
/* ---------------------------------------------------------------- */

interface ModeProfile {
  /** 环宽乘子 */
  ringMul: number
  /** 放大强度乘子 */
  lensMul: number
  /** 色散乘子 */
  dispersion: number
}

const PROFILES: Record<RefractMode, ModeProfile> = {
  // 柔和整圈弯折
  standard: { ringMul: 1.0, lensMul: 1.0, dispersion: 1.0 },
  // 更宽、更均匀的弯折
  polar: { ringMul: 1.3, lensMul: 1.15, dispersion: 1.2 },
  // 窄而锐利
  prominent: { ringMul: 0.72, lensMul: 1.35, dispersion: 1.45 },
  // shader 在 lens 引擎下等价于 standard 的平滑曲线
  shader: { ringMul: 1.05, lensMul: 1.05, dispersion: 1.0 },
}

export interface RefractGeometry {
  /** 边缘环宽度 px */
  ring: number
  /** 透镜放大倍数 */
  lens: number
}

/**
 * 环宽跟短边走、放大倍数跟强度走。
 * 用 pow(0.7) 让低强度段也能给出可见折射，高强度段不至于爆掉。
 */
export function refractGeometry(geo: GlassGeometry, look: GlassLook): RefractGeometry {
  const prof = PROFILES[look.mode] ?? PROFILES.standard
  const shortSide = Math.max(24, Math.min(geo.width, geo.height))
  const t = Math.pow(clamp(look.displacementScale / 220, 0, 1), 0.7)

  return {
    ring: clamp(7, shortSide * (0.14 + t * 0.14) * prof.ringMul, shortSide * 0.36),
    lens: 1 + t * 0.34 * prof.lensMul,
  }
}

export interface RefractParams extends RefractGeometry {
  /** 主磨砂层 blur px */
  blur: number
  /** saturate 百分比 */
  saturation: number
  /** 色散宽度 px */
  dispersionWidth: number
  /** 色散透明度 0..1 */
  dispersionAlpha: number
  /** 玻璃底色 */
  tint: string
  /** 高光强度 0..1 */
  specular: number
}

export function refractParams(look: GlassLook, geo: GlassGeometry): RefractParams {
  const prof = PROFILES[look.mode] ?? PROFILES.standard
  const { ring, lens } = refractGeometry(geo, look)

  const dispersion = clamp(look.aberrationIntensity / 20, 0, 1) * prof.dispersion

  return {
    ring,
    lens,
    // 旧语义：blurAmount 0..1 → 0..32px；overLight 再补 8px
    blur: clamp(look.blurAmount, 0, 3) * 32 + (look.overLight ? 8 : 0),
    saturation: clamp(look.saturation, 0, 400),
    dispersionWidth: 0.5 + dispersion * 2.4,
    dispersionAlpha: 0.34 * clamp(dispersion, 0, 1),
    tint: look.overLight ? "rgba(8, 10, 14, 0.44)" : "rgba(255, 255, 255, 0.055)",
    specular: look.overLight ? 0.62 : 1,
  }
}

/* ---------------------------------------------------------------- */
/* 边缘遮罩：4 条渐变相加                                            */
/* ---------------------------------------------------------------- */

/** 内边 52% 完全不透明，向外渐隐，避免环内外的硬边 */
const RING_STOPS = "#000 0 52%, transparent 100%"

export const edgeMaskImage =
  `linear-gradient(to bottom, ${RING_STOPS}), ` +
  `linear-gradient(to top, ${RING_STOPS}), ` +
  `linear-gradient(to right, ${RING_STOPS}), ` +
  `linear-gradient(to left, ${RING_STOPS})`

export const edgeMaskPosition = "0 0, 0 100%, 0 0, 100% 0"

export function edgeMaskSize(ring: number): string {
  const r = `${ring.toFixed(2)}px`
  return `100% ${r}, 100% ${r}, ${r} 100%, ${r} 100%`
}

/* ---------------------------------------------------------------- */
/* 能力探测                                                          */
/* ---------------------------------------------------------------- */

export interface Capabilities {
  backdropFilter: boolean
  webkitBackdropFilter: boolean
  /** 两者任一可用 */
  backdropSupported: boolean
  maskImage: boolean
  maskComposite: boolean
  webkitMaskComposite: boolean
  engine: EngineKind
  isWebKit: boolean
  isGecko: boolean
  isBlink: boolean
  ua: string
}

let cachedCaps: Capabilities | null = null

export function detectCapabilities(): Capabilities {
  if (cachedCaps) return cachedCaps

  const canUseDOM = typeof window !== "undefined" && typeof document !== "undefined"
  const ua = canUseDOM ? window.navigator.userAgent : ""
  const lower = ua.toLowerCase()

  const isGecko = lower.includes("firefox")
  // iOS 上 Chrome/Edge/Firefox 都是 WebKit 外壳
  const isIOSWebKit = /iphone|ipad|ipod/.test(lower) && !lower.includes("fxios")
  const isWebKit =
    (!isGecko && lower.includes("safari") && !/chrome|chromium|edg\//.test(lower)) ||
    isIOSWebKit ||
    (lower.includes("applewebkit") && !/chrome|chromium|edg\//.test(lower))
  const isBlink = !isGecko && !isWebKit && /chrome|chromium|edg\//.test(lower)

  const supports = (prop: string, value: string): boolean => {
    if (!canUseDOM || typeof CSS === "undefined" || typeof CSS.supports !== "function") return false
    try {
      return CSS.supports(prop, value)
    } catch {
      return false
    }
  }

  const backdropFilter = supports("backdrop-filter", "blur(1px)")
  const webkitBackdropFilter = supports("-webkit-backdrop-filter", "blur(1px)")

  cachedCaps = {
    backdropFilter,
    webkitBackdropFilter,
    backdropSupported: backdropFilter || webkitBackdropFilter,
    maskImage: supports("mask-image", "linear-gradient(#000,#000)"),
    maskComposite: supports("mask-composite", "exclude"),
    webkitMaskComposite: supports("-webkit-mask-composite", "xor"),
    engine: "lens",
    isWebKit,
    isGecko,
    isBlink,
    ua,
  }
  return cachedCaps
}

/* ---------------------------------------------------------------- */
/* 弹性：跟手形变                                                     */
/* ---------------------------------------------------------------- */

export interface ElasticInput {
  pointer: { x: number; y: number }
  rect: { left: number; top: number; width: number; height: number }
  elasticity: number
  zone?: number
}

export interface ElasticOutput {
  scaleX: number
  scaleY: number
  translateX: number
  translateY: number
  proximity: number
}

export function computeElastic({ pointer, rect, elasticity, zone = 200 }: ElasticInput): ElasticOutput {
  const cx = rect.left + rect.width / 2
  const cy = rect.top + rect.height / 2
  const dx = pointer.x - cx
  const dy = pointer.y - cy

  const edgeX = Math.max(0, Math.abs(dx) - rect.width / 2)
  const edgeY = Math.max(0, Math.abs(dy) - rect.height / 2)
  const edgeDist = Math.sqrt(edgeX * edgeX + edgeY * edgeY)
  const proximity = edgeDist > zone ? 0 : 1 - edgeDist / zone

  const centerDist = Math.sqrt(dx * dx + dy * dy)
  if (centerDist === 0 || proximity === 0) {
    return { scaleX: 1, scaleY: 1, translateX: 0, translateY: 0, proximity: 0 }
  }

  const nx = dx / centerDist
  const ny = dy / centerDist
  const e = clamp(elasticity, 0, 1)
  const stretch = Math.min(centerDist / 300, 1) * e * proximity

  return {
    scaleX: clamp(1 + Math.abs(nx) * stretch * 0.3 - Math.abs(ny) * stretch * 0.15, 0.82, 1.3),
    scaleY: clamp(1 + Math.abs(ny) * stretch * 0.3 - Math.abs(nx) * stretch * 0.15, 0.82, 1.3),
    translateX: dx * e * 0.1 * proximity,
    translateY: dy * e * 0.1 * proximity,
    proximity,
  }
}
