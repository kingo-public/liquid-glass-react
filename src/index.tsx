import {
  type CSSProperties,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import {
  type GlassGeometry,
  type GlassLook,
  type RefractMode,
  computeElastic,
  detectCapabilities,
  edgeMaskImage,
  edgeMaskPosition,
  edgeMaskSize,
  refractParams,
} from "./engine"

export {
  computeElastic,
  detectCapabilities,
  edgeMaskImage,
  edgeMaskSize,
  refractGeometry,
  refractParams,
} from "./engine"
export type { Capabilities, GlassGeometry, GlassLook, RefractMode } from "./engine"

/* ---------------------------------------------------------------- */
/* 样式工具                                                          */
/* ---------------------------------------------------------------- */

const CONTENT_FONT =
  "500 20px/1 system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif"

/** Safari 必须 -webkit- 前缀，Chrome/Firefox 用标准属性，两套都写 */
const backdrop = (value: string): CSSProperties =>
  ({ backdropFilter: value, WebkitBackdropFilter: value }) as CSSProperties

/** 遮罩双写。多值 mask-size 必须与 mask-image 的层数一一对应。 */
const edgeMask = (ring: number): CSSProperties =>
  ({
    WebkitMaskImage: edgeMaskImage,
    maskImage: edgeMaskImage,
    WebkitMaskSize: edgeMaskSize(ring),
    maskSize: edgeMaskSize(ring),
    WebkitMaskPosition: edgeMaskPosition,
    maskPosition: edgeMaskPosition,
    WebkitMaskRepeat: "no-repeat",
    maskRepeat: "no-repeat",
  }) as CSSProperties

/* ---------------------------------------------------------------- */
/* 类型                                                              */
/* ---------------------------------------------------------------- */

export interface LiquidGlassProps {
  children: React.ReactNode
  /** 折射强度 0..220（旧版 0..200 语义保留） */
  displacementScale?: number
  /** 磨砂强度 0..1 */
  blurAmount?: number
  /** 背景饱和度 % */
  saturation?: number
  /** 色散强度 0..20 */
  aberrationIntensity?: number
  /** 跟手弹性 0..1 */
  elasticity?: number
  cornerRadius?: number
  globalMousePos?: { x: number; y: number }
  mouseOffset?: { x: number; y: number }
  mouseContainer?: React.RefObject<HTMLElement | null> | null
  className?: string
  padding?: string
  style?: React.CSSProperties
  overLight?: boolean
  mode?: RefractMode
  onClick?: () => void
  /** 关闭跟手形变（长列表 / 低性能设备） */
  disableElastic?: boolean
  /** 尊重 prefers-reduced-transparency，退化到实色玻璃 */
  respectReducedTransparency?: boolean
  /** 强制使用实色玻璃（不支持 backdrop-filter 时自动生效） */
  opaque?: boolean
}

/* ---------------------------------------------------------------- */
/* 主组件                                                            */
/* ---------------------------------------------------------------- */

export default function LiquidGlass({
  children,
  displacementScale = 70,
  blurAmount = 0.0625,
  saturation = 140,
  aberrationIntensity = 2,
  elasticity = 0.15,
  cornerRadius = 999,
  globalMousePos: externalGlobalMousePos,
  mouseOffset: externalMouseOffset,
  mouseContainer = null,
  className = "",
  padding = "24px 32px",
  style = {},
  overLight = false,
  mode = "standard",
  onClick,
  disableElastic = false,
  respectReducedTransparency = true,
  opaque = false,
}: LiquidGlassProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const shellRef = useRef<HTMLDivElement>(null)

  // useId 在 React 18 会产出 ":r1:"，直接塞进选择器/url() 会解析失败，先净化
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "")

  const [geometry, setGeometry] = useState<GlassGeometry>({
    width: 0,
    height: 0,
    cornerRadius,
  })
  const [hovered, setHovered] = useState(false)
  const [pressed, setPressed] = useState(false)
  const [proximity, setProximity] = useState(0)
  const [reducedTransparency, setReducedTransparency] = useState(false)

  const pointer = useRef({ x: -9999, y: -9999 })
  const rafRef = useRef<number | null>(null)

  const caps = useMemo(() => detectCapabilities(), [])
  const useOpaque = opaque || !caps.backdropSupported || reducedTransparency

  // 原库是「绝对定位 + translate(-50%,-50%) 居中」的用法。
  // 用户显式给了 position/top/left 时沿用；否则走普通文档流，避免在 flex/grid 里错位。
  const centered =
    style.position === "absolute" ||
    style.position === "fixed" ||
    style.top !== undefined ||
    style.left !== undefined

  /* ---- prefers-reduced-transparency ---- */
  useEffect(() => {
    if (!respectReducedTransparency) return
    if (typeof window === "undefined" || !window.matchMedia) return
    const mq = window.matchMedia("(prefers-reduced-transparency: reduce)")
    const apply = () => setReducedTransparency(Boolean(mq.matches))
    apply()
    mq.addEventListener?.("change", apply)
    return () => mq.removeEventListener?.("change", apply)
  }, [respectReducedTransparency])

  /* ---- 尺寸测量 ---- */
  useLayoutEffect(() => {
    const el = shellRef.current
    if (!el) return

    const measure = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width < 1 || rect.height < 1) return
      setGeometry((prev) =>
        Math.abs(prev.width - rect.width) < 0.5 &&
        Math.abs(prev.height - rect.height) < 0.5 &&
        prev.cornerRadius === cornerRadius
          ? prev
          : { width: rect.width, height: rect.height, cornerRadius },
      )
    }

    measure()

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure)
      return () => window.removeEventListener("resize", measure)
    }

    const ro = new ResizeObserver(measure)
    ro.observe(el)
    window.addEventListener("resize", measure)
    return () => {
      ro.disconnect()
      window.removeEventListener("resize", measure)
    }
  }, [cornerRadius])

  /* ---- 跟手：rAF 节流，只写 transform，不触发重渲染 ---- */
  const flush = useCallback(() => {
    rafRef.current = null
    const root = rootRef.current
    const shell = shellRef.current
    if (!root || !shell) return

    const rect = shell.getBoundingClientRect()
    const e = disableElastic
      ? { scaleX: 1, scaleY: 1, translateX: 0, translateY: 0, proximity: 0 }
      : computeElastic({ pointer: pointer.current, rect, elasticity })

    const press = pressed && Boolean(onClick) ? 0.965 : 1
    const shift = centered ? "translate(-50%, -50%) " : ""
    root.style.transform =
      `${shift}translate(${e.translateX.toFixed(2)}px, ${e.translateY.toFixed(2)}px) ` +
      `scale(${(e.scaleX * press).toFixed(4)}, ${(e.scaleY * press).toFixed(4)})`

    const next = Math.round(e.proximity * 100) / 100
    setProximity((prev) => (prev === next ? prev : next))
  }, [disableElastic, elasticity, pressed, onClick, centered])

  const schedule = useCallback(() => {
    if (rafRef.current !== null) return
    rafRef.current = requestAnimationFrame(flush)
  }, [flush])

  useEffect(() => {
    if (typeof window === "undefined") return
    const host = mouseContainer?.current ?? window
    const shell = shellRef.current

    const onMove = (event: Event) => {
      const pe = event as PointerEvent
      pointer.current = { x: pe.clientX, y: pe.clientY }
      schedule()
    }
    const onDown = () => setPressed(true)
    const onUp = () => setPressed(false)

    host.addEventListener("pointermove", onMove, { passive: true })
    window.addEventListener("pointerup", onUp, { passive: true })
    window.addEventListener("pointercancel", onUp, { passive: true })
    shell?.addEventListener("pointerdown", onDown, { passive: true })

    return () => {
      host.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onUp)
      shell?.removeEventListener("pointerdown", onDown)
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
    }
  }, [mouseContainer, schedule])

  useEffect(() => {
    schedule()
  }, [pressed, schedule])

  /* ---- 外部鼠标位置 ---- */
  useEffect(() => {
    if (!externalGlobalMousePos || !externalMouseOffset) return
    pointer.current = externalGlobalMousePos
    schedule()
  }, [externalGlobalMousePos, externalMouseOffset, schedule])

  const look: GlassLook = useMemo(
    () => ({ displacementScale, blurAmount, saturation, aberrationIntensity, overLight, mode }),
    [displacementScale, blurAmount, saturation, aberrationIntensity, overLight, mode],
  )

  const p = useMemo(() => refractParams(look, geometry), [look, geometry])
  const angle = 135 + (externalMouseOffset?.x ?? 0) * 1.2

  const baseStyle: CSSProperties = {
    ...style,
    position: style.position || "relative",
    ...(centered ? { top: style.top ?? "50%", left: style.left ?? "50%" } : {}),
  }

  return (
    <div
      ref={rootRef}
      className={className}
      data-lg-engine={caps.engine}
      data-lg-uid={uid}
      data-lg-opaque={useOpaque ? "" : undefined}
      style={{
        ...baseStyle,
        transform: centered ? "translate(-50%, -50%)" : "none",
        transition: "transform 0.26s cubic-bezier(0.22, 1, 0.36, 1)",
        willChange: "transform",
        cursor: onClick ? "pointer" : undefined,
        display: "inline-block",
      }}
      onClick={onClick}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      {/* 描边环：content-box 差集。Safari 用 -webkit-mask-composite:xor，
          Chrome/Firefox 用 mask-composite:exclude。两套同时写，各取所需。 */}
      <span
        aria-hidden
        style={{
          position: "absolute",
          inset: 0,
          borderRadius: `${cornerRadius}px`,
          pointerEvents: "none",
          padding: "1.5px",
          WebkitMask: "linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)",
          WebkitMaskComposite: "xor",
          mask: "linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)",
          maskComposite: "exclude",
          background: `linear-gradient(${angle}deg,
            rgba(255,255,255,0) 0%,
            rgba(255,255,255,${(0.16 + proximity * 0.12).toFixed(3)}) 30%,
            rgba(255,255,255,${(0.46 + proximity * 0.2).toFixed(3)}) 62%,
            rgba(255,255,255,0) 100%)`,
          mixBlendMode: "screen",
          opacity: 0.85,
          transition: "opacity 0.2s ease-out",
        }}
      />

      {/* 悬停 / 按压高光 */}
      {Boolean(onClick) && (
        <span
          aria-hidden
          style={{
            position: "absolute",
            inset: 0,
            borderRadius: `${cornerRadius}px`,
            pointerEvents: "none",
            mixBlendMode: "overlay",
            backgroundImage:
              "radial-gradient(circle at 50% 0%, rgba(255,255,255,0.85) 0%, rgba(255,255,255,0) 70%)",
            opacity: pressed ? 0.55 : hovered ? 0.32 : 0,
            transition: "opacity 0.18s ease-out",
          }}
        />
      )}

      <div
        ref={shellRef}
        style={{
          position: "relative",
          display: "inline-flex",
          alignItems: "center",
          gap: "24px",
          padding,
          borderRadius: `${cornerRadius}px`,
          overflow: "hidden",
          isolation: "isolate",
          WebkitBackfaceVisibility: "hidden",
          boxShadow: overLight
            ? "0 16px 70px rgba(0,0,0,0.72), 0 2px 8px rgba(0,0,0,0.32)"
            : "0 14px 44px rgba(0,0,0,0.30), 0 2px 6px rgba(0,0,0,0.14)",
          transition: "box-shadow 0.24s ease-out",
        }}
      >
        {/* 1. 磨砂底 */}
        <span
          aria-hidden
          style={{
            ...backdrop(
              useOpaque ? "none" : `blur(${p.blur.toFixed(2)}px) saturate(${p.saturation.toFixed(0)}%)`,
            ),
            position: "absolute",
            inset: 0,
            borderRadius: "inherit",
            background: useOpaque
              ? overLight
                ? "rgba(10,12,18,0.86)"
                : "rgba(26,28,38,0.72)"
              : p.tint,
            transition: "background 0.2s ease-out",
          }}
        />

        {/* 2. 边缘透镜：遮罩挂在自己身上、只用 CSS 渐变 */}
        {!useOpaque && geometry.width > 0 && (
          <span
            aria-hidden
            style={{
              ...backdrop(
                `blur(0px) saturate(${(p.saturation * 1.15).toFixed(0)}%) brightness(1.10)`,
              ),
              ...edgeMask(p.ring),
              position: "absolute",
              inset: 0,
              borderRadius: "inherit",
              pointerEvents: "none",
              transform: `scale(${p.lens.toFixed(4)})`,
              transformOrigin: "center center",
            }}
          />
        )}

        {/* 3. 色散 */}
        {p.dispersionAlpha > 0.005 && (
          <>
            <span
              aria-hidden
              style={{
                position: "absolute",
                inset: 0,
                borderRadius: "inherit",
                pointerEvents: "none",
                mixBlendMode: "screen",
                filter: "blur(0.45px)",
                boxShadow: `inset ${p.dispersionWidth.toFixed(2)}px 0 0 rgba(255,58,96,${p.dispersionAlpha.toFixed(3)}), inset 0 ${p.dispersionWidth.toFixed(2)}px 0 rgba(255,58,96,${(p.dispersionAlpha * 0.7).toFixed(3)})`,
              }}
            />
            <span
              aria-hidden
              style={{
                position: "absolute",
                inset: 0,
                borderRadius: "inherit",
                pointerEvents: "none",
                mixBlendMode: "screen",
                filter: "blur(0.45px)",
                boxShadow: `inset ${(-p.dispersionWidth).toFixed(2)}px 0 0 rgba(56,140,255,${p.dispersionAlpha.toFixed(3)}), inset 0 ${(-p.dispersionWidth).toFixed(2)}px 0 rgba(56,140,255,${(p.dispersionAlpha * 0.7).toFixed(3)})`,
              }}
            />
          </>
        )}

        {/* 4. 镜面高光 / 玻璃厚度 */}
        <span
          aria-hidden
          style={{
            position: "absolute",
            inset: 0,
            borderRadius: "inherit",
            pointerEvents: "none",
            background: `linear-gradient(180deg,
              rgba(255,255,255,${(0.2 * p.specular).toFixed(3)}) 0%,
              rgba(255,255,255,${(0.055 * p.specular).toFixed(3)}) 16%,
              rgba(255,255,255,0) 40%,
              rgba(255,255,255,0) 68%,
              rgba(255,255,255,${(0.09 * p.specular).toFixed(3)}) 100%)`,
            boxShadow: `inset 0 1px 0 rgba(255,255,255,${(0.55 * p.specular).toFixed(3)}),
                        inset 0 -1px 0 rgba(255,255,255,${(0.14 * p.specular).toFixed(3)}),
                        inset 0 0 18px rgba(255,255,255,${(0.05 + 0.06 * proximity).toFixed(3)})`,
          }}
        />

        {/* 5. 内容 */}
        <div
          style={{
            position: "relative",
            zIndex: 1,
            font: CONTENT_FONT,
            color: "#fff",
            textShadow: overLight ? "0 1px 10px rgba(0,0,0,0.35)" : "0 1px 10px rgba(0,0,0,0.42)",
          }}
        >
          {children}
        </div>
      </div>
    </div>
  )
}

export { LiquidGlass }
