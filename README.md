# Liquid Glass React

Apple's Liquid Glass effect for React — **Chrome, Safari and Firefox**.

Card Example              |  Button Example
:-------------------------:|:-------------------------:
![](./assets/card.png)  |  ![](./assets/button.png)

**[Live demo](https://idea.keangpeng.me/glassx)** · toggle *降级对照 / fallback* there to
see exactly what Safari and Firefox used to get.

```tsx
<LiquidGlass onClick={handleClick}>
  <span>Click Me</span>
</LiquidGlass>
```

---

## Why the engine rewrite

v1 leaned on a **Blink-private compositing order**:

```tsx
filter: isFirefox ? null : `url(#${filterId})`,   // SVG feDisplacementMap
backdropFilter: `blur(...) saturate(...)`,
```

Blink samples the backdrop, then runs the element's own SVG filter over that sample.
WebKit drops the backdrop sample the moment `filter` is set, and Gecko ignores
`filter: url(...)` for backdrop altogether. On Safari and Firefox the displacement layer
simply vanished, leaving a flat blur — which is why v1 shipped a caveat saying so.

v2 rebuilds the refraction from primitives all three engines agree on, so there is no
per-engine branching left in the code. See [How the refraction works](#how-the-refraction-works).

## Features

- Real edge refraction — convex-lens bending, not just blur
- Identical output on Chromium, WebKit and Gecko
- Four refraction profiles (`standard`, `polar`, `prominent`, `shader`)
- Configurable frost, saturation, chromatic aberration and elasticity
- Edges and highlights pick up the underlying light
- Arbitrary children, arbitrary padding, any corner radius
- Pointer-follow deformation on touch and mouse
- Graceful degradation: opaque glass when `backdrop-filter` is missing,
  honours `prefers-reduced-transparency`
- SSR safe

## Install

```bash
npm install liquid-glass-react
```

React 18+ is a peer dependency.

## Usage

### Basic

```tsx
import LiquidGlass from 'liquid-glass-react'

export default function App() {
  return (
    <LiquidGlass>
      <div style={{ padding: 24 }}>
        <h2>Your content here</h2>
        <p>This will have the liquid glass effect</p>
      </div>
    </LiquidGlass>
  )
}
```

### Button

```tsx
<LiquidGlass
  displacementScale={64}
  blurAmount={0.1}
  saturation={130}
  aberrationIntensity={2}
  elasticity={0.35}
  cornerRadius={100}
  padding="8px 16px"
  onClick={() => console.log('clicked')}
>
  <span style={{ color: '#fff', fontWeight: 500 }}>Click Me</span>
</LiquidGlass>
```

### Following a larger area

Pass `mouseContainer` so the glass reacts to the pointer anywhere in a parent element:

```tsx
import { useRef } from 'react'

export default function App() {
  const containerRef = useRef<HTMLDivElement>(null)

  return (
    <div ref={containerRef} style={{ width: '100%', height: '100vh' }}>
      <LiquidGlass
        mouseContainer={containerRef}
        elasticity={0.3}
        style={{ position: 'fixed', top: '50%', left: '50%' }}
      >
        <div style={{ padding: 24 }}>
          <h2>Responds to the pointer anywhere in the container</h2>
        </div>
      </LiquidGlass>
    </div>
  )
}
```

### Positioning

v1 always applied `position: relative; top: 50%; left: 50%; transform: translate(-50%, -50%)`,
which misplaced the element inside flex/grid containers. v2 only does that when you
actually opt in:

| You pass | Behaviour |
|---|---|
| `style={{ position: 'absolute' \| 'fixed' }}` or `top` / `left` | Centred with `translate(-50%, -50%)`, same as v1 |
| Nothing | Normal document flow; `transform` carries only the elastic deformation |

## Props

All props are optional except `children`.

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `children` | `React.ReactNode` | — | Content rendered inside the glass |
| `displacementScale` | `number` | `70` | Refraction intensity (0–220). Drives both rim width and lens magnification |
| `blurAmount` | `number` | `0.0625` | Frost level (0–1). Multiplied by 32 internally, so `0.25` ≈ 8px blur |
| `saturation` | `number` | `140` | `backdrop-filter` saturation, in percent |
| `aberrationIntensity` | `number` | `2` | Chromatic aberration (0–20) |
| `elasticity` | `number` | `0.15` | Pointer-follow deformation (0 = rigid) |
| `cornerRadius` | `number` | `999` | Border radius in px |
| `padding` | `string` | `"24px 32px"` | CSS padding |
| `className` | `string` | `""` | Extra classes |
| `style` | `React.CSSProperties` | — | Extra inline styles |
| `overLight` | `boolean` | `false` | Invert the tint for light backgrounds |
| `mode` | `"standard" \| "polar" \| "prominent" \| "shader"` | `"standard"` | Refraction profile. `shader` shares the `standard` curve in v2 — the old canvas displacement-map path was Chromium-only |
| `onClick` | `() => void` | — | Makes the glass pressable |
| `mouseContainer` | `RefObject<HTMLElement \| null>` | `null` | Track the pointer on a parent instead of the glass itself |
| `globalMousePos` | `{ x: number; y: number }` | — | Drive the effect from your own pointer state |
| `mouseOffset` | `{ x: number; y: number }` | — | Fine-grained offset for the border highlight |
| `disableElastic` | `boolean` | `false` | Turn off deformation (long lists, low-end devices) |
| `respectReducedTransparency` | `boolean` | `true` | Fall back to opaque glass under `prefers-reduced-transparency` |
| `opaque` | `boolean` | `false` | Force opaque glass; applied automatically when `backdrop-filter` is unavailable |

## Migration from 1.x

Three behaviour changes, all intentional:

1. **Positioning.** v2 no longer forces `translate(-50%, -50%)` unless you set
   `position` / `top` / `left`. If you relied on the implicit centring, add
   `style={{ position: 'fixed', top: '50%', left: '50%' }}` — or drop it, if the element
   was meant to sit in flow.
2. **`displacementScale` means something different.** v1 mapped it to
   `feDisplacementMap`'s pixel scale; v2 maps it to rim width + magnification. The
   default `70` keeps a similar feel, but the rim is wider and more visible than before.
   If it reads too strong, try `40`–`50`.
3. **`mode="shader"` no longer uses a canvas displacement map.** It now follows the
   `standard` curve so all engines render it identically. `src/shader-utils.ts` is kept
   for reference but is not imported at runtime.

`shader-utils.ts` and `utils.ts` remain in the package so nothing importing them breaks.

## How the refraction works

The whole effect is five stacked layers inside a `border-radius` + `overflow: hidden` shell:

| Layer | Job |
|---|---|
| `.lg-frost` | `backdrop-filter: blur() saturate()` — the frosted body |
| `.lg-lens` | `backdrop-filter` + `scale()` + a four-way gradient mask — the rim refraction |
| `.lg-disp.r` / `.b` | Two inversely offset inner strokes, `mix-blend-mode: screen` — chromatic aberration |
| `.lg-sheen` | Top gradient + inset shadows — glass thickness and specular highlight |
| `.lg-glow` | Hover / press highlight |

The lens layer is the interesting one:

```css
.lg-lens {
  position: absolute;
  inset: 0;
  backdrop-filter: blur(0px) saturate(172%) brightness(1.10);
  transform: scale(1.15);
  mask-image:
    linear-gradient(to bottom, #000 0 52%, transparent 100%),
    linear-gradient(to top,    #000 0 52%, transparent 100%),
    linear-gradient(to right,  #000 0 52%, transparent 100%),
    linear-gradient(to left,   #000 0 52%, transparent 100%);
  mask-size: 100% var(--ring), 100% var(--ring), var(--ring) 100%, var(--ring) 100%;
  mask-position: 0 0, 0 100%, 0 0, 100% 0;
  mask-repeat: no-repeat;
}
```

`backdrop-filter` samples the element's layout box **before** the transform, so `scale`
only affects painting. The rim therefore shows a magnified, pushed-out copy of the
background — a convex lens. Four gradients unioned together give a rectangular ring;
`border-radius` clips the outer contour, which is why the rim is naturally wider across
rounded corners, the way thick glass behaves.

Rim width and magnification both derive from `displacementScale` and the element's short
side, so a card and a pill look consistent instead of one drowning the other.

## Engine pitfalls

Three things cost real debugging time. They are documented here so nobody rediscovers
them the hard way.

**1. The mask must live on the backdrop element itself.**
With a masked *ancestor*, Chrome silently skips the child's `backdrop-filter`. Measured
on the same card: mask on a wrapper → 0.0% pixel difference vs. the no-lens baseline;
mask on the lens itself → 87.6%.

**2. The mask must be a CSS gradient.**
An SVG data-URI mask forces offscreen rasterisation and kills backdrop sampling
outright. Related trap: writing `url("data:…,<svg xmlns="…">")` with double quotes closes
the string at the first attribute and voids the mask with no console error.

**3. `mask-composite` has no portable spelling.**
Safari only honours `-webkit-mask-composite: xor`; Chrome and Firefox want
`mask-composite: exclude`; and the `mask` shorthand resets the property, so declaration
order matters. The refraction rim sidesteps all of it by unioning four gradients.
The 1.5px border ring still uses the composite trick, with both spellings written.

Smaller things fixed on the way through:

- `useId()` yields `:r1:` in React 18, which the CSS parser rejects inside `url(#…)`
- reading `navigator` during render crashed SSR
- every `mousemove` triggered a React re-render — now rAF-throttled with direct style writes
- Safari leaked the backdrop past rounded corners
- only `mousemove` was bound, so touch devices did nothing
- the glass rendered fully transparent without `backdrop-filter`

## Verification

`scripts/verify-cross-engine.py` drives Playwright across real Blink, Gecko and WebKit:

```
[PASS] chromium: ring=36.3 lens=1.1525 band_white=0.2069 center=0.0
[PASS] firefox:  ring=36.3 lens=1.1525 band_white=0.2069 center=0.0
[PASS] webkit:   ring=36.3 lens=1.1525 band_white=0.2069 center=0.0

geometry consistency: ring spread=0.00px, lens spread=0.0000 -> identical
```

Reproduce:

```bash
pip install playwright pillow numpy
python -m playwright install chromium firefox webkit
python -m playwright install-deps webkit      # Linux only
python scripts/verify-cross-engine.py
```

The script renders `examples/cross-engine.html`, then asserts three things: no runtime
errors, `--lg-ring` / `--lg-lens` identical across engines, and the four-way mask keeps
the rim while punching out the centre.

That third check is GPU-independent on purpose. Headless Gecko and WebKit have no
compositor, so they do not render `backdrop-filter` sampling at all — checking blur would
be untestable there. Swapping the lens layer for a striped background instead proves the
*geometry* is right on all three engines; `CSS.supports('backdrop-filter', …)` returns
true everywhere, and real Safari 9+ / Firefox 103+ composite it normally.

## Limitations

This is a geometric approximation, not per-pixel displacement. It cannot reproduce a
custom displacement map — bending one corner, say, or an asymmetric profile.

The rim scales with the short side, so a 42px pill gets roughly an 8px rim and reads
subtler than a large card. That matches how thin glass actually behaves, but it does mean
tiny elements will look closer to plain frosted glass.

`backdrop-filter` needs a compositing layer. In the rare case where an ancestor also sets
`transform` with `will-change`, sampling can shift by a pixel or two — an engine-level
issue, not something this component can control.

## License

MIT
