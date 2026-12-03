# Liquid Glass React

Apple's Liquid Glass effect for React.

Card Example              |  Button Example
:-------------------------:|:-------------------------:
![](https://github.com/rdev/liquid-glass-react/raw/master/assets/card.png)  |  ![](https://github.com/rdev/liquid-glass-react/raw/master/assets/button.png)

## 🎬  Demo

[Click here](https://liquid-glass.maxrovensky.com) to see it in action!

![project liquid gif](./assets/project-liquid.gif)

## ✨ Features

- Proper edgy bending and refraction
- Multiple refraction modes
- Configurable frosty level
- Supports arbitrary child elements
- Configurable paddings
- Correct hover and click effects
- Edges and highlights take on the underlying light like Apple's does
- Configurable chromatic aberration
- Configurable elasticity, to mimic Apple's "liquid" feel

> **✅ Cross-engine:** works on Chrome, Safari and Firefox. The refraction is built from
> `backdrop-filter` sampling plus a scaled, gradient-masked lens layer — no Blink-only
> compositing tricks. See [Cross-engine notes](#cross-engine-notes).

## 🚀 Usage

### Installation

```bash
npm install liquid-glass-react
```

### Basic Usage

```tsx
import LiquidGlass from 'liquid-glass-react'

function App() {
  return (
    <LiquidGlass>
      <div className="p-6">
        <h2>Your content here</h2>
        <p>This will have the liquid glass effect</p>
      </div>
    </LiquidGlass>
  )
}
```

### Button Example

```tsx
<LiquidGlass
  displacementScale={64}
  blurAmount={0.1}
  saturation={130}
  aberrationIntensity={2}
  elasticity={0.35}
  cornerRadius={100}
  padding="8px 16px"
  onClick={() => console.log('Button clicked!')}
>
  <span className="text-white font-medium">Click Me</span>
</LiquidGlass>
```

### Mouse Container Example

When you want the glass effect to respond to mouse movement over a larger area (like a parent container), use the `mouseContainer` prop:

```tsx
function App() {
  const containerRef = useRef<HTMLDivElement>(null)

  return (
    <div ref={containerRef} className="w-full h-screen bg-image">
      <LiquidGlass
        mouseContainer={containerRef}
        elasticity={0.3}
        style={{ position: 'fixed', top: '50%', left: '50%' }}
      >
        <div className="p-6">
          <h2>Glass responds to mouse anywhere in the container</h2>
        </div>
      </LiquidGlass>
    </div>
  )
}
```

## Props

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `children` | `React.ReactNode` | - | The content to render inside the glass container |
| `displacementScale` | `number` | `70` | Controls the intensity of the displacement effect |
| `blurAmount` | `number` | `0.0625` | Controls the blur/frosting level |
| `saturation` | `number` | `140` | Controls color saturation of the glass effect |
| `aberrationIntensity` | `number` | `2` | Controls chromatic aberration intensity |
| `elasticity` | `number` | `0.15` | Controls the "liquid" elastic feel (0 = rigid, higher = more elastic) |
| `cornerRadius` | `number` | `999` | Border radius in pixels |
| `className` | `string` | `""` | Additional CSS classes |
| `padding` | `string` | - | CSS padding value |
| `style` | `React.CSSProperties` | - | Additional inline styles |
| `overLight` | `boolean` | `false` | Whether the glass is over a light background |
| `onClick` | `() => void` | - | Click handler |
| `mouseContainer` | `React.RefObject<HTMLElement \| null> \| null` | `null` | Container element to track mouse movement on (defaults to the glass component itself) |
| `mode` | `"standard" \| "polar" \| "prominent" \| "shader"` | `"standard"` | Refraction mode for different visual effects. `shader` is the most accurate but not the most stable. |
| `disableElastic` | `boolean` | `false` | Turn off the pointer-follow deformation (long lists / low-end devices) |
| `respectReducedTransparency` | `boolean` | `true` | Honour `prefers-reduced-transparency` by falling back to opaque glass |
| `opaque` | `boolean` | `false` | Force opaque glass. Applied automatically when `backdrop-filter` is unavailable |
| `globalMousePos` | `{ x: number; y: number }` | - | Global mouse position coordinates for manual control |
| `mouseOffset` | `{ x: number; y: number }` | - | Mouse position offset for fine-tuning positioning |

## Cross-engine notes

v1 put the whole effect on one line:

```tsx
filter: isFirefox ? null : `url(#${filterId})`,   // SVG feDisplacementMap
backdropFilter: `blur(...) saturate(...)`,
```

That relies on a **Blink-private compositing order**: sample the backdrop, then run the
element's own SVG filter over that sample. WebKit drops the backdrop sample as soon as
`filter` is set, and Gecko ignores `filter: url(...)` for backdrop entirely — the
displacement layer vanished and Safari/Firefox were left with a plain blur.

v2 rebuilds the refraction from capabilities every engine implements:

```css
.lg-lens {                                  /* fills the container, only the rim survives */
  backdrop-filter: blur(0px) saturate(172%) brightness(1.10);
  transform: scale(1.15);                   /* samples the pre-transform layout box */
  mask-image:
    linear-gradient(to bottom, #000 0 52%, transparent 100%),
    linear-gradient(to top,    #000 0 52%, transparent 100%),
    linear-gradient(to right,  #000 0 52%, transparent 100%),
    linear-gradient(to left,   #000 0 52%, transparent 100%);
  mask-size: 100% var(--ring), 100% var(--ring), var(--ring) 100%, var(--ring) 100%;
  mask-position: 0 0, 0 100%, 0 0, 100% 0;
}
```

`backdrop-filter` samples the element's layout box *before* the transform, so `scale`
only affects painting. The rim therefore shows a magnified, pushed-out copy of the
background — a convex lens. Corners are clipped by `border-radius`, which is why the rim
is naturally wider around rounded corners.

### Three pitfalls worth knowing

1. **The mask must live on the backdrop element itself.** With a masked *ancestor*,
   Chrome skips the child's `backdrop-filter` entirely (measured: 0.0% pixel diff vs 87.6%).
2. **The mask must be a CSS gradient.** An SVG data-URI mask forces offscreen
   rasterisation and kills backdrop sampling outright. Quoting SVG attributes with `"`
   inside `url("…")` also closes the string early and silently voids the mask.
3. **`mask-composite` has no portable spelling.** Safari only honours
   `-webkit-mask-composite: xor`, Chrome/Firefox want `mask-composite: exclude`, and the
   `mask` shorthand resets it — so the refraction rim avoids it and unions four gradients.

### Verification

`verify.py` drives Playwright across Blink / Gecko / WebKit:

```
[PASS] chromium: ring=36.3 lens=1.1525 band_white=0.2069 center=0.0
[PASS] firefox:  ring=36.3 lens=1.1525 band_white=0.2069 center=0.0
[PASS] webkit:   ring=36.3 lens=1.1525 band_white=0.2069 center=0.0

geometry consistency: ring spread=0.00px, lens spread=0.0000 -> identical
```

To reproduce locally:

```bash
pip install playwright pillow numpy
python -m playwright install chromium firefox webkit
python -m playwright install-deps webkit      # Linux only
python scripts/verify-cross-engine.py
```

The script drives `examples/cross-engine.html` — open that file directly to play with
the parameters (the "降级对照 / fallback" toggle turns the lens layer off, which is what
Safari and Firefox used to get).

The ring/scale values come out identical on all three engines, and with a striped
stand-in for the backdrop the rim fills while the centre stays punched out — evidence
that the geometry layer is correct on Gecko and WebKit independently of GPU compositing.

### Scope

A geometric approximation, not per-pixel displacement — it cannot reproduce a custom
displacement map (e.g. bending a single corner). The rim width scales with the short
side, so small pills (42px tall) get a ~8px rim and read subtler than large cards, which
matches how thin glass actually behaves.

