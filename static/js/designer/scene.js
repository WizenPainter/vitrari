/**
 * Shared "scene model" for the glass designer.
 *
 * buildScene() turns the designer's editable state (glass + works/holes + paint)
 * into a fully-resolved, renderer-agnostic description in millimetre space:
 * every outline, cutout, dimension and label is positioned ONCE here. Both the
 * live canvas renderer and the SVG print/export renderer consume the exact same
 * scene, which is what guarantees "what you print is what you see".
 *
 * Coordinate system (matches the rest of the designer): millimetres, Y=0 at the
 * bottom, Y increasing upward.
 *
 * Exposed as the global `DesignerScene`.
 */
(function (global) {
  "use strict";

  /** Compute polygon bounding box. */
  function bboxOf(points) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
  }

  /** Resolve the glass outline into points + per-side metadata + bbox. */
  function resolveOutline(outlinePoints, glass) {
    const points = outlinePoints.slice();
    const n = points.length;

    // Centroid (for outward side normals).
    let cx = 0,
      cy = 0;
    for (const p of points) {
      cx += p.x;
      cy += p.y;
    }
    cx /= n || 1;
    cy /= n || 1;

    const sides = [];
    for (let i = 0; i < n; i++) {
      const p1 = points[i];
      const p2 = points[(i + 1) % n];
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const length = Math.hypot(dx, dy);
      const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
      // Outward normal = direction from centroid toward the side midpoint.
      let nx = mid.x - cx;
      let ny = mid.y - cy;
      const nlen = Math.hypot(nx, ny) || 1;
      nx /= nlen;
      ny /= nlen;
      sides.push({ index: i, p1, p2, length, mid, normal: { x: nx, y: ny } });
    }

    return { points, sides, bbox: bboxOf(points), centroid: { x: cx, y: cy } };
  }

  /**
   * Cast rays from a point in the 4 axis directions and find the nearest
   * outline edge crossing. Returns {left,right,bottom,top} positions in mm.
   * Falls back to the bounding box when no crossing is found.
   */
  function nearestEdges(outline, px, py) {
    const pts = outline.points;
    const n = pts.length;
    const bb = outline.bbox;
    let left = bb.minX,
      right = bb.maxX,
      bottom = bb.minY,
      top = bb.maxY;
    let leftFound = false,
      rightFound = false,
      botFound = false,
      topFound = false;

    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      // Horizontal ray (constant y = py): find x crossings.
      if ((a.y <= py && b.y >= py) || (a.y >= py && b.y <= py)) {
        const t = (py - a.y) / (b.y - a.y || 1e-9);
        const x = a.x + t * (b.x - a.x);
        if (x <= px && (!leftFound || x > left)) {
          left = x;
          leftFound = true;
        }
        if (x >= px && (!rightFound || x < right)) {
          right = x;
          rightFound = true;
        }
      }
      // Vertical ray (constant x = px): find y crossings.
      if ((a.x <= px && b.x >= px) || (a.x >= px && b.x <= px)) {
        const t = (px - a.x) / (b.x - a.x || 1e-9);
        const y = a.y + t * (b.y - a.y);
        if (y <= py && (!botFound || y > bottom)) {
          bottom = y;
          botFound = true;
        }
        if (y >= py && (!topFound || y < top)) {
          top = y;
          topFound = true;
        }
      }
    }
    return { left, right, bottom, top };
  }

  /**
   * Translate + mirror a works-library primitive list from its local frame
   * (centred on 0,0) to the placed anchor (ax,ay). Returns {items, bbox}.
   */
  function placeItems(items, ax, ay, mirror) {
    const sx = mirror && mirror.h ? -1 : 1;
    const sy = mirror && mirror.v ? -1 : 1;
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    const eat = (x, y) => {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    };
    const tx = (x) => ax + x * sx;
    const ty = (y) => ay + y * sy;

    const out = items.map((it) => {
      if (it.t === "circle") {
        const c = { t: "circle", cx: tx(it.cx), cy: ty(it.cy), r: it.r };
        eat(c.cx - it.r, c.cy - it.r);
        eat(c.cx + it.r, c.cy + it.r);
        return c;
      }
      if (it.t === "ring") {
        const c = { t: "ring", cx: tx(it.cx), cy: ty(it.cy), r: it.r, rInner: it.rInner };
        eat(c.cx - it.r, c.cy - it.r);
        eat(c.cx + it.r, c.cy + it.r);
        return c;
      }
      if (it.t === "rect") {
        // bottom-left origin; mirroring may flip the corner, normalise.
        const x0 = tx(it.x),
          x1 = tx(it.x + it.w);
        const y0 = ty(it.y),
          y1 = ty(it.y + it.h);
        const r = {
          t: "rect",
          x: Math.min(x0, x1),
          y: Math.min(y0, y1),
          w: Math.abs(x1 - x0),
          h: Math.abs(y1 - y0),
        };
        eat(r.x, r.y);
        eat(r.x + r.w, r.y + r.h);
        return r;
      }
      if (it.t === "slot") {
        const c = {
          t: "slot",
          cx: tx(it.cx),
          cy: ty(it.cy),
          length: it.length,
          width: it.width,
          vertical: it.vertical,
        };
        const hw = (it.vertical ? it.width : it.length) / 2;
        const hh = (it.vertical ? it.length : it.width) / 2;
        eat(c.cx - hw, c.cy - hh);
        eat(c.cx + hw, c.cy + hh);
        return c;
      }
      // poly
      const points = it.points.map((p) => {
        const q = { x: tx(p.x), y: ty(p.y) };
        eat(q.x, q.y);
        return q;
      });
      return { t: "poly", points };
    });

    if (!isFinite(minX)) {
      minX = maxX = ax;
      minY = maxY = ay;
    }
    return { items: out, bbox: { minX, minY, maxX, maxY } };
  }

  /**
   * Resolve a single work (hole/cutout) into render-ready geometry primitives
   * in mm-space plus its center and bounding box.
   *
   * Phase 1 adapter: understands the legacy hole shapes
   * (circle, taladro, rectangle, avellanado, clip). The parametric works library
   * (Phase 5) plugs in here by providing geometry for new templateIds.
   */
  function resolveWork(hole, index, glass, selected) {
    const base = {
      id: hole.id != null ? hole.id : "w" + index,
      index,
      shape: hole.shape,
      selected: !!selected,
      herrajeId: hole.herrajes_herraje_id || hole.herrajeId || null,
      raw: hole,
    };

    switch (hole.shape) {
      case "circle":
      case "taladro": {
        const r = (hole.diameter || 0) / 2;
        return Object.assign(base, {
          center: { x: hole.x, y: hole.y },
          dimRef: "center", // round holes are located to their centre
          geom: {
            kind: hole.shape === "taladro" ? "drill" : "circle",
            cx: hole.x,
            cy: hole.y,
            r,
          },
          bbox: { minX: hole.x - r, minY: hole.y - r, maxX: hole.x + r, maxY: hole.y + r },
          size: { d: hole.diameter || 0 },
        });
      }
      case "avellanado": {
        const r = (hole.diameter || 0) / 2;
        const rInner = (hole.holeDiameter || 0) / 2;
        return Object.assign(base, {
          center: { x: hole.x, y: hole.y },
          dimRef: "center",
          geom: { kind: "ring", cx: hole.x, cy: hole.y, r, rInner },
          bbox: { minX: hole.x - r, minY: hole.y - r, maxX: hole.x + r, maxY: hole.y + r },
          size: { d: hole.diameter || 0, dInner: hole.holeDiameter || 0 },
        });
      }
      case "rectangle": {
        const w = hole.width || 0;
        const h = hole.height || 0;
        // (x,y) is the bottom-left corner.
        return Object.assign(base, {
          center: { x: hole.x + w / 2, y: hole.y + h / 2 },
          dimRef: "edge", // cutouts are located to their near edge
          geom: { kind: "rect", x: hole.x, y: hole.y, w, h },
          bbox: { minX: hole.x, minY: hole.y, maxX: hole.x + w, maxY: hole.y + h },
          size: { w, h },
        });
      }
      case "clip": {
        const w = hole.width || 0;
        const depth = hole.depth || 0;
        const distLeft = hole.x;
        const distRight = glass.width - hole.x;
        const distBottom = hole.y;
        const distTop = glass.height - hole.y;
        const min = Math.min(distLeft, distRight, distBottom, distTop);
        let p1, p2, tip;
        if (min === distLeft) {
          p1 = { x: 0, y: hole.y + w / 2 };
          p2 = { x: 0, y: hole.y - w / 2 };
          tip = { x: depth, y: hole.y };
        } else if (min === distRight) {
          p1 = { x: glass.width, y: hole.y + w / 2 };
          p2 = { x: glass.width, y: hole.y - w / 2 };
          tip = { x: glass.width - depth, y: hole.y };
        } else if (min === distBottom) {
          p1 = { x: hole.x - w / 2, y: 0 };
          p2 = { x: hole.x + w / 2, y: 0 };
          tip = { x: hole.x, y: depth };
        } else {
          p1 = { x: hole.x - w / 2, y: glass.height };
          p2 = { x: hole.x + w / 2, y: glass.height };
          tip = { x: hole.x, y: glass.height - depth };
        }
        const poly = [p1, tip, p2];
        return Object.assign(base, {
          center: { x: hole.x, y: hole.y },
          dimRef: "edge",
          geom: { kind: "clip", points: poly },
          bbox: bboxOf(poly),
          size: { w, depth },
        });
      }
      case "work": {
        // Parametric work from the works library (Phase 5).
        const lib = global.WORKS_LIBRARY || {};
        const tpl = lib[hole.templateId];
        const mirror = hole.mirror || { h: false, v: false };
        let items = [];
        if (tpl) {
          const res = tpl.generate(hole.params || {}, mirror, glass) || {};
          items = res.items || [];
        }
        const placed = placeItems(items, hole.x, hole.y, mirror);
        // Works made only of round holes (drill, standoff, cylinder, TV
        // pass-through, pull pairs, countersink) are located to their centre;
        // everything else (rectangular cutouts, notches, slots) to the near edge.
        const circularOnly =
          placed.items.length > 0 &&
          placed.items.every((it) => it.t === "circle" || it.t === "ring");
        return Object.assign(base, {
          templateId: hole.templateId,
          params: hole.params || {},
          mirror,
          center: { x: hole.x, y: hole.y },
          dimRef: circularOnly ? "center" : "edge",
          geom: { kind: "group", items: placed.items },
          bbox: placed.bbox,
          size: {},
        });
      }
      default: {
        // Unknown shape: render a small marker so it is never silently dropped.
        return Object.assign(base, {
          center: { x: hole.x || 0, y: hole.y || 0 },
          dimRef: "center",
          geom: { kind: "circle", cx: hole.x || 0, cy: hole.y || 0, r: 5 },
          bbox: { minX: hole.x - 5, minY: hole.y - 5, maxX: hole.x + 5, maxY: hole.y + 5 },
          size: {},
        });
      }
    }
  }

  /**
   * Signature that identifies works as "the same" (same type + same specs),
   * so identical notches share one legend number. Orientation/position and
   * mirroring are intentionally ignored — only the cut specification matters.
   */
  function workSignature(work) {
    const r = (n) => Math.round(n || 0);
    const raw = work.raw || {};
    switch (work.shape) {
      case "circle":
        return "circle|" + r(raw.diameter);
      case "taladro":
        return "taladro|" + r(raw.diameter);
      case "avellanado":
        return "avellanado|" + r(raw.diameter) + "/" + r(raw.holeDiameter);
      case "rectangle":
        return "rect|" + r(raw.width) + "x" + r(raw.height);
      case "clip":
        return "clip|" + r(raw.width) + "x" + r(raw.depth);
      case "work": {
        const p = work.params || {};
        const keys = Object.keys(p).sort();
        return "work|" + work.templateId + "|" + keys.map((k) => k + r(p[k])).join(",");
      }
      default:
        return work.shape || "unknown";
    }
  }

  /** Human label for a work's type (legend heading). */
  function workTypeName(work) {
    switch (work.shape) {
      case "circle":
        return "Circular hole";
      case "taladro":
        return "Drill hole";
      case "avellanado":
        return "Countersink";
      case "rectangle":
        return "Rectangular cutout";
      case "clip":
        return "Edge clip";
      case "work": {
        const tpl = (global.WORKS_LIBRARY || {})[work.templateId];
        return tpl ? tpl.name : "Work";
      }
      default:
        return "Work";
    }
  }

  /** Spec string for a work (e.g. "Ø50 mm" or "W 25 · H 110 · R 3 mm"). */
  function workSpecLabel(work) {
    const r = (n) => Math.round(n || 0);
    const raw = work.raw || {};
    switch (work.shape) {
      case "circle":
      case "taladro":
        return "Ø" + r(raw.diameter) + " mm";
      case "avellanado":
        return "Ø" + r(raw.diameter) + " / Ø" + r(raw.holeDiameter) + " mm";
      case "rectangle":
        return r(raw.width) + " × " + r(raw.height) + " mm";
      case "clip":
        return r(raw.width) + " × " + r(raw.depth) + " mm (W×D)";
      case "work": {
        const tpl = (global.WORKS_LIBRARY || {})[work.templateId];
        const p = work.params || {};
        if (tpl) {
          return (
            tpl.params
              .map((pp) => pp.label + " " + r(p[pp.key] != null ? p[pp.key] : pp.def))
              .join(" · ") + " mm"
          );
        }
        return work.templateId || "";
      }
      default:
        return "";
    }
  }

  /**
   * Number the works: identical works (same signature) get the same number.
   * Sets `work.tag` on each and returns the legend entries in number order.
   */
  function tagWorks(works) {
    const sigToTag = {};
    const legend = [];
    let next = 1;
    works.forEach((w) => {
      const sig = workSignature(w);
      if (sigToTag[sig] == null) {
        sigToTag[sig] = next++;
        legend.push({
          tag: sigToTag[sig],
          signature: sig,
          typeName: workTypeName(w),
          label: workSpecLabel(w),
          work: w,
          count: 1,
        });
      } else {
        const e = legend.find((l) => l.signature === sig);
        if (e) e.count++;
      }
      w.tag = sigToTag[sig];
    });
    return legend;
  }

  /**
   * Build the complete scene.
   *
   * @param {object} state
   *   - glass: {width,height,thickness,type,cpb,shape}
   *   - outlinePoints: [{x,y}] already flipped, glass coords
   *   - works: array of legacy hole objects
   *   - paint: array of paint areas
   *   - selectedIndex: index of selected work (or -1)
   * @param {object} opts
   *   - scale: live mm->px scale (used to size dimension labels consistently)
   *   - measureText: fn(text, fontPx)->pixel width
   *   - theme: theme tokens
   *   - showDims: boolean
   */
  function buildScene(state, opts) {
    opts = opts || {};
    const glass = state.glass;
    const outline = resolveOutline(state.outlinePoints, glass);
    // CPB (polished edge): null cpbSides = every side; else only listed sides.
    outline.sides.forEach((side) => {
      side.cpb =
        !!glass.cpb &&
        (!Array.isArray(glass.cpbSides) || glass.cpbSides.includes(side.index));
    });
    // Label each polished side only when the finish is mixed (some al corte).
    outline.cpbMixed =
      !!glass.cpb && outline.sides.some((sd) => !sd.cpb);

    const works = (state.works || []).map((h, i) =>
      resolveWork(h, i, glass, i === state.selectedIndex),
    );

    const scene = {
      glass: {
        width: glass.width,
        height: glass.height,
        thickness: glass.thickness,
        type: glass.type,
        cpb: glass.cpb,
        cpbSides: Array.isArray(glass.cpbSides) ? glass.cpbSides.slice() : null,
        shape: glass.shape,
      },
      outline,
      works,
      paint: (state.paint || []).map((p) => Object.assign({}, p)),
      dims: [],
    };

    // Number the works (identical specs share a number) for the legend + badges.
    scene.legend = tagWorks(scene.works);

    if (opts.showDims !== false && global.DesignerDimensions) {
      scene.dims = global.DesignerDimensions.layout(scene, opts);
    }

    return scene;
  }

  /**
   * Full mm bounding box of everything drawable in a scene — the part, every
   * work, and all dimension lines/leaders/labels. Used to fit the drawing into
   * the viewport (so dimensions never go offscreen) and to size the SVG export.
   */
  function sceneBounds(scene) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    const eat = (x, y) => {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    };
    scene.outline.points.forEach((p) => eat(p.x, p.y));
    scene.works.forEach((w) => {
      eat(w.bbox.minX, w.bbox.minY);
      eat(w.bbox.maxX, w.bbox.maxY);
    });
    (scene.dims || []).forEach((d) => {
      if (d.kind === "linear") {
        (d.ext || []).forEach((e) => {
          eat(e.x, e.y);
          eat(e.x2, e.y2);
        });
        eat(d.lineA.x, d.lineA.y);
        eat(d.lineB.x, d.lineB.y);
      }
      const hw = d.hitHalfW || 0;
      const hh = d.hitHalfH || 0;
      eat(d.textPos.x - hw, d.textPos.y - hh);
      eat(d.textPos.x + hw, d.textPos.y + hh);
    });
    if (!isFinite(minX)) {
      minX = minY = 0;
      maxX = maxY = 1;
    }
    return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
  }

  global.DesignerScene = {
    buildScene,
    resolveOutline,
    resolveWork,
    nearestEdges,
    bboxOf,
    sceneBounds,
    workSignature,
    workTypeName,
    workSpecLabel,
    tagWorks,
  };
})(typeof window !== "undefined" ? window : this);
