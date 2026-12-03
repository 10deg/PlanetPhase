'use strict';

const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session } = require('electron');

const ROOT = path.join(__dirname, '..');
const HOME = 'planets://atlas/';
const BODY = { mercury: '水星', venus: '金星', mars: '火星' };
const CONTENT_POLICY = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; frame-src 'none'; base-uri 'none'";
const SMOKE_TEST = process.argv.includes('--smoke-test');

protocol.registerSchemesAsPrivileged([
  { scheme: 'planets', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
app.setName('Planets');
app.setAppUserModelId('org.planets.atlas');

class Worker {
  constructor() {
    const bundle = process.env.PLANETS_DEV_DATA || path.join(process.resourcesPath, 'offline');
    const executable = process.env.PLANETS_DEV_PYTHON || path.join(process.resourcesPath, 'python', 'python.exe');
    const userDir = process.env.PLANETS_DEV_USER_DATA || path.join(app.getPath('userData'), 'datasets');
    if (!existsSync(executable)) throw new Error('找不到应用内置的 Python 运行时，请解压完整文件夹。');
    this.pending = new Map();
    this.nextID = 0;
    this.process = spawn(executable, ['-B', path.join(__dirname, 'worker.py'), '--bundle', bundle, '--user-dir', userDir], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    readline.createInterface({ input: this.process.stdout }).on('line', (line) => {
      let output;
      try { output = JSON.parse(line); }
      catch (error) { this.fail(error); return; }
      const task = this.pending.get(output.id);
      if (!task) return;
      this.pending.delete(output.id);
      clearTimeout(task.timer);
      if (output.error != null) task.reject(new Error(output.error));
      else task.resolve(output.result);
    });
    this.process.stderr.on('data', (chunk) => process.stderr.write(chunk));
    this.process.on('error', (error) => this.fail(error));
    this.process.stdin.on('error', (error) => this.fail(error));
    this.process.on('exit', () => this.fail(new Error('离线数据进程已退出')));
  }

  fail(error) {
    this.error = error;
    for (const task of this.pending.values()) {
      clearTimeout(task.timer);
      task.reject(error);
    }
    this.pending.clear();
  }

  request(op, args = {}, timeout = 60000) {
    if (this.error) return Promise.reject(this.error);
    const id = ++this.nextID;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('等待离线数据超时'));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.process.stdin.write(JSON.stringify({ id, op, ...args }) + '\n');
    });
  }

  close() {
    this.process.stdin.end();
    if (!this.process.killed) this.process.kill();
  }
}

function inAtlas(value) {
  if (typeof value !== 'string') return false;
  const url = new URL(value);
  return url.protocol === 'planets:' && url.host === 'atlas' && !url.username && !url.password;
}

function handleResources(worker) {
  protocol.handle('planets', async (request) => {
    if (!inAtlas(request.url)) return new Response(null, { status: 404 });
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
    const url = new URL(request.url);
    try {
      const result = await worker.request('get', { target: url.pathname + url.search });
      return new Response(request.method === 'HEAD' ? null : Buffer.from(result.body, 'base64'), {
        status: result.status,
        headers: { 'Content-Type': result.media_type, 'Cache-Control': result.cache_control,
          'Content-Security-Policy': CONTENT_POLICY, 'X-Content-Type-Options': 'nosniff' },
      });
    } catch (error) {
      return Response.json({ error: error.message }, { status: 503 });
    }
  });
}

function handleSourceSelection(worker) {
  ipcMain.handle('planets:source', async (event, operation, planet) => {
    if (!event.senderFrame || !inAtlas(event.senderFrame.url) || event.senderFrame.parent) {
      return { error: '无法读取桌面窗口' };
    }
    if (!['import-dem', 'reset-dem', 'import-spk', 'reset-spk'].includes(operation) || !Object.hasOwn(BODY, planet)) {
      return { error: '无效的数据操作' };
    }
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) return { error: '桌面窗口已关闭' };
    const args = { planet };
    if (operation.startsWith('import-')) {
      const dem = operation === 'import-dem';
      const choice = await dialog.showOpenDialog(window, {
        title: dem ? `导入${BODY[planet]}全球高程` : '导入 JPL 行星星历',
        properties: ['openFile'],
        filters: dem ? [{ name: 'GeoTIFF', extensions: ['tif', 'tiff'] }]
          : [{ name: 'JPL SPK', extensions: ['bsp'] }],
      });
      if (choice.canceled || !choice.filePaths.length) return { canceled: true };
      args.file = choice.filePaths[0];
    }
    try { return await worker.request(operation, args, 10 * 60000); }
    catch (error) { return { error: error.message }; }
  });
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1450, height: 950, minWidth: 640, minHeight: 520, show: false,
    title: '行星地图 · Planets', backgroundColor: '#0b1017',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true,
      nodeIntegration: false, spellcheck: false, devTools: !app.isPackaged },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, target) => {
    if (!inAtlas(event.url || target)) event.preventDefault();
  });
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  if (!SMOKE_TEST) window.once('ready-to-show', () => window.show());
  return window;
}

async function smokeTest(window) {
  const result = await window.webContents.executeJavaScript(`(async () => {
    const health = await Promise.all(['mercury', 'venus', 'mars'].map(async body => {
      const base = '/api/map/' + body + '/';
      const state = await (await fetch(base + 'health')).json();
      const image = await fetch(base + 'dem.png?resolution=low&fill=0', { method: 'HEAD' });
      const tile = await fetch(base + 'tile/0/0/0.jpg', { method: 'HEAD' });
      const report = await (await fetch(base + 'ephemeris?when=2026-12-03T12%3A00')).json();
      return state.cache.available && image.ok && tile.ok && Number.isFinite(report.phase_angle_deg)
        && report.ephemeris === 'de440s.bsp';
    }));
    const projection = document.querySelector('#map-left #projection');
    if (!health.every(Boolean) || !window.planetsDesktop || projection?.value !== 'observe') return false;
    document.getElementById('elevation-toggle').click();
    const started = Date.now();
    while (!window.PlanetMap.state.elevation.dem && Date.now() - started < 10000) {
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    const source = document.getElementById('elevation-resolution').selectedOptions[0]?.textContent;
    return Boolean(window.PlanetMap.state.elevation.dem && source?.includes('HRSC/MOLA') && source?.includes('km/px'));
  })()`);
  if (!result) throw new Error('桌面启动自检未通过');
  console.log('Planets desktop smoke test passed');
}

let worker;
async function startApp() {
  worker = new Worker();
  handleResources(worker);
  handleSourceSelection(worker);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.on('will-download', (_event, item) => {
    item.setSaveDialogOptions({ title: '导出地图 PNG', defaultPath: path.join(app.getPath('pictures'), item.getFilename()) });
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: '文件', submenu: [{ label: '退出', role: 'quit' }] },
    { label: '编辑', submenu: [{ role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' },
      { role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' }] },
  ]));
  const window = createWindow();
  await window.loadURL(HOME);
  if (SMOKE_TEST) {
    await smokeTest(window);
    app.exit(0);
  }
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) createWindow().loadURL(HOME).catch(console.error);
  });
}

if (!SMOKE_TEST && !app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    const window = BrowserWindow.getAllWindows()[0];
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.whenReady().then(startApp).catch((error) => {
    console.error(error);
    if (!SMOKE_TEST) dialog.showErrorBox('无法启动行星地图', error.message);
    app.exit(1);
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('quit', () => worker?.close());
}
