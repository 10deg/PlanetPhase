/* Offline observing lists. Keep only catalogue IDs in browser storage.
   Files use Tsukikage LunarMap's v4 feature/tag interchange format. */
(function (root) {
  'use strict';
  const colors = ['#ffce59', '#55d9e8', '#ff867b', '#ac9bff', '#7cde91', '#f3a5db'];
  const shapes = new Map([
    ['native', '原生'], ['circle', '○ 圆形'], ['diamond', '◇ 菱形'], ['triangle', '△ 三角形'],
    ['square', '□ 方形'], ['star', '☆ 五角星'], ['cross', '＋ 十字'],
  ]);
  const sorts = {manual: '手动排序', name: '名称升序', desc: '名称降序', added: '添加顺序'};
  const groupSorts = {...sorts, count: '数量从多到少'};
  const memberSorts = {...sorts, lon: '经度升序', lat: '纬度升序', size: '直径从大到小'};
  const modes = ['off', 'highlight', 'only'];
  const modeNames = ['关闭', '高亮', '仅标签地貌'];
  const compare = new Intl.Collator('zh-Hans-CN', {numeric: true, sensitivity: 'base'}).compare;
  const title = body => body[0].toUpperCase() + body.slice(1);
  const newGroup = (name, i) => ({name, color: colors[i % colors.length], shape: 'native',
    enabled: true, sort: 'manual', ids: [], order: []});
  const initial = () => ({groups: [newGroup('观测计划', 0)], order: ['观测计划'],
    active: '观测计划', sort: 'manual', mode: 'off'});

  function ordered(rows, order, key = row => row) {
    const index = new Map(order.map((item, i) => [item, i]));
    return rows.slice().sort((a, b) => (index.get(key(a)) ?? Infinity) - (index.get(key(b)) ?? Infinity));
  }

  function groups(plan) {
    const {sort, groups, order} = plan;
    if (sort === 'manual') return ordered(groups, order, g => g.name);
    if (sort === 'added') return groups;
    return groups.slice().sort((a, b) => (sort === 'count' && b.ids.length - a.ids.length) ||
      compare(a.name, b.name) * (sort === 'desc' ? -1 : 1));
  }

  function members(group, catalogue) {
    const {sort, order, ids} = group;
    if (sort === 'manual') return ordered(ids, order);
    if (sort === 'added') return ids;
    return ids.slice().sort((a, b) => {
      const first = catalogue.get(a), second = catalogue.get(b);
      if (!first || !second) return Number(!first) - Number(!second);
      if (sort === 'lon' || sort === 'lat') return first[sort] - second[sort];
      if (sort === 'size') return second.diameter_km - first.diameter_km;
      return compare(first.name_zh || first.name_en, second.name_zh || second.name_en) * (sort === 'desc' ? -1 : 1);
    });
  }

  function encode(plan, body, catalogue) {
    const entries = new Map();
    for (const group of groups(plan)) {
      for (const id of group.ids) {
        const f = catalogue.get(id);
        if (!f) throw Error('当前地貌目录缺少已收藏的对象');
        if (!entries.has(id)) entries.set(id, {
          feature_id: /^\d+$/.test(id) ? id : null,
          ...(f.class === 'lunar100' ? {lunar100: Number(id.slice(1))} : {}),
          name_en: f.name_en, name_zh: f.name_zh, class: f.class, lon: f.lon, lat: f.lat, tags: [],
        });
        entries.get(id).tags.push(group.name);
      }
    }
    const indices = new Map([...entries.keys()].map((id, i) => [id, i]));
    const positions = ids => ids.map(id => indices.get(id));
    return {
      version: 4, body: title(body), units: 'degrees', longitudePositive: 'east', latitudePositive: 'north',
      sort: plan.sort, autoSort: plan.sort === 'name', manualOrder: plan.order,
      creationOrder: plan.groups.map(g => g.name),
      tags: groups(plan).map(g => ({
        name: g.name, color: g.color, shape: g.shape, enabled: g.enabled, sort: g.sort, auto: g.sort === 'name',
        order: positions(members(g, catalogue)), manualOrder: positions(g.order), creationOrder: positions(g.ids),
      })),
      features: [...entries.values()],
    };
  }

  function decode(doc, body, catalogue) {
    function valid(ok, message = '标签文件格式无效') { if (!ok) throw Error(message); }
    valid(doc && [1, 2, 3, 4].includes(doc.version) && doc.body === title(body) && doc.units === 'degrees'
      && doc.longitudePositive === 'east' && doc.latitudePositive === 'north' && Array.isArray(doc.features),
    '请导入当前天体的地貌标签 JSON');
    const nameOf = raw => {
      valid(typeof raw === 'string' && raw.trim() && raw.length <= 40, '标签组名无效');
      return raw.trim();
    };
    const tables = new Map();
    function register(t) {
      valid(t && typeof t === 'object');
      const name = nameOf(t.name);
      if (tables.has(name)) {
        valid(doc.version <= 2, '标签组重名');
        return;
      }
      const g = newGroup(name, tables.size);
      g.shape = t.shape ?? g.shape;
      g.color = t.color ?? g.color;
      g.enabled = t.enabled !== false;
      valid(shapes.has(g.shape) && typeof g.color === 'string' && /^#[0-9a-f]{6}$/i.test(g.color), '标记样式无效');
      g.sort = Object.hasOwn(memberSorts, t.sort) ? t.sort : t.auto ? 'name' : 'manual';
      tables.set(name, {group: g, raw: t});
    }
    if (doc.version === 2) {
      valid(Array.isArray(doc.groups));
      for (const group of doc.groups) {
        valid(Array.isArray(group?.tags));
        group.tags.forEach(register);
      }
    } else if (doc.version >= 3) {
      valid(Array.isArray(doc.tags));
      doc.tags.forEach(register);
    }
    // Non-IAU features can straddle a rounding boundary when exported from
    // LunarMap. Use its absolute tolerance and always resolve to a local row.
    let byName;
    function resolve(row) {
      if (row.feature_id != null) return catalogue.get(String(row.feature_id));
      if (row.class === 'lunar100' && row.lunar100) return catalogue.get('L' + row.lunar100);
      if (!byName) {
        byName = new Map();
        for (const f of catalogue.values()) {
          if (!byName.has(f.name_en)) byName.set(f.name_en, []);
          byName.get(f.name_en).push(f);
        }
      }
      return byName.get(row.name_en)?.find(f => f.class === row.class &&
        Math.abs(f.lon - row.lon) < 1e-5 && Math.abs(f.lat - row.lat) < 1e-5);
    }
    const seen = new Set();
    const ids = doc.features.map(row => {
      valid(typeof row?.name_en === 'string' && typeof row.class === 'string' &&
        (row.feature_id == null || /^\d+$/.test(row.feature_id)) &&
        Number.isFinite(row.lon) && Math.abs(row.lon) <= 180 && Number.isFinite(row.lat) &&
        Math.abs(row.lat) <= 90 && Array.isArray(row.tags) && row.tags.length);
      const f = resolve(row);
      valid(f && f.class === row.class && !seen.has(f.id),
        '目录中找不到对应地貌或记录重复：' + row.name_en);
      const id = f.id;
      seen.add(id);
      for (const name of new Set(row.tags.map(t => nameOf(doc.version === 2 ? t?.name : t)))) {
        if (doc.version === 1 && !tables.has(name)) register({name});
        valid(tables.has(name), '地貌引用了未定义的标签组');
        tables.get(name).group.ids.push(id);
      }
      return id;
    });
    valid(tables.size, '文件没有标签组');
    function sequence(order, base, indices = false) {
      if (order == null) return base.slice();
      valid(Array.isArray(order) && (indices || order.length === base.length));
      const left = new Set(base);
      const sorted = order.map(value => {
        if (indices) valid(Number.isSafeInteger(value) && value >= 0 && value < ids.length);
        const item = indices ? ids[value] : value;
        valid(left.delete(item), '标签顺序无效');
        return item;
      });
      return [...sorted, ...left];
    }
    const names = [...tables.keys()];
    const order = sequence(doc.manualOrder, names);
    const groups = sequence(doc.creationOrder, names).map(name => {
      const {group, raw} = tables.get(name);
      group.ids = sequence(raw.creationOrder, group.ids, true);
      group.order = sequence(raw.order, group.ids, true);
      if (raw.manualOrder) group.order = sequence(raw.manualOrder, group.ids, true);
      return group;
    });
    return {groups, order, active: order[0], mode: 'highlight',
      sort: Object.hasOwn(groupSorts, doc.sort) ? doc.sort : doc.autoSort ? 'name' : 'manual'};
  }

  function merge(plan, incoming) {
    const existing = new Map(plan.groups.map(group => [group.name, group]));
    for (const other of incoming.groups) {
      const local = existing.get(other.name);
      if (!local) plan.groups.push(other);
      else {
        local.ids = [...new Set(local.ids.concat(other.ids))];
        local.order = [...new Set(local.order.concat(other.order))];
      }
    }
    plan.order = [...new Set(plan.order.concat(incoming.order))];
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = {initial, groups, members, encode, decode, merge};
    return;
  }

  root.createFeatureTags = function ({$, state, render, locate, label, selection, setStatus}) {
    let plan = initial(), editing, pending, fileRequest = 0;
    const panel = $('tag-panel'), toggle = $('tag-visible'), feedback = $('tag-feedback');
    const matches = new Map();
    const isOpen = () => panel.showPopover ? panel.matches(':popover-open') : !panel.hidden;
    const storageKey = () => 'planetphase.tags.v1.' + state.planet;
    const active = () => plan.groups.find(g => g.name === plan.active);
    const options = (field, list, selected) => {
      field.replaceChildren(...list.map(([key, text]) => new Option(text, key)));
      field.value = selected;
    };
    const button = (text, action, hint) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.onclick = action;
      if (hint) b.title = hint;
      return b;
    };

    function sync() {
      const index = modes.indexOf(plan.mode);
      toggle.dataset.mode = plan.mode;
      toggle.title = '地貌标签 · ' + modeNames[index] + '，点击切换到' + modeNames[(index + 1) % 3];
      toggle.setAttribute('aria-pressed', String(index !== 0));
      for (const b of $('tag-modes').children) b.setAttribute('aria-pressed', String(b.dataset.mode === plan.mode));
      matches.clear();
      if (index) {
        for (const g of groups(plan)) if (g.enabled) {
          for (const id of g.ids) {
            if (!matches.has(id)) matches.set(id, []);
            matches.get(id).push(g);
          }
        }
      }
      render();
    }

    function save() {
      try { localStorage.setItem(storageKey(), JSON.stringify(plan)); }
      catch { setStatus('标签仅在本次会话中有效，请导出备份', true); }
      sync();
      if (isOpen()) populate();
      if (state.selected) selection();
    }

    function resetForm(group) {
      editing = group;
      $('tag-group-name').value = group?.name || '';
      $('tag-save').textContent = group ? '改名' : '新建';
      $('tag-cancel').hidden = !group;
    }

    function endImport() {
      fileRequest++;
      pending = null;
      $('tag-import-actions').hidden = true;
      feedback.textContent = '';
    }

    function switchBody() {
      close();
      endImport();
      resetForm();
      plan = initial();
      try {
        const saved = JSON.parse(localStorage.getItem(storageKey()));
        if (saved?.groups?.length && Array.isArray(saved.order) && modes.includes(saved.mode) &&
            saved.groups.every(g => shapes.has(g.shape) && Array.isArray(g.ids) && Array.isArray(g.order))
            && saved.groups.some(g => g.name === saved.active)) plan = saved;
      } catch { setStatus('读取本地观测标签失败', true); }
      sync();
    }

    function create(name) {
      if (!name || plan.groups.some(g => g.name === name)) return false;
      plan.groups.push(newGroup(name, plan.groups.length));
      plan.order.push(name);
      plan.active = name;
      return true;
    }

    function remove(group, id) {
      group.ids = group.ids.filter(value => value !== id);
      group.order = group.order.filter(value => value !== id);
      save();
    }

    // Render a separate editor for the compact inspector. Cloning the desktop
    // inspector would drop the form listeners and any unpublished draft.
    function edit(host, feature) {
      const form = document.createElement('div');
      form.className = 'tag-editor';
      const field = document.createElement('select'), draft = document.createElement('input');
      field.setAttribute('aria-label', '选择标签');
      draft.placeholder = '新标签名';
      draft.maxLength = 40;
      draft.hidden = true;
      const add = button('加入标签', () => {
        if (feature !== state.selected) return;
        if (!field.value && !create(draft.value.trim())) return;
        if (field.value) plan.active = field.value;
        const g = active();
        if (g.ids.includes(feature.id)) return;
        g.ids.push(feature.id);
        g.order.push(feature.id);
        g.enabled = true;
        if (plan.mode === 'off') plan.mode = 'highlight';
        save();
      });
      const pills = document.createElement('div');
      pills.className = 'tag-pills';
      const list = groups(plan);
      for (const g of list) {
        if (!g.ids.includes(feature.id)) continue;
        const chip = button(g.name + ' ×', () => remove(g, feature.id), '从「' + g.name + '」移除');
        chip.style.color = g.color;
        pills.append(chip);
      }
      options(field, [...list.map(g => [g.name, g.name]), ['', '＋ 新建标签']], plan.active);
      const validate = () => {
        draft.hidden = Boolean(field.value);
        const name = field.value || draft.value.trim();
        const match = list.find(g => g.name === name);
        const joined = match?.ids.includes(feature.id);
        add.disabled = !name || joined || (!field.value && !!match);
        add.textContent = joined ? '已加入' : field.value ? '加入标签' : '新建并加入';
      };
      field.onchange = () => { validate(); if (!field.value) draft.focus(); };
      draft.oninput = validate;
      draft.onkeydown = event => {
        if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); add.click(); }
      };
      validate();
      form.append(field, add, draft, pills);
      host.append(form);
    }

    // A pointer grip works with mouse and touch. Arrow keys move the same row.
    function grip(container, index, list, commit) {
      const handle = button('⠿', null, '拖动排序，或按上下方向键');
      handle.className = 'tag-grip';
      function move(to) {
        if (to < 0 || to === index || to >= list.length) return;
        const next = list.slice();
        next.splice(to, 0, ...next.splice(index, 1));
        commit(next);
        save();
        container.children[to]?.querySelector('.tag-grip')?.focus({preventScroll: true});
      }
      handle.onkeydown = event => {
        if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        move(index + (event.key === 'ArrowUp' ? -1 : 1));
      };
      handle.onpointerdown = event => {
        if (event.button || !event.isPrimary) return;
        const rows = [...container.children];
        handle.setPointerCapture(event.pointerId);
        let target = index;
        handle.onpointermove = e => {
          const rect = container.getBoundingClientRect();
          if (e.clientY < rect.top + 16) container.scrollTop -= 14;
          if (e.clientY > rect.bottom - 16) container.scrollTop += 14;
          rows[target].classList.remove('drag-over');
          const below = rows.findIndex(row => row.getBoundingClientRect().bottom > e.clientY);
          target = below < 0 ? rows.length - 1 : below;
          rows[target].classList.add('drag-over');
        };
        handle.onlostpointercapture = () => {
          rows[target].classList.remove('drag-over');
          handle.onpointermove = handle.onpointerup = null;
        };
        handle.onpointerup = () => move(target);
      };
      return handle;
    }

    function populate() {
      const list = groups(plan), current = active(), host = $('tag-list');
      $('tag-title').textContent = '地貌标签 · ' + $('body-info-title').textContent.replace(/信息$/, '');
      options($('tag-sort'), Object.entries(groupSorts), plan.sort);
      options($('tag-member-sort'), Object.entries(memberSorts), current.sort);
      options($('tag-group'), list.map(g => [g.name, g.name + ' · ' + g.ids.length]), current.name);
      host.replaceChildren();
      const names = list.map(g => g.name);
      for (const [i, g] of list.entries()) {
        const row = document.createElement('div');
        row.className = 'tag-row';
        const enabled = document.createElement('input'), color = document.createElement('input');
        const shape = document.createElement('select');
        enabled.type = 'checkbox';
        enabled.setAttribute('aria-label', '显示' + g.name);
        enabled.checked = g.enabled;
        enabled.onchange = () => { g.enabled = enabled.checked; save(); };
        color.type = 'color';
        color.setAttribute('aria-label', g.name + '颜色');
        color.value = g.color;
        color.onchange = () => { g.color = color.value; save(); };
        options(shape, [...shapes], g.shape);
        shape.setAttribute('aria-label', g.name + '形状');
        shape.onchange = () => { g.shape = shape.value; save(); };
        const name = button(g.name + ' · ' + g.ids.length, () => { plan.active = g.name; save(); }, g.name);
        name.className = 'tag-item';
        name.setAttribute('aria-pressed', String(g === current));
        const rename = button('改名', () => { resetForm(g); $('tag-group-name').focus(); });
        const del = button('删除', () => {
          if (del.textContent === '删除') { del.textContent = '确认'; return; }
          plan.groups = plan.groups.filter(group => group !== g);
          plan.order = plan.order.filter(n => n !== g.name);
          if (!active()) plan.active = plan.order[0];
          resetForm();
          save();
        }, '删除组和组内标签，再点一次确认');
        del.disabled = list.length === 1;
        row.append(grip(host, i, names, order => { plan.order = order; plan.sort = 'manual'; }),
          enabled, name, color, shape, rename, del);
        host.append(row);
      }
      const ids = members(current, state.featureById);
      const memberList = $('tag-members');
      memberList.replaceChildren();
      for (const [i, id] of ids.entries()) {
        const f = state.featureById.get(id);
        const row = document.createElement('div');
        row.className = 'tag-row';
        const pick = button(f ? label(f) : '未找到 · ' + id, () => {
          close();
          locate(f, {search: true, fly: true});
        });
        pick.className = 'tag-item';
        pick.disabled = !f;
        row.append(grip(memberList, i, ids, order => { current.order = order; current.sort = 'manual'; }),
          pick, button('移除', () => remove(current, id)));
        memberList.append(row);
      }
      if (!ids.length) memberList.textContent = '选中地貌后，可在详情中加入标签。';
    }

    function align() {
      const rect = $('tag-open').getBoundingClientRect();
      panel.style.left = Math.max(6, Math.min(innerWidth - panel.offsetWidth - 6, rect.right - panel.offsetWidth / 2)) + 'px';
      panel.style.top = Math.max(6, Math.min(innerHeight - panel.offsetHeight - 6, rect.bottom + 8)) + 'px';
    }
    function beforeToggle(open) {
      if (open) populate();
      else { endImport(); resetForm(); }
      $('tag-open').setAttribute('aria-expanded', String(open));
    }
    function close() {
      if (panel.hidePopover) panel.hidePopover();
      else { panel.hidden = true; beforeToggle(false); }
    }
    if (panel.showPopover) {
      panel.addEventListener('beforetoggle', e => beforeToggle(e.newState === 'open'));
    } else {
      // Older WebView2 builds support neither popovertarget nor :popover-open.
      panel.hidden = true;
      $('tag-open').onclick = () => {
        if (isOpen()) return close();
        beforeToggle(true);
        panel.hidden = false;
        align();
      };
      panel.querySelector('header button').onclick = close;
      document.addEventListener('pointerdown', e => {
        if (isOpen() && !panel.contains(e.target) && !$('tag-open').contains(e.target)) close();
      });
    }
    new ResizeObserver(() => { if (isOpen()) align(); }).observe(panel);
    window.addEventListener('resize', () => { if (isOpen()) align(); });
    panel.onkeydown = e => {
      if (e.key === 'Escape' && !panel.showPopover) close();
      e.stopPropagation();
    };
    toggle.onclick = () => { plan.mode = modes[(modes.indexOf(plan.mode) + 1) % 3]; save(); };
    $('tag-modes').onclick = e => { if (e.target.dataset.mode) { plan.mode = e.target.dataset.mode; save(); } };
    $('tag-group').onchange = e => { plan.active = e.target.value; save(); };
    $('tag-sort').onchange = e => { plan.sort = e.target.value; save(); };
    $('tag-member-sort').onchange = e => { active().sort = e.target.value; save(); };
    $('tag-reset').onclick = () => {
      plan.sort = 'manual';
      plan.order = plan.groups.map(g => g.name);
      save();
    };
    $('tag-member-reset').onclick = () => {
      active().sort = 'manual';
      active().order = active().ids.slice();
      save();
    };
    $('tag-cancel').onclick = () => resetForm();
    $('tag-form').onsubmit = e => {
      e.preventDefault();
      const name = $('tag-group-name').value.trim();
      if (!name || plan.groups.some(g => g.name === name && g !== editing)) {
        feedback.textContent = '请填写未使用的标签名';
        return;
      }
      if (editing) {
        plan.order[plan.order.indexOf(editing.name)] = name;
        editing.name = name;
        plan.active = name;
      } else create(name);
      feedback.textContent = '';
      resetForm();
      save();
    };

    $('tag-export').onclick = async () => {
      try {
        const value = encode(plan, state.planet, state.featureById);
        const blob = new Blob([JSON.stringify(value, null, 2)], {type: 'application/json'});
        if (root.planetsDesktop?.saveTags) {
          const result = await root.planetsDesktop.saveTags(blob);
          if (result.error) throw Error(result.error);
          return;
        }
        const link = document.createElement('a');
        link.download = state.planet + '-feature-tags.json';
        link.href = URL.createObjectURL(blob);
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      } catch (error) { feedback.textContent = error.message; }
    };
    $('tag-import').onclick = () => { endImport(); $('tag-file').click(); };
    $('tag-file').onchange = async e => {
      const file = e.target.files[0], request = ++fileRequest;
      e.target.value = '';
      if (!file) return;
      try {
        if (file.size > 12 * 1024 * 1024) throw Error('标签文件过大');
        const text = await file.text();
        if (request !== fileRequest) return;
        pending = decode(JSON.parse(text), state.planet, state.featureById);
        $('tag-import-actions').hidden = false;
        feedback.textContent = pending.groups.length + ' 个标签组。覆盖将替换当前天体的全部标签。';
      } catch (error) {
        if (request === fileRequest) feedback.textContent = error instanceof SyntaxError ? '无法读取 JSON' : error.message;
      }
    };
    $('tag-discard').onclick = endImport;
    $('tag-merge').onclick = () => { if (pending) { merge(plan, pending); endImport(); resetForm(); save(); } };
    $('tag-replace').onclick = () => { if (pending) { plan = pending; endImport(); resetForm(); save(); } };

    return {matches, switchBody, edit, close, get only() { return plan.mode === 'only'; },
      loaded() { if (isOpen()) populate(); }};
  };
})(globalThis);
