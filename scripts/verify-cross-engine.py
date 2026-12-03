#!/usr/bin/env python3
"""
三引擎验收（Blink / Gecko / WebKit）

headless 的 Gecko 与 WebKit 没有 GPU 合成，不渲染 backdrop-filter 的采样结果，
因此不能靠「磨砂是否变模糊」来判定。改用三条与 GPU 无关的硬证据：

  1. 运行时无异常，引擎识别正确
  2. 折射几何在三个引擎里数值一致（--lg-ring / --lg-lens 来自同一套计算）
  3. mask 结构正确：4 层 linear-gradient，且确实把内容限制在边缘环内
     （把 lens 层换成条纹背景后，中心必须被挖空、环内必须有内容）

第 3 条同时证明了「即使 backdrop 不渲染，几何层本身在三引擎里也是对的」。
"""
import json, os, sys, pathlib
import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
URL = (ROOT / "examples" / "cross-engine.html").as_uri()
OUT = pathlib.Path(os.environ.get("SHOTS_DIR", "/tmp/lg-cross-engine-shots"))
OUT.mkdir(exist_ok=True)

CARD = "#row-card .lg-shell"

INJECT_STRIPES = """() => {
  document.querySelectorAll('.lg-lens').forEach(el => {
    el.style.backdropFilter = 'none';
    el.style.webkitBackdropFilter = 'none';
    // 关掉 scale，否则放大会把环内内容推出可视区，测到的就不是 mask 几何了
    el.style.transform = 'none';
    el.style.backgroundImage =
      'repeating-linear-gradient(90deg, #fff 0 3px, #000 3px 14px)';
  });
  document.querySelectorAll('.lg-frost, .lg-sheen, .lg-disp, .lg-border, .lg-glow')
    .forEach(e => e.style.display = 'none');
  const bg = document.querySelector('.bg'); if (bg) bg.style.display = 'none';
  document.body.style.background = '#000';
  // 用 visibility 而非 display：display:none 会让 shell 塌陷，ring 跟着变小
  document.querySelectorAll('.lg-content').forEach(e => e.style.visibility = 'hidden');
}"""


def launch(p, name):
    if name == "chromium":
        return p.chromium.launch(executable_path="/usr/bin/chromium")
    return getattr(p, name).launch()


def run(p, name):
    out = {"engine": name, "errors": []}
    b = launch(p, name)
    page = b.new_page(viewport={"width": 1280, "height": 900}, device_scale_factor=2)
    page.on("pageerror", lambda e: out["errors"].append(str(e)))
    page.on("console", lambda m: out["errors"].append("console:" + m.text) if m.type == "error" else None)
    page.goto(URL)
    page.wait_for_timeout(800)

    out["caps"] = page.evaluate("(() => { const c = window.__lgx.caps; return {"
                               "name: c.name, isGecko: c.isGecko, isWebKit: c.isWebKit, isBlink: c.isBlink,"
                               "bd: c.bd, bdWk: c.bdWk}; })()")
    out["count"] = page.evaluate("window.__lgx.glasses.length")

    # 几何一致性
    out["geom"] = page.evaluate("""() => {
      const g = window.__lgx.glasses[window.__lgx.glasses.length - 1];
      const r = g.rect;
      const geo = window.__lgx.refractGeometry(r.width, r.height);
      return {
        w: Math.round(r.width), h: Math.round(r.height),
        ring: +geo.ring.toFixed(2), lens: +geo.lens.toFixed(4),
        cssRing: getComputedStyle(g.root).getPropertyValue('--lg-ring').trim(),
        cssLens: getComputedStyle(g.root).getPropertyValue('--lg-lens').trim(),
        maskLayers: (getComputedStyle(g.lens).maskImage.match(/linear-gradient/g) || []).length,
        maskSize: getComputedStyle(g.lens).maskSize,
        lensBd: getComputedStyle(g.lens).backdropFilter,
        lensTf: getComputedStyle(g.lens).transform,
      };
    }""")

    # 几何证据：注入条纹背景，看环内是否有内容、中心是否被挖空
    box = page.locator(CARD).last.bounding_box()
    clip = {"x": box["x"], "y": box["y"], "width": box["width"], "height": box["height"]}
    page.evaluate(INJECT_STRIPES)
    page.wait_for_timeout(400)
    path = OUT / f"geo2-{name}.png"
    page.screenshot(path=str(path), clip=clip)
    im = np.asarray(Image.open(path).convert("L"), dtype=np.float32)
    h, w = im.shape
    center = im[int(h * 0.4):int(h * 0.6), int(w * 0.4):int(w * 0.6)]
    band = im[0:int(h * 0.1), int(w * 0.25):int(w * 0.75)]
    out["center_mean"] = round(float(center.mean()), 2)
    out["band_white"] = round(float((band > 200).mean()), 4)
    b.close()
    return out


def main():
    res = []
    with sync_playwright() as p:
        for name in ("chromium", "firefox", "webkit"):
            try:
                res.append(run(p, name))
            except Exception as e:
                res.append({"engine": name, "errors": [f"FAILED: {e!r}"]})
    print(json.dumps(res, indent=1, ensure_ascii=False))

    print("\n=== 判定 ===")
    ok = True
    geoms = []
    for r in res:
        if r.get("errors"):
            ok = False
            print(f"[FAIL] {r['engine']}: {r['errors']}")
            continue
        g = r["geom"]
        checks = {
            "mask 4 层": g["maskLayers"] == 4,
            "环内有内容": r["band_white"] > 0.05,
            "中心被挖空": r["center_mean"] < 12,
            "backdrop 声明保留": "saturate" in g["lensBd"],
            "透镜已缩放": g["lensTf"] != "none",
        }
        bad = [k for k, v in checks.items() if not v]
        geoms.append((r["engine"], g["ring"], g["lens"]))
        if bad:
            ok = False
            print(f"[FAIL] {r['engine']}: 未通过 {bad} | {g}")
        else:
            print(f"[PASS] {r['engine']}: ring={g['ring']} lens={g['lens']} "
                  f"band_white={r['band_white']} center={r['center_mean']}")

    # 三引擎几何必须一致
    if len(geoms) == 3:
        rings = [x[1] for x in geoms]
        lenses = [x[2] for x in geoms]
        ring_spread = max(rings) - min(rings)
        lens_spread = max(lenses) - min(lenses)
        same = ring_spread < 1.0 and lens_spread < 0.01
        print(f"\n几何一致性: ring 极差={ring_spread:.2f}px, lens 极差={lens_spread:.4f} -> "
              f"{'一致' if same else '不一致'}")
        ok = ok and same

    print("\nRESULT:", "PASS" if ok else "FAIL")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
