"use strict";

const path = require("node:path");
const { pathToFileURL } = require("node:url");

const DEFAULT_APP_URL = "https://nav.example.com/";
let localConfig = {};
try { localConfig = require("./config.local.json"); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }
const APP_URL = process.env.NAV_APP_URL || require("../package.json").navAppUrl || localConfig.appUrl || DEFAULT_APP_URL;
const parsedAppUrl = new URL(APP_URL);
if (parsedAppUrl.protocol !== "https:" || parsedAppUrl.username || parsedAppUrl.password) {
  throw new Error("NAV_APP_URL 必须是不含登录凭据的 HTTPS 地址");
}
const APP_ORIGIN = new URL(APP_URL).origin;
const OFFLINE_FILE = path.join(__dirname, "offline.html");
const OFFLINE_URL = pathToFileURL(OFFLINE_FILE).href;

function parseUrl(value) {
  try {
    return new URL(String(value || ""));
  } catch (_) {
    return null;
  }
}

function isTrustedAppUrl(value) {
  const url = parseUrl(value);
  return Boolean(url && url.protocol === "https:" && url.origin === APP_ORIGIN);
}

function isSafeExternalUrl(value) {
  const url = parseUrl(value);
  return Boolean(url && (url.protocol === "https:" || url.protocol === "http:") && !isTrustedAppUrl(url.href));
}

function macMenuTemplate() {
  return [
    {
      label: "闲然导航",
      submenu: [
        { role: "about", label: "关于闲然导航" },
        { type: "separator" },
        { role: "hide", label: "隐藏闲然导航" },
        { role: "hideOthers", label: "隐藏其他" },
        { role: "unhide", label: "显示全部" },
        { type: "separator" },
        { role: "quit", label: "退出闲然导航" },
      ],
    },
    {
      label: "编辑",
      submenu: [
        { role: "undo", label: "撤销" },
        { role: "redo", label: "重做" },
        { type: "separator" },
        { role: "cut", label: "剪切" },
        { role: "copy", label: "复制" },
        { role: "paste", label: "粘贴" },
        { role: "pasteAndMatchStyle", label: "粘贴并匹配样式" },
        { role: "selectAll", label: "全选" },
      ],
    },
    {
      label: "显示",
      submenu: [
        { role: "reload", label: "重新载入" },
        { role: "forceReload", label: "强制重新载入" },
        { type: "separator" },
        { role: "resetZoom", label: "实际大小" },
        { role: "zoomIn", label: "放大" },
        { role: "zoomOut", label: "缩小" },
        { type: "separator" },
        { role: "togglefullscreen", label: "进入全屏" },
      ],
    },
    {
      label: "窗口",
      submenu: [
        { role: "minimize", label: "最小化" },
        { role: "zoom", label: "缩放" },
        { type: "separator" },
        { role: "close", label: "关闭窗口" },
        { type: "separator" },
        { role: "front", label: "全部置于顶层" },
      ],
    },
  ];
}

function startElectron() {
  const { app, BrowserWindow, Menu, nativeTheme, session, shell } = require("electron");

  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  let mainWindow = null;

  function openExternal(url) {
    if (!isSafeExternalUrl(url)) return;
    shell.openExternal(url).catch(() => {});
  }

  function createWindow() {
    let showingOfflinePage = false;
    mainWindow = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 960,
      minHeight: 640,
      show: false,
      title: "闲然导航",
      backgroundColor: "#06142d",
      autoHideMenuBar: process.platform !== "darwin",
      icon: path.join(__dirname, "../assets/icons/astral-app-icon.png"),
      webPreferences: {
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        devTools: !app.isPackaged,
      },
    });

    mainWindow.once("ready-to-show", () => mainWindow?.show());

    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (isTrustedAppUrl(url)) {
        showingOfflinePage = false;
        mainWindow?.loadURL(url);
      } else openExternal(url);
      return { action: "deny" };
    });

    mainWindow.webContents.on("will-navigate", (event, url) => {
      if (showingOfflinePage && url === DEFAULT_APP_URL) {
        event.preventDefault();
        showingOfflinePage = false;
        mainWindow?.loadURL(APP_URL).catch(() => {});
        return;
      }
      if (isTrustedAppUrl(url)) {
        showingOfflinePage = false;
        return;
      }
      if (url === OFFLINE_URL) return;
      event.preventDefault();
      openExternal(url);
    });

    mainWindow.webContents.on("will-attach-webview", (event) => event.preventDefault());

    mainWindow.webContents.on("did-fail-load", (_event, errorCode, _description, url, isMainFrame) => {
      if (!isMainFrame || errorCode === -3 || showingOfflinePage || !isTrustedAppUrl(url)) return;
      showingOfflinePage = true;
      mainWindow?.loadFile(OFFLINE_FILE).catch(() => {});
    });

    mainWindow.webContents.on("did-finish-load", () => {
      const currentUrl = mainWindow?.webContents.getURL() || "";
      if (isTrustedAppUrl(currentUrl)) showingOfflinePage = false;
    });

    mainWindow.on("closed", () => {
      mainWindow = null;
    });

    mainWindow.loadURL(APP_URL).catch(() => {});
  }

  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.on("web-contents-created", (_event, contents) => {
    contents.on("will-attach-webview", (event) => event.preventDefault());
  });

  app.whenReady().then(() => {
    app.setAppUserModelId("de.xianran.nav");
    nativeTheme.themeSource = "system";

    session.defaultSession.setPermissionCheckHandler(() => false);
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));

    if (process.platform === "darwin") {
      app.setName("闲然导航");
      app.setAboutPanelOptions({
        applicationName: "闲然导航",
        applicationVersion: app.getVersion(),
        version: app.getVersion(),
        copyright: "Copyright © 2026 闲然",
        website: APP_URL,
      });
      Menu.setApplicationMenu(Menu.buildFromTemplate(macMenuTemplate()));
    } else {
      Menu.setApplicationMenu(null);
    }
    createWindow();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}

if (require.main === module) startElectron();

module.exports = {
  APP_ORIGIN,
  APP_URL,
  isSafeExternalUrl,
  isTrustedAppUrl,
  macMenuTemplate,
};
