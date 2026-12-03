/* Screen-space layout shared by captions and their pointer hit areas. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PlanetLabels = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function box(x, y, width, height, angle = 0) {
    const w = Math.abs(Math.cos(angle)) * width + Math.abs(Math.sin(angle)) * height;
    const h = Math.abs(Math.sin(angle)) * width + Math.abs(Math.cos(angle)) * height;
    return { x, y, angle, box: { x: x - w / 2, y: y - h / 2, w, h } };
  }

  function inside(box, frame) {
    return box.x >= frame.left && box.y >= frame.top &&
      box.x + box.w <= frame.right && box.y + box.h <= frame.bottom;
  }

  function overlaps(a, b, padding = 4) {
    return a.x < b.x + b.w + padding && a.x + a.w + padding > b.x &&
      a.y < b.y + b.h + padding && a.y + a.h + padding > b.y;
  }

  function positions(anchor, width, height, centered) {
    const { x, y } = anchor;
    const side = width / 2 + 7;
    const lift = height / 2 + 5;
    const beside = [box(x + side, y, width, height), box(x - side, y, width, height),
      box(x, y - lift, width, height), box(x, y + lift, width, height),
      box(x + side, y - lift, width, height), box(x - side, y - lift, width, height),
      box(x, y - height - 6, width, height), box(x, y + height + 6, width, height)];
    const center = box(x, y, width, height);
    center.centered = true;
    return centered ? [center, ...beside] : beside;
  }

  function alongPath(paths, width, height, frame) {
    // Prefer a clean, fairly straight stretch that is long enough for the name.
    for (const path of paths) {
      let distance = 0;
      const lengths = [0];
      for (let i = 1; i < path.length; i += 1) {
        const a = path[i - 1];
        const b = path[i];
        distance += Math.hypot(b.x - a.x, b.y - a.y);
        lengths.push(distance);
      }
      if (distance < width + 12) continue;
      const at = (value) => {
        for (let i = 1; i < path.length; i += 1) {
          if (lengths[i] < value || lengths[i] === lengths[i - 1]) continue;
          const t = (value - lengths[i - 1]) / (lengths[i] - lengths[i - 1]);
          const a = path[i - 1];
          const b = path[i];
          return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
        }
        return path[path.length - 1];
      };
      for (const fraction of [0.5, 0.34, 0.66]) {
        const middle = distance * fraction;
        if (middle < width / 2 || middle + width / 2 > distance) continue;
        const a = at(middle - width / 2);
        const b = at(middle + width / 2);
        let angle = Math.atan2(b.y - a.y, b.x - a.x);
        if (angle > Math.PI / 2) angle -= Math.PI;
        if (angle < -Math.PI / 2) angle += Math.PI;
        if (Math.abs(angle) > 0.96 || Math.hypot(b.x - a.x, b.y - a.y) < width * 0.88) continue;
        const center = at(middle);
        if (Math.hypot(center.x - (a.x + b.x) / 2, center.y - (a.y + b.y) / 2) > height / 2) continue;
        const label = box(center.x + Math.sin(angle) * height / 2,
          center.y - Math.cos(angle) * height / 2, width, height, angle);
        if (!inside(label.box, frame)) continue;
        label.along = true;
        return label;
      }
    }
    return null;
  }

  function choose(candidates, occupied, frame, avoid) {
    return candidates.find((item) => inside(item.box, frame) &&
      (!avoid || !occupied.some((other) => overlaps(item.box, other))));
  }

  return { box, positions, alongPath, choose };
});
