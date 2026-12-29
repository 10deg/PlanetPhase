'use strict';
/* Adapted from Tsukikage's map workspace (MIT). */
window.createMapWorkspace = function ({$, state, clamp, render, resizeCanvas, setStatus,
  isMeasuring, dismissSearch, resetCursor}) {

  const annotationModes = ['map-style-open', 'map-classes-open', 'map-geometry-open'];
  let previousPanes = null;
  const annotationSlots = new WeakMap();

  function setMapDisclosure(button, open) {
    const panel = $(button.getAttribute('aria-controls'));
    // Detached panes can be outside the toolbar. Hide and restore them with it,
    // including when measurement, fullscreen or a narrow drawer closes the bar.
    if (panel.id === 'annot-detail' && panel.hidden === open) {
      if (open) {
        previousPanes ??= annotationModes;
        for (const id of previousPanes) setMapDisclosure($(id), true);
      } else {
        previousPanes = annotationModes.filter(id => $(id).getAttribute('aria-expanded') === 'true');
        for (const id of previousPanes) setMapDisclosure($(id), false);
      }
    }
    if (!open && document.activeElement && panel.contains(document.activeElement)) button.focus();
    panel.hidden = !open;
    const slot = annotationSlots.get(panel);
    if (slot) slot.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (button.dataset.windowLabel) {
      const label = (open ? '折叠' : '展开') + button.dataset.windowLabel;
      button.setAttribute('aria-label', label);
      button.title = label;
    }
  }

  function wireMapDivider(shell, column, compact, showColumn) {
    const {side, panel, divider} = column;
    const direction = side === 'left' ? 1 : -1;
    const minWidth = side === 'left' ? 172 : 205;
    const widthProperty = `--map-${side}-width`;
    let drag = null;
    let suppressClick = false;
    const resize = (width) => {
      shell.style.setProperty(widthProperty, `${Math.round(clamp(width, minWidth, 400))}px`);
      if (!window.ResizeObserver) resizeCanvas();
    };

    divider.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || drag) return;
      suppressClick = false;
      if (compact.matches) return;
      drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        width: panel.hidden ? 0 : panel.getBoundingClientRect().width,
        widthValue: shell.style.getPropertyValue(widthProperty),
        open: !panel.hidden,
        moved: false,
      };
      divider.setPointerCapture(event.pointerId);
      divider.classList.add('map-resizing');
    });
    divider.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.pointerId || compact.matches) return;
      const distance = direction * (event.clientX - drag.startX);
      if (!drag.moved && Math.abs(distance) < 4) return;
      drag.moved = true;
      const width = drag.width + distance;
      if (width < 90) {
        shell.style.setProperty(widthProperty, drag.widthValue);
        if (!panel.hidden) showColumn(column, false);
      } else {
        if (panel.hidden) showColumn(column, true);
        resize(width);
      }
    });
    const finish = (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (event.type !== 'pointerup' && drag.moved && !compact.matches) {
        shell.style.setProperty(widthProperty, drag.widthValue);
        showColumn(column, drag.open);
      }
      suppressClick = drag.moved;
      drag = null;
      divider.classList.remove('map-resizing');
    };
    divider.addEventListener('pointerup', finish);
    divider.addEventListener('lostpointercapture', finish);
    divider.addEventListener('click', (event) => {
      if (suppressClick && event.detail) return;
      showColumn(column, panel.hidden);
    });
    divider.addEventListener('keydown', (event) => {
      if (compact.matches || panel.hidden || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      const distance = event.key === 'ArrowLeft' ? -16 : 16;
      resize(panel.getBoundingClientRect().width + direction * distance);
      event.preventDefault();
      event.stopPropagation();
    });
  }

  function wireMapWindows(shell, columns, showColumn, resetColumns) {
    const layer = $('map-window-layer');
    const items = Array.from(document.querySelectorAll('[data-map-window]'), (panel) => {
      const column = columns.find(({side}) => side === panel.dataset.mapWindow);
      const fold = column.trigger || $(panel.id + '-fold');
      if (!column.trigger) fold.dataset.windowLabel ||= panel.getAttribute('aria-label');
      return {
        panel, column, fold,
        expanded: fold.getAttribute('aria-expanded') === 'true',
      };
    });
    let gesture = null;
    let topWindow = 0;

    const place = (panel, x, y) => {
      const maxX = Math.max(6, layer.clientWidth - panel.offsetWidth - 6);
      const maxY = Math.max(6, layer.clientHeight - panel.offsetHeight - 6);
      panel.style.left = `${Math.round(clamp(x, 6, maxX))}px`;
      panel.style.top = `${Math.round(clamp(y, 6, maxY))}px`;
    };
    const fit = (panel) => {
      if (panel.parentElement === layer && layer.clientWidth) {
        place(panel, parseFloat(panel.style.left), parseFloat(panel.style.top));
      }
    };
    const dock = (item, before, resetOrder = false) => {
      const {panel, column} = item;
      const slot = annotationSlots.get(panel);
      const sibling = before && before.parentElement === column.panel ? before : null;
      column.panel.insertBefore(panel, resetOrder ? null : slot || sibling);
      if (slot) {
        slot.remove();
        annotationSlots.delete(panel);
      }
      for (const property of ['left', 'top', 'width', 'height', 'z-index']) panel.style.removeProperty(property);
    };

    for (const [index, item] of items.entries()) {
      const {panel, column, fold} = item;
      $(panel.id + '-reset').addEventListener('click', (event) => {
        if (gesture) return;
        const next = items.slice(index + 1).find(({panel: sibling}) => sibling.parentElement === column.panel);
        if (!column.trigger && column.panel.hidden) showColumn(column, true);
        dock(item, next?.panel);
        if (!column.trigger) setMapDisclosure(fold, item.expanded);
        event.currentTarget?.focus({preventScroll: true});
        panel.scrollIntoView({block: 'nearest'});
      });
      panel.addEventListener('pointerdown', () => {
        if (panel.parentElement === layer) panel.style.zIndex = String(++topWindow);
      }, {capture: true});
      const begin = (event, edge = '') => {
        if (gesture || event.button !== 0 || event.target.closest('button, label, input, select')) return;
        const box = panel.getBoundingClientRect();
        const origin = layer.getBoundingClientRect();
        gesture = {
          item, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
          left: box.left - origin.left, top: box.top - origin.top, width: box.width,
          edge, height: box.height, oldWidth: panel.style.width, oldHeight: panel.style.height,
          wasFloating: panel.parentElement === layer, next: panel.nextElementSibling,
          moved: false, overDock: false,
        };
        shell.setPointerCapture(event.pointerId);
        event.preventDefault();
      };
      $(panel.id + '-head').addEventListener('pointerdown', event => begin(event));
      panel.querySelector('.map-window-resize')?.addEventListener('pointerdown', event => begin(event, 'se'));
      if (panel.classList.contains('annotation-pane')) {
        for (const edge of ['n', 's', 'w', 'e', 'ne', 'nw', 'se', 'sw']) {
          const handle = document.createElement('span');
          handle.className = 'annotation-edge';
          handle.dataset.edge = edge;
          handle.setAttribute('aria-hidden', 'true');
          handle.addEventListener('pointerdown', event => begin(event, edge));
          panel.appendChild(handle);
        }
      }
    }

    shell.addEventListener('pointermove', (event) => {
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      const {item, startX, startY, left, top, width} = gesture;
      const dx = event.clientX - startX;
      const dy = event.clientY - startY;
      const {panel, column} = item;
      if (!gesture.moved) {
        if (Math.hypot(dx, dy) < 5) return;
        gesture.moved = true;
        if (!gesture.wasFloating) {
          // Keep adjacent panes from sliding under the one being resized.
          if (gesture.edge && panel.classList.contains('annotation-pane')) {
            const slot = document.createElement('div');
            slot.style.width = width + 'px';
            slot.style.height = gesture.height + 'px';
            slot.style.maxWidth = '100%';
            column.panel.insertBefore(slot, panel);
            annotationSlots.set(panel, slot);
          }
          layer.appendChild(panel);
          panel.style.width = `${width}px`;
        }
        panel.style.zIndex = String(++topWindow);
        panel.classList.add('map-window-moving');
      }
      const {edge, height} = gesture;
      if (edge) {
        // Constrain the moving sides, keeping the opposite sides fixed.
        const right = left + width, bottom = top + height;
        const x = edge.includes('w') ? clamp(left + dx, 6, right - 206) : left;
        const y = edge.includes('n') ? clamp(top + dy, 6, bottom - 115) : top;
        const x2 = edge.includes('e') ? clamp(right + dx, x + 206, layer.clientWidth - 6) : right;
        const y2 = edge.includes('s') ? clamp(bottom + dy, y + 115, layer.clientHeight - 6) : bottom;
        panel.style.width = Math.round(x2 - x) + 'px';
        panel.style.height = Math.round(y2 - y) + 'px';
        place(panel, x, y);
        return;
      }
      const home = column.panel.getBoundingClientRect();
      gesture.overDock = !column.free && !column.panel.hidden && event.clientX >= home.left && event.clientX <= home.right
        && event.clientY >= home.top && event.clientY <= home.bottom;
      column.panel.classList.toggle('map-drop-target', gesture.overDock);
      place(panel, left + dx, top + dy);
    });
    const finish = (event) => {
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      const {item, moved, overDock, wasFloating, left, top, next, oldWidth, oldHeight} = gesture;
      gesture = null;
      if (!moved) return;
      const {panel, column} = item;
      column.panel.classList.remove('map-drop-target');
      panel.classList.remove('map-window-moving');
      if (event.type !== 'pointerup') {
        if (!wasFloating) dock(item, next);
        panel.style.width = oldWidth;
        panel.style.height = oldHeight;
        if (wasFloating) place(panel, left, top);
      } else if (overDock) {
        const before = Array.from(column.panel.children).find((sibling) => {
          if (!sibling.dataset.mapWindow) return false;
          const bounds = sibling.getBoundingClientRect();
          return event.clientY < bounds.top + bounds.height / 2;
        });
        dock(item, before);
      }
    };
    $('map-layout-reset').addEventListener('click', () => {
      if (gesture) return;
      resetColumns();
      for (const item of items) {
        dock(item, null, true);
        setMapDisclosure(item.fold, item.expanded);
      }
      if ($('map-header').hidden) $('map-header-grip').click();
      setStatus('已恢复默认工作区布局');
    });
    shell.addEventListener('pointerup', finish);
    shell.addEventListener('lostpointercapture', finish);
    window.addEventListener('resize', () => items.forEach(({panel}) => fit(panel)));
    if (window.ResizeObserver) {
      const observer = new ResizeObserver((entries) => entries.forEach(({target}) => fit(target)));
      for (const {panel} of items) observer.observe(panel);
    }
  }

  function wireMapHeaderGrip() {
    const grip = $('map-header-grip');
    let drag = null;
    let dragged = false;
    const setOpen = (open) => {
      if (open === (grip.getAttribute('aria-expanded') === 'true')) return;
      if (!open) {
        dismissSearch();
        setMapDisclosure($('measure-options'), false);
        setMapDisclosure($('map-label-options-toggle'), false);
      }
      setMapDisclosure(grip, open);
      if (!open && matchMedia('(max-width: 900px), (max-width: 950px) and (pointer: coarse)').matches) {
        for (const side of ['left', 'right']) {
          const divider = $('map-' + side + '-divider');
          if (divider.getAttribute('aria-expanded') === 'true') divider.click();
        }
      }
      render();
      const label = open ? '收起顶栏' : '展开顶栏';
      grip.setAttribute('aria-label', label);
      grip.title = (open ? '向上' : '向下') + '拖动或点击' + label;
      if (!window.ResizeObserver) resizeCanvas();
    };
    grip.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || drag) return;
      dragged = false;
      drag = { id: event.pointerId, y: event.clientY };
      grip.setPointerCapture(event.pointerId);
      grip.classList.add('map-resizing');
    });
    const finish = (event) => {
      if (!drag || drag.id !== event.pointerId) return;
      const distance = event.clientY - drag.y;
      drag = null;
      grip.classList.remove('map-resizing');
      if (event.type !== 'pointerup' || Math.abs(distance) < 20) return;
      dragged = true;
      setOpen(distance > 0);
    };
    grip.addEventListener('pointerup', finish);
    grip.addEventListener('pointercancel', finish);
    grip.addEventListener('lostpointercapture', finish);
    grip.addEventListener('click', (event) => {
      if (dragged && event.detail) return;
      setOpen(grip.getAttribute('aria-expanded') === 'false');
    });
  }

  // The toolbar can wrap, and its drawers float above the canvas. Reposition
  // the two readouts when controls change, without measuring on each map frame.
  function wireMapIndicators() {
    const stage = $('map-stage'), header = $('map-header');
    const sun = $('map-sun'), notices = $('map-notices');
    const drawers = $('map-annotation-panes');
    const panels = document.querySelectorAll(
      '[data-map-window], #search-results, #earthshine-panel, #map-measure-chart, #touch-detail, #scale-bar, .map-readouts');
    function position() {
      const frame = stage.getBoundingClientRect();
      if (!frame.width) return;
      const bar = header.getBoundingClientRect();
      const toolsHeight = bar.height + 'px';
      if (stage.style.getPropertyValue('--phone-bar') !== toolsHeight)
        stage.style.setProperty('--phone-bar', toolsHeight);
      if (header.style.getPropertyValue('--tools-height') !== toolsHeight)
        header.style.setProperty('--tools-height', toolsHeight);
      if (!notices.offsetHeight && !sun.offsetHeight) return;
      const top = Math.max(frame.top + 12, bar.bottom + 8);
      // When the panels scroll together, only their viewport covers the map.
      const scrolling = drawers.scrollHeight > drawers.clientHeight;
      const occupied = scrolling ? [drawers.getBoundingClientRect()] : [];
      for (const panel of panels) {
        if (scrolling && panel.parentElement === drawers) continue;
        const r = panel.getBoundingClientRect();
        if (r.width && r.height && r.right > frame.left && r.left < frame.right) occupied.push(r);
      }
      for (const node of [notices, sun]) {
        const w = node.offsetWidth, h = node.offsetHeight;
        if (!h) continue;
        occupied.sort((a, b) => a.top - b.top);
        const middle = (frame.left + frame.right - w) / 2;
        const inset = node === sun ? 8 : 12;
        const sides = [frame.left + inset, frame.right - w - inset];
        const candidates = node === sun ? sides : [middle, ...sides];
        let best;
        for (const left of candidates) {
          let y = top;
          for (const box of occupied) {
            if (left < box.right + 8 && left + w + 8 > box.left && y < box.bottom + 8 && y + h + 8 > box.top)
              y = box.bottom + 8;
          }
          if (!best || y < best.top) best = {left, top: y, right: left + w, bottom: y + h};
          if (y === top) break;
        }
        best.top = Math.max(frame.top, Math.min(best.top, frame.bottom - h - 8));
        best.bottom = best.top + h;
        node.style.top = best.top - frame.top + 'px';
        node.style.left = best.left - frame.left + (node === notices ? w / 2 : 0) + 'px';
        occupied.push(best);
      }
    }
    if (!window.ResizeObserver) {
      window.addEventListener('resize', position);
      position();
      return;
    }
    // Reserving room for the toolbar can resize the stage itself. Apply the
    // new layout outside the current ResizeObserver notification cycle.
    const sizes = new ResizeObserver(() => requestAnimationFrame(position));
    for (const node of [stage, header, sun, notices, drawers, ...panels]) sizes.observe(node);
    const moves = new MutationObserver(position);
    for (const node of panels) {
      if (node.matches('[data-map-window], #map-measure-chart, #touch-detail'))
        moves.observe(node, {attributes: true, attributeFilter: ['style']});
    }
  }

  function wireMapWorkspace() {
    wireMapHeaderGrip();
    wireMapIndicators();
    const shell = $('map-shell');
    const compact = window.matchMedia('(max-width: 900px), (max-width: 950px) and (pointer: coarse)');
    const annotation = $('map-label-options-toggle');
    const columns = ['left', 'right'].map((side) => ({
      side,
      panel: $('map-' + side),
      divider: $('map-' + side + '-divider'),
      desktopOpen: true,
    }));
    let compactColumn = null;

    const paintColumns = () => {
      for (const column of columns) {
        const {side, panel, divider} = column;
        const label = panel.getAttribute('aria-label');
        const open = compact.matches ? column === compactColumn : column.desktopOpen;
        setMapDisclosure(divider, open);
        shell.classList.toggle(`map-${side}-hidden`, !open);
        divider.setAttribute('aria-label', (open ? '收起' : '展开') + label);
        divider.title = open && !compact.matches ? `调整${label}宽度，拖到边缘收起` : (open ? '收起' : '展开') + label;
      }
      if (!window.ResizeObserver) resizeCanvas();
    };
    const showColumn = (column, open) => {
      if (compact.matches) {
        compactColumn = open ? column : null;
        if (open) setMapDisclosure(annotation, false);
      } else {
        column.desktopOpen = open;
      }
      paintColumns();
    };
    for (const column of columns) wireMapDivider(shell, column, compact, showColumn);
    compact.addEventListener('change', () => {
      compactColumn = null;
      paintColumns();
    });
    const modes = annotationModes.map($);
    const modeDocks = modes.map(mode => {
      const panel = $(mode.getAttribute('aria-controls'));
      mode.addEventListener('click', () => {
        setMapDisclosure(mode, panel.hidden);
        if (!panel.hidden) panel.scrollIntoView({block: 'nearest'});
      });
      $(panel.id + '-close').addEventListener('click', () => {
        setMapDisclosure(mode, false);
        mode.focus({preventScroll: true});
      });
      return {side: panel.dataset.mapWindow, panel: $('map-annotation-panes'), trigger: mode, free: true};
    });
    const closeOptions = () => {
      setMapDisclosure(annotation, false);
      annotation.focus({preventScroll: true});
    };
    $('annot-detail-fold').addEventListener('click', closeOptions);
    const showAnnotations = open => {
      if (open) setMapDisclosure($('measure-options'), false);
      if (open && compact.matches) {
        compactColumn = null;
        paintColumns();
      }
      setMapDisclosure(annotation, open);
    };
    annotation.addEventListener('click', () => showAnnotations($('annot-detail').hidden));
    $('labels-toggle').addEventListener('click', () => {
      if (state.labels && previousPanes === null) showAnnotations(true);
    });
    // Also works after the annotation panel has been dragged out of the header.
    shell.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || $('annot-detail').hidden ||
          event.target.closest('#search-form') || state.fullscreen) return;
      event.stopPropagation();
      const focused = event.target.closest('.annotation-pane');
      const active = focused && modes.find(mode => mode.getAttribute('aria-controls') === focused.id);
      if (active) {
        setMapDisclosure(active, false);
        active.focus({preventScroll: true});
      } else closeOptions();
    });
    $('map-measure').addEventListener('click', () => {
      if (isMeasuring()) setMapDisclosure(annotation, false);
      setMapDisclosure($('measure-options'), false);
    });
    for (const button of document.querySelectorAll('[data-map-fold]')) {
      button.addEventListener('click', () => {
        if (!button.disabled) setMapDisclosure(button, button.getAttribute('aria-expanded') === 'false');
      });
    }
    const toolDock = {side: 'tools', panel: $('map-annotation-home'), trigger: annotation};
    const measureDock = {side: 'measure', panel: $('measure-home'), trigger: $('measure-options'), free: true};
    wireMapWindows(shell, [...columns, toolDock, ...modeDocks, measureDock], showColumn, () => {
      for (const column of columns) {
        shell.style.removeProperty('--map-' + column.side + '-width');
        column.desktopOpen = true;
      }
      compactColumn = null;
      setMapDisclosure(annotation, false);
      previousPanes = null;
      paintColumns();
    });
    paintColumns();
  }

  /** The hemisphere letter beside the map's observer fields follows the sign. */
  function updateMapHemispheres() {
    const lat = Number($('observer-lat') && $('observer-lat').value);
    const lon = Number($('observer-lon') && $('observer-lon').value);
    if ($('map-lat-hemi')) $('map-lat-hemi').textContent = lat < 0 ? 'S' : 'N';
    if ($('map-lon-hemi')) $('map-lon-hemi').textContent = lon < 0 ? 'W' : 'E';
  }

  /** Hide every piece of page chrome except the map stage itself. */
  function setMapFullscreen(on) {
    state.fullscreen = !!on;
    if (document.body) document.body.classList.toggle('map-fullscreen', state.fullscreen);
    if (on) {
      setMapDisclosure($('measure-options'), false);
      setMapDisclosure($('map-label-options-toggle'), false);
      dismissSearch();
      resetCursor();
    }
    $(on ? 'map-stage' : 'map-fullscreen').focus({preventScroll: true});
    if ($('map-fullscreen')) {
      $('map-fullscreen').setAttribute('aria-pressed', String(state.fullscreen));
    }
    // The stage's rectangle changes with the chrome, so the canvas and the
    // projection both have to be measured again.
    resizeCanvas();
    render();
    setStatus(state.fullscreen ? '全屏地图' : '就绪');
  }

  function paintRange(input) {
    const min = Number(input.min || 0), max = Number(input.max || 100);
    const fraction = min === max ? 0 : (Number(input.value) - min) / (max - min);
    input.style.setProperty('--ui-range', (100 * fraction).toFixed(2) + '%');
  }

  return { wireMapWorkspace, setMapDisclosure, updateMapHemispheres, setMapFullscreen, paintRange };
};
