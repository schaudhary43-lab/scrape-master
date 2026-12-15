const { app, BrowserWindow, shell, Menu } = require("electron");
const path = require("path");

function openWindow() {
  const win = new BrowserWindow({
    width: 1200, height: 820, minWidth: 380, minHeight: 600,
    title: "Scrape Master", backgroundColor: "#14325c",
    icon: path.join(__dirname, "app", "icon-512.png"),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, "app", "index.html"));
  // links to websites, maps and email open in the normal browser, not inside the app
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^(https?|mailto|tel):/i.test(url)) shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith("file:")) { e.preventDefault(); if (/^(https?|mailto|tel):/i.test(url)) shell.openExternal(url); } });
}
app.whenReady().then(openWindow);
app.on("window-all-closed", () => app.quit());
