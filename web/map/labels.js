/* Annotation palette and screen-space layout shared by captions and hit areas. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PlanetLabels = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Moon/web/map/map.js LAYER_COLORS. Keep the keys so an exact match wins.
  const moon = {
    basin: '#e6b566', mare: '#86b3a8', crater: '#a8c6e8', lacus: '#8fc6cc',
    sinus: '#8fa8dc', palus: '#a9b47a', rima: '#e09a9a', vallis: '#c8a0d4',
    mons: '#dcc98a', dome: '#c9b98a', dorsum: '#bfa886', rupes: '#d4a179',
    catena: '#9aa8cc', promontorium: '#9ed4b4', statio: '#e9a86b', pit: '#9fd0c0',
    pyroclastic: '#d9a0b4', imp: '#bcd0a0', impact: '#f0c0a0', albedo: '#c9c9dc',
    lunar100: '#d9b8f2', libration: '#c7d8e6', other: '#b9bec9',
  };
  // Visual analogues only. Each IAU descriptor keeps its own filter and name.
  const palette = {
    chasma: moon.vallis, labyrinthus: moon.vallis,
    fossa: moon.rima, sulcus: moon.rima, linea: moon.rima, serpens: moon.rima,
    collis: moon.mons, mensa: moon.mons, tholus: moon.dome, farrum: moon.dome,
    scopulus: moon.rupes, lingula: moon.promontorium,
    cavus: moon.pit, patera: moon.pit, corona: moon.basin,
    planitia: moon.mare, vastitas: moon.mare, fluctus: moon.pyroclastic,
    facula: moon.albedo, macula: moon.albedo,
    // Distinct terrain types without close lunar counterparts.
    chaos: '#c3a8b8', labes: '#dfaf97', planum: '#d4bd9c', regio: '#a6baca',
    terra: '#c8bbad', tessera: '#b7acd1', unda: '#dbc39c',
    ...moon,
  };

  // Tsukikage disk view: the density slider controls both the label count
  // and the minimum projected feature radius. Keep units in screen pixels.
  function lunarLayout(short, area, typedFont, manualDensity) {
    const font = typedFont || Math.max(9, Math.min(28, Math.round(Math.max(160, short) * .01785) - 2));
    const budget = Math.max(1, Math.round(area / (font * font * 65)));
    const auto = budget <= 30 ? budget / 60 : .5 + ((budget - 30) / 270) ** (1 / 1.2);
    const density = manualDensity ?? Math.min(1, Math.round(auto * 100) / 100);
    const t = density <= .5 ? density * 2 : (density - .5) ** 1.2;
    const labels = Math.round(density <= .5 ? 30 * t : 30 + 270 * t);
    const floor = density <= .5 ? 4.5 - 3 * t : 1.5 - 1.35 * t;
    const scale = Math.max(.2, Math.min(8, short / 1000));
    return {font, density, labels, minRadius: Math.round(floor * 100) / 100 * scale, outlineRadius: 9 * scale};
  }

  const lunarBonus = {mons: 8, vallis: 6, rima: 6, rupes: 5, dorsum: 4, catena: 4, promontorium: 4};
  function lunarScore(kind, radius, font, priority, centre, lit) {
    return 40 * Math.log1p(radius / (12 * font / 13)) + (lunarBonus[kind] || 0)
      + (priority ? 16 : 0) + 6 * centre - (lit ? 0 : 8);
  }

  // Full-disk bands and weights from Tsukikage moonlib/annotations.py
  // (MIT, © 2026 10deg). A landmark's priority is independent of density.
  const lunarBands = [
    '风暴洋 雨海 澄海 静海 危海 丰富海 云海 湿海 冷海 酒海 哥白尼 第谷 克拉维斯 柏拉图 莫斯科海 智海 赫茨普龙 科罗廖夫 阿波罗 齐奥尔科夫斯基 薛定谔 冯·卡门 门捷列夫 伽罗瓦 加加林 庞加莱 普朗克 范德格喇夫',
    '汽海 岛海 虹湾 开普勒 阿利斯塔克 阿基米德 伽桑狄 托勒密 西奥菲勒斯 格里马尔迪 朗伦努斯 波西多尼乌斯 佩塔维厄斯 厄拉多塞 亚平宁山脉 阿尔卑斯月谷 南海 东海 莱布尼兹 费密 伯克霍夫 洛伦兹 朗道 史瓦西 巴斯德 奥本海默 达朗贝尔 塞曼 亥维赛 孤湖 普朗克月谷 薛定谔月谷',
    '知海 高加索山脉 阿尔卑斯山脉 阿尔泰峭壁 死湖 梦湖 中央湾 亚里士多德 席卡尔德 普罗克洛斯 赖纳伽马 让森 喜帕恰斯 毕达哥拉斯 巴伊 席勒 弗拉卡斯托罗 毛罗利科斯 洪堡 斯内利厄斯月谷 虹湾 康普顿 切比雪夫 罗兰 马赫 基勒 坎贝尔 米耳恩 哈尔克赫比 曼德尔施塔姆 约里奥 法布里 安东尼亚迪 罗什 科迪勒拉山脉 鲁克山脉',
  ].map(names => new Set(names.split(' ')));
  const reliefLandmarks = new Set('亚平宁山脉 虹湾 阿尔卑斯月谷 高加索山脉 阿尔卑斯山脉 阿尔泰峭壁 侏罗山脉 斯内利厄斯月谷 喀尔巴阡山脉 雷伊塔月谷 普朗克月谷 薛定谔月谷 科迪勒拉山脉 鲁克山脉 孤湖'.split(' '));
  const landmarkBonus = {'开普勒': 11, '阿利斯塔克': 8, '亚平宁山脉': 8, '柏拉图': 8, '西奥菲勒斯': 5, '虹湾': 4, '托勒密': 5, '格里马尔迪': 4, '阿基米德': 6, '齐奥尔科夫斯基': 9, '冯·卡门': 6};

  function lunarLandmark({feature, satellite, point}) {
    const {name_zh: name, diameter_km: diameter, class: group} = feature;
    if (!name || !/[一-鿿]/.test(name) || satellite || !diameter) return null;
    const index = lunarBands.findIndex(band => band.has(name));
    if (diameter < (index >= 0 ? 26 : group === 'crater' ? 75 : 120)) return null;
    if (index < 0 && ['rima','dorsum','catena','promontorium'].includes(group)) return null;
    const cosine = Math.max(0, point.depth || 0);
    return (index < 0 ? 0 : (3 - index) * 40) + 2 * Math.log2(1 + diameter)
      + (feature.priority ? 6 : 0) + (landmarkBonus[name] || 0) + (reliefLandmarks.has(name) ? 60 : 0)
      + 12 * cosine - (cosine < .17 ? 50 : 0);
  }

  function craterName(zh, en, suffix) {
    let name = zh.trim().replace(/坑$/, '').trimEnd();
    const letter = name.match(/[A-Z]{1,2}$/)?.[0];
    if (letter && en.trimEnd().endsWith(' ' + letter)) {
      const base = name.slice(0, -letter.length).trimEnd().replace(/坑$/, '').trimEnd();
      if (base) name = base + ' ' + letter;
    }
    return name + (suffix ? '坑' : '');
  }

  function lunarOrder(rows, overview, zoom) {
    if (overview) {
      const first = [], landmarks = [], detail = [];
      for (const row of rows) {
        if (row.selected || row.target || row.tags || row.landmark) first.push(row);
        else {
          row.rank = lunarLandmark(row);
          if (row.rank !== null) landmarks.push(row);
          else detail.push(row);
        }
      }
      landmarks.sort((a,b) => b.rank - a.rank);
      if (zoom <= 1.01) return first.concat(landmarks, detail);
      const local = [], rest = [];
      for (const row of detail) {
        const feature = row.feature;
        if (zoom >= 3 || (feature.name_zh && feature.diameter_km * zoom >= 60)) local.push(row);
        else rest.push(row);
      }
      return first.concat(landmarks, local, rest);
    }
    // The ordinary atlas alternates families after reserving maria.
    const first = [], seas = [], craters = [], other = [];
    for (const row of rows) {
      if (row.selected || row.target || row.tags || row.landmark || row.feature.class === 'mare') first.push(row);
      else if (row.region) seas.push(row);
      else if (row.kind === 'crater') craters.push(row);
      else other.push(row);
    }
    for (let i = 0; first.length < rows.length; i++) {
      if (seas[i]) first.push(seas[i]);
      if (craters[i]) first.push(craters[i]);
      if (other[i]) first.push(other[i]);
    }
    return first;
  }

  function classColour(cls) {
    if (Object.hasOwn(palette, cls.id)) return palette[cls.id];
    // Mercury uses descriptor codes such as AA, with "Crater, craters" in label_en.
    const term = (cls.label_en || '').split(',')[0].trim().toLowerCase();
    return Object.hasOwn(palette, term) ? palette[term] : cls.colour || moon.other;
  }

  function labelColours(kind, classColour, highlight, textColour, outlineColour) {
    // The catalogues have no satellite-letter class. Use Moon's main crater ink.
    const name = classColour && kind === 'crater' ? '#e6f4ff' : classColour || textColour;
    return {
      marker: classColour || textColour, rim: classColour || outlineColour,
      ink: highlight ? '#ffffff' : name, glow: name, highlight,
    };
  }

  // Display conventions only. Match the feature's own singular or plural
  // descriptor, never a word merely because it looks like a descriptor.
  const abbreviations = {
    catena: 'Ca.', cavus: 'Cv.', chaos: 'Cs.', chasma: 'Ch.', collis: 'Cl.',
    corona: 'Co.', dorsum: 'D.', facula: 'Fa.', farrum: 'Fr.', fluctus: 'Fl.',
    fossa: 'F.', labes: 'Lb.', labyrinthus: 'La.', linea: 'L.', lingula: 'Li.',
    macula: 'Ma.', mensa: 'Me.', mons: 'M.', palus: 'Pa.', patera: 'P.',
    planitia: 'Pl.', planum: 'Pm.', regio: 'Rg.', rupes: 'R.', scopulus: 'Sc.',
    serpens: 'Se.', sulcus: 'S.', terra: 'T.', tessera: 'Te.', tholus: 'Th.',
    unda: 'U.', vallis: 'V.', vastitas: 'Va.',
  };
  const marsSuffixes = {
    catena: '坑链', cavus: '洼地', chaos: '浑地', chasma: '峡谷', collis: '丘陵',
    crater: '坑', dorsum: '山脊', fluctus: '流地', fossa: '沟', labes: '滑坡',
    labyrinthus: '迷宫', lingula: '高原舌', macula: '暗斑', mensa: '方山',
    mons: '山脉', palus: '沼泽', patera: '碟形坑', planitia: '平原', planum: '高原',
    rupes: '峭壁', scopulus: '陡崖', serpens: '蛇曲', sulcus: '沟垄', terra: '高地',
    tholus: '穹丘', unda: '沙波', vallis: '谷', vastitas: '荒原',
  };
  const shortSuffixes = {
    chasma: '峡', collis: '丘', dorsum: '脊', mons: '山', planitia: '原', rupes: '崖',
  };
  const normalize = text => text.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();

  function displayForms(full, types, chinese) {
    const kind = types[0];
    const unchanged = { full, abbr: full, proper: full };
    if (chinese) {
      const suffix = kind === 'mons' && full.endsWith('山') ? '山' : marsSuffixes[kind];
      if (!suffix || !full.endsWith(suffix) || full.length < suffix.length + 2) return unchanged;
      const proper = full.slice(0, -suffix.length);
      return { full, abbr: proper + (shortSuffixes[kind] || suffix), proper };
    }
    const abbreviation = abbreviations[kind];
    const words = full.split(/\s+/);
    if (!abbreviation || words.length < 2) return unchanged;
    if (types.includes(normalize(words.at(-1)))) {
      const proper = words.slice(0, -1).join(' ');
      return { full, abbr: proper + ' ' + abbreviation, proper };
    }
    if (types.includes(normalize(words[0]))) {
      const proper = words.slice(1).join(' ');
      return { full, abbr: abbreviation + ' ' + proper, proper };
    }
    return unchanged;
  }

  function catalogueNames(features, bilingual) {
    const names = new Map();
    for (const feature of features) {
      const types = String(feature.kind || '').split(',').map(normalize);
      const en = String(feature.name_en || feature.name || '').trim();
      const zh = bilingual && String(feature.name_zh || '').trim();
      names.set(feature, {
        en: en && displayForms(en, types, false),
        zh: zh && zh !== en && displayForms(zh, types, true),
      });
    }
    // Resolve collisions across the whole planet, independent of zoom and filters.
    for (const lang of ['en', 'zh']) {
      const forms = Array.from(names.values(), row => row[lang]).filter(Boolean);
      for (const mode of ['abbr', 'proper']) {
        const counts = new Map();
        for (const form of forms) {
          const key = normalize(form[mode]);
          counts.set(key, (counts.get(key) || 0) + 1);
        }
        for (const form of forms) {
          if (counts.get(normalize(form[mode])) > 1) {
            form[mode] = mode === 'abbr' ? form.full : form.abbr;
          }
        }
      }
    }
    return names;
  }

  function captionVariants(names, language, format, zoom) {
    const languages = language === 'both' && names.zh && names.en
      ? [names.zh, names.en] : [names[language] || names.en || names.zh];
    if (!languages[0]) return [];
    const modes = format !== 'smart' ? [format] : zoom >= 5 ? ['full', 'abbr', 'proper']
      : zoom >= 2 ? ['abbr', 'proper'] : ['proper'];
    const variants = [];
    for (const mode of modes) {
      const rows = languages.map(form => {
        // Keep established short Chinese names such as 水手谷 intact in smart mode.
        if (format === 'smart' && form === names.zh && form.full.length <= 5) return form.full;
        return form[mode];
      });
      if (!variants.some(other => other.every((line, i) => line === rows[i]))) variants.push(rows);
    }
    return variants;
  }

  function balancedLines(text, measure) {
    let best = null;
    let score = Infinity;
    for (let i = 1; i < text.length; i++) {
      if (!/[\s\-‐‑]/.test(text[i - 1]) && !/^\p{Script=Han}{2}$/u.test(text.slice(i - 1, i + 1))) continue;
      const a = text.slice(0, i).trim(), b = text.slice(i).trim();
      if (!a || !b || /^[A-Za-z]{1,2}\.$/.test(a) || /^[A-Za-z]{1,2}\.$/.test(b)) continue;
      const cost = Math.max(measure(a), measure(b)) * (a.endsWith('-') ? 1.1 : 1);
      if (cost < score) {
        best = [a, b];
        score = cost;
      }
    }
    return best;
  }

  // Use the midpoints of cross sections along the major axis of an elongated
  // closed contour. Never connect fragments cut by a map seam or the limb.
  function centreline(ring) {
    if (ring.length < 4 || Math.hypot(ring[0].x - ring.at(-1).x, ring[0].y - ring.at(-1).y) > 1) return null;
    const points = ring.slice(0, -1);
    const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
    const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
    let xx = 0, yy = 0, xy = 0;
    for (const p of points) {
      xx += (p.x - cx) ** 2;
      yy += (p.y - cy) ** 2;
      xy += (p.x - cx) * (p.y - cy);
    }
    const angle = Math.atan2(2 * xy, xx - yy) / 2;
    const c = Math.cos(angle), s = Math.sin(angle);
    const rotated = ring.map(({x, y}) => ({u: x*c + y*s, v: y*c - x*s}));
    const us = rotated.map(p => p.u), vs = rotated.map(p => p.v);
    const start = Math.min(...us), length = Math.max(...us) - start;
    if (length < 24 || length < 1.8 * (Math.max(...vs) - Math.min(...vs))) return null;
    const line = [];
    for (let i = 0; i < 16; i++) {
      const u = start + (i + 0.5) * length / 16;
      const cuts = [];
      for (let j = 1; j < rotated.length; j++) {
        const a = rotated[j - 1], b = rotated[j];
        if ((a.u > u) === (b.u > u)) continue;
        cuts.push(a.v + (u - a.u) * (b.v - a.v) / (b.u - a.u));
      }
      if (!cuts.length) return null;
      const v = (Math.min(...cuts) + Math.max(...cuts)) / 2;
      line.push({x: u*c - v*s, y: u*s + v*c});
    }
    return line;
  }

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

  const lunarDirections = [0, 45, -45, 22.5, -22.5, 67.5, -67.5, 90, -90,
    135, -135, 157.5, -157.5, 112.5, -112.5, 180].map(degrees => {
    const angle = degrees * Math.PI / 180;
    return [Math.cos(angle), Math.sin(angle)];
  });

  function lunarMarker(row, font) {
    const r = Math.min(row.apparentPx / 2, Math.max(4, font * .45));
    return {x: row.point.x - r, y: row.point.y - r, w: 2 * r, h: 2 * r};
  }

  // Try the centre of a region or drawn crater first. Earlier labels and
  // markers are fixed, later landmarks are a soft constraint on placement.
  function lunarSlot(row, width, height, frame, occupied, layout, prior) {
    const {x, y} = row.point;
    const gap = 2 * layout.font / 13, radius = row.marker.w / 2;
    const crater = row.kind === 'crater' && row.apparentPx >= layout.outlineRadius * 2;
    const centre = crater || row.region && layout.centerRegions;
    const w = width + 3 * gap;
    const candidates = [];
    if (prior) candidates.push(box(x + prior.x - prior.point.x, y + prior.y - prior.point.y, w, height));
    if (centre) candidates.push(box(x, y, w, height));
    if (crater) {
      for (const dy of [-.8, .8]) candidates.push(box(x, y + height * dy, w, height));
      for (const dx of [-.3, .3]) candidates.push(box(x + w * dx, y, w, height));
    }
    for (const reach of [1, 2, 3.5]) {
      const distance = radius + gap * reach;
      for (const [dx, dy] of lunarDirections) {
        const px = x + dx * distance + (Math.abs(dx) > .1 ? Math.sign(dx) * w / 2 : 0);
        const py = y + dy * distance + (Math.abs(dy) > .1 ? Math.sign(dy) * height / 2 : 0);
        candidates.push(box(px, py, w, height));
      }
    }
    const vicinity = {x: x - w - 3 * height, y: y - 4 * height, w: 2 * w + 6 * height, h: 8 * height};
    const obstacles = occupied.filter(b => overlaps(b, vicinity, 0));
    if (obstacles.some(b => overlaps(b, row.marker, gap * .3))) return null;
    const ahead = layout.future.filter(item => item.order > row.order && overlaps(item.marker, vicinity, 0));
    let winner, best = Infinity;
    function consider(candidate) {
      const b = candidate.box;
      if (!inside(b, frame)) return;
      const dx = Math.max(0, Math.abs(candidate.x - x) - w / 2);
      const dy = Math.max(0, Math.abs(candidate.y - y) - height / 2);
      const distance = Math.hypot(dx, dy);
      if ((!centre && distance < Math.max(gap, radius * .65)) || distance > height * 2) return;
      let clearance = gap * 3;
      for (const obstacle of obstacles) {
        if (overlaps(b, obstacle, gap * .65)) return;
        clearance = Math.min(clearance, Math.hypot(Math.max(0, obstacle.x - b.x - b.w, b.x - obstacle.x - obstacle.w),
          Math.max(0, obstacle.y - b.y - b.h, b.y - obstacle.y - obstacle.h)));
      }
      let score = prior ? Math.hypot(candidate.x - candidates[0].x, candidate.y - candidates[0].y) / height * 100
        : .9 * distance - .3 * clearance - (!centre && b.x >= x - .5 ? 1000 : 0);
      for (const item of ahead) {
        if (overlaps(b, item.marker, gap * .3)) score += 2000 * (1 + 1 / (item.order - row.order));
      }
      if (score < best) {
        winner = candidate;
        winner.centered = centre && distance === 0;
        best = score;
      }
    }
    for (const candidate of candidates) {
      consider(candidate);
      if (prior && best === 0) break;
    }
    if (!winner && row.order < 60) {
      for (let v = 0; v < 30; v++) {
        const dy = (Math.floor(v / 2) + 1) * .16 * (v % 2 ? 1 : -1);
        for (let u = 0; u < 49; u++) {
          const dx = Math.ceil(u / 2) * .041 * (u % 2 ? 1 : -1);
          consider(box(x + dx * w, y + dy * height, w, height));
        }
      }
    }
    return winner;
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

  // For a partially visible feature, use the longest visible stretch of rim.
  // Clip each segment first, including sparse lines crossing the entire frame.
  function edgeAnchor(paths, frame) {
    let best = null, longest = 0;
    for (const path of paths) {
      let runs = [], length = 0;
      const finish = () => {
        if (length > longest) {
          longest = length;
          let distance = length / 2;
          for (const part of runs) {
            if (distance <= part.length) {
              const t = part.start + distance / part.scale;
              best = {x: part.x + t * part.dx, y: part.y + t * part.dy, depth: 1, visible: true};
              break;
            }
            distance -= part.length;
          }
        }
        runs = [];
        length = 0;
      };
      for (let i = 1; i < path.length; i++) {
        const {x, y} = path[i - 1], dx = path[i].x - x, dy = path[i].y - y;
        let start = 0, end = 1;
        for (const [pos, delta, low, high] of [[x, dx, frame.left, frame.right], [y, dy, frame.top, frame.bottom]]) {
          if (!delta) {
            if (pos < low || pos > high) end = -1;
          } else {
            const a = (low - pos) / delta, b = (high - pos) / delta;
            start = Math.max(start, Math.min(a, b));
            end = Math.min(end, Math.max(a, b));
          }
        }
        const scale = Math.hypot(dx, dy);
        if (start < end && scale > 0) {
          const visible = (end - start) * scale;
          runs.push({x, y, dx, dy, start, length: visible, scale});
          length += visible;
        }
        if (end < 1 || start >= end) finish();
      }
      finish();
    }
    return longest >= 18 ? best : null;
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

  function smoothPathPoints(points, passes = 2) {
    let current = points;
    for (let pass = 0; pass < passes; pass += 1) {
      if (!current || current.length < 3) break;
      const next = [current[0]];
      for (let index = 0; index < current.length - 1; index += 1) {
        const a = current[index];
        const b = current[index + 1];
        next.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
        next.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
      }
      next.push(current[current.length - 1]);
      current = next;
    }
    return current;
  }

  // As in Moon, measure each glyph, smooth the trace and choose the most
  // readable visible stretch. GeoJSON lines are already split at the map seam.
  function pathCaption(segments, text, fontPx, ctx, frame, shift = 0) {
    const insideScreen = (p, margin) => p.x >= frame.left - margin && p.x <= frame.right + margin
      && p.y >= frame.top - margin && p.y <= frame.bottom + margin;
    const clamp = (value, low, high) => Math.max(low, Math.min(value, high));
    let route = null;
    for (const segment of segments) {
      let length = 0;
      for (let index = 1; index < segment.length; index += 1) {
        length += Math.hypot(segment[index].x - segment[index - 1].x,
                             segment[index].y - segment[index - 1].y);
      }
      if (!route || length > route.length) route = { segment, length };
    }
    if (!route) return null;
    let points = smoothPathPoints(route.segment, 2);
    const chars = Array.from(String(text));
    const spacing = Math.max(0.8, fontPx * 0.12);
    const widths = chars.map((char) => ctx.measureText(char).width);
    const total = widths.reduce((sum, width) => sum + width, 0)
      + spacing * Math.max(0, chars.length - 1);

    const measurePath = (path) => {
      const cumulative = [0];
      let length = 0;
      for (let index = 1; index < path.length; index += 1) {
        length += Math.hypot(path[index].x - path[index - 1].x,
                             path[index].y - path[index - 1].y);
        cumulative.push(length);
      }
      const place = (distance) => {
        let lo = 1, index = cumulative.length - 1;
        while (lo < index) {
          const mid = Math.floor((lo + index) / 2);
          if (cumulative[mid] < distance) lo = mid + 1;
          else index = mid;
        }
        const span = cumulative[index] - cumulative[index - 1] || 1;
        const t = Math.max(0, Math.min(1,
          (distance - cumulative[index - 1]) / span));
        const a = path[index - 1], b = path[index];
        return {
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
          angle: Math.atan2(b.y - a.y, b.x - a.x),
        };
      };
      return { path, cumulative, length, place };
    };

    /** The straightest, most upright visible window on this path for the caption.
     *
     * A looped rille has an endpoint direction that says nothing about the arc
     * the text lands on; scoring the whole path on both orientations keeps the
     * run from starting on the return leg and reading backwards.
     */
    const bestWindow = (measured) => {
      const { length, place } = measured;
      if (length < total) return null;
      const step = Math.max(1, total / 16, length / 500);
      let best = null;
      for (let start = 0; start <= length - total; start += step) {
        const angles = [];
        for (let sample = 0; sample <= 6; sample += 1) {
          const point = place(start + total * sample / 6);
          if (!insideScreen(point, -fontPx)) break;
          angles.push(point.angle);
        }
        if (angles.length !== 7 || angles.some(angle => Math.abs(angle) > 1.05)) continue;
        const spread = Math.max(...angles) - Math.min(...angles);
        if (spread > 0.95) continue;
        const middle = angles[3];
        const centre = 1 - Math.abs((start + total / 2) - length / 2)
          / Math.max(length / 2, 1e-6);
        const score = (1 - Math.min(1, spread / Math.PI)) * 2
          + Math.cos(middle) * 1.6 + centre * 0.35;
        if (!best || score > best.score) best = { start, score };
      }
      return best;
    };

    const forward = measurePath(points);
    const backward = measurePath(points.slice().reverse());

    const closedGround = Math.hypot(points[0].x - points.at(-1).x, points[0].y - points.at(-1).y)
      < forward.length * .18;
    const eastward = points[0].x <= points.at(-1).x;
    let chosen;
    let choice;
    if (closedGround) {
      const forwardChoice = bestWindow(forward);
      const backwardChoice = bestWindow(backward);
      chosen = backwardChoice && (!forwardChoice
        || backwardChoice.score > forwardChoice.score + 1e-6)
        ? backward : forward;
      choice = chosen === forward ? forwardChoice : backwardChoice;
    } else {
      chosen = eastward ? forward : backward;
      const first = chosen.path[0];
      const last = chosen.path[chosen.path.length - 1];
      if (first.x > last.x) chosen = chosen === forward ? backward : forward;
      choice = bestWindow(chosen);
    }
    if (!choice) return null;
    points = chosen.path;
    const length = chosen.length;
    const place = chosen.place;
    if (length < total * 0.75) return null;
    const range = Math.max(1, length - total);
    let start = choice.start + shift * range;
    const first = points[0], last = points[points.length - 1];
    // A closed ring loops at its seam; an open centreline or trace does not.
    const loop = closedGround
      || Math.hypot(last.x - first.x, last.y - first.y) < length * 0.18;
    if (loop) {
      start = ((start % range) + range) % range;
    } else {
      start = clamp(start, 0, range);
    }
    const need = (left, right) => (left + right) / 2
      + Math.max(1.2, spacing * 0.9);
    const layout = (start) => {
      const spots = [];
      let position = start;
      let previous = null;
      for (let index = 0; index < chars.length; index += 1) {
        let spot = place(position + widths[index] / 2);
        let guard = 0;
        while (previous && guard < 4000
               && Math.hypot(spot.x - previous.x, spot.y - previous.y)
                  < need(widths[index - 1], widths[index])) {
          position += 0.5;
          if (position + widths[index] / 2 > length) return null;
          spot = place(position + widths[index] / 2);
          guard += 1;
        }
        if (position + widths[index] / 2 > length) return null;
        spots.push({ ...spot, char: chars[index] });
        previous = spot;
        position += widths[index] + (index + 1 < chars.length ? spacing : 0);
      }
      return { spots, end: position };
    };
    const placed = layout(start);
    if (!placed) return null;
    const spots = placed.spots;
    // Check actual glyph positions too. A short bend can fall between samples
    // and dragging the caption can move it out of the original window.
    if (spots.some((spot, i) => !insideScreen(spot, -fontPx / 2) || Math.abs(spot.angle) > 1.05 ||
        (i && (spot.x <= spots[i - 1].x || Math.abs(spot.angle - spots[i - 1].angle) > 0.45)))) return null;
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (const spot of spots) {
      left = Math.min(left, spot.x);
      right = Math.max(right, spot.x);
      top = Math.min(top, spot.y - fontPx * 0.7);
      bottom = Math.max(bottom, spot.y + fontPx * 0.7);
    }
    if (!(right > left)) return null;

    return {
      along: true, spots, range, tangent: place(start + total / 2).angle,
      box: {x: left - fontPx / 2, y: top, w: right - left + fontPx, h: bottom - top},
    };
  }

  // Either a visually distinctive feature or a local summit/depression can
  // outrank a larger, flat neighbour. In relief views favour elevation.
  function prominence(feature, elevation = false) {
    const contrast = (feature.contrast ?? 40) / 100;
    const relief = (feature.relief ?? 40) / 100;
    if (elevation) return .85 * relief + .15 * contrast;
    return .85 * Math.max(contrast, relief) + .15 * Math.min(contrast, relief);
  }

  function labelScore(feature, size, elevation = false) {
    // Beyond this scale the feature is already large on screen. Do not let
    // continents outrank every local feature just because of their diameter.
    const apparent = size / (1 + size / 40);
    return Math.log2(1 + apparent) * 13 + 52 * prominence(feature, elevation);
  }

  function densityGateSet(features, density, elevation = false) {
    const keep = new Set();
    const byClass = new Map();
    for (const feature of features) {
      let group = byClass.get(feature.class);
      if (!group) {
        group = [];
        byClass.set(feature.class, group);
      }
      group.push(feature);
    }
    for (const rows of byClass.values()) {
      if (density >= 1) {
        for (const feature of rows) keep.add(feature);
        continue;
      }
      if (!(density > 0)) continue;
      const rank = f => Math.log2(1 + (f.diameter_km || 0)) * 14 + 36 * prominence(f, elevation);
      const ranked = rows.slice().sort((left, right) => (
        Number(!!right.priority) - Number(!!left.priority)
        || rank(right) - rank(left)
        || String(left.name_en || '').localeCompare(String(right.name_en || ''))
      ));
      const count = Math.max(1, Math.round(density * ranked.length));
      for (let index = 0; index < count; index += 1) keep.add(ranked[index]);
    }
    return keep;
  }

  return { lunarLayout, lunarScore, lunarOrder, lunarMarker, lunarSlot, craterName,
    classColour, labelColours, pathCaption, densityGateSet, prominence, labelScore, box, positions, edgeAnchor, alongPath, choose,
    catalogueNames, captionVariants, balancedLines, centreline };
});
